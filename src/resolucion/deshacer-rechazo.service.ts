import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { rolesConPermiso } from '../auth/permisos/matriz';
import { AccesosDenegados } from '../bitacora/accesos-denegados';
import { tomarCandadoDeConciliacion } from '../conciliacion/candado';
import { ConciliacionService } from '../conciliacion/conciliacion.service';
import { ContextoEmpresa } from '../database/contexto-empresa';
import type { Rol } from '../common/entities/tipos';
import type { DeshacerRechazoRespuestaDto } from './dto/deshacer-rechazo.dto';
import type { ContextoDeConfirmacion } from './resolucion.service';

interface DecisionRechazada {
  id: string;
  estado: string;
  movimientoId: string;
  rechazadaPorId: string | null;
  motivoRechazo: string | null;
  cfdiIds: string[];
}

/**
 * Historia 5.10 (AD-4, AD-7, AD-19). rechazada -> reabierta: la decisión, la
 * bitácora y el evento de sombra cambian en una sola sentencia bajo el
 * candado de empresa, en el orden de Reabrir: 404, 403 y luego 409. Un rechazo
 * ya dejaba abiertos la factura y el movimiento, así que solo cambia la
 * decisión. Después del COMMIT corre `conciliar` para que el motor pueda
 * volver a proponer el par. Dos personas a la vez: la segunda espera el
 * candado, ve la decisión ya reabierta y recibe 409.
 */
@Injectable()
export class DeshacerRechazoService {
  private readonly logger = new Logger(DeshacerRechazoService.name);

  constructor(
    private readonly contexto: ContextoEmpresa,
    private readonly conciliacion: ConciliacionService,
    private readonly accesosDenegados: AccesosDenegados,
  ) {}

  async deshacer(
    companyId: string,
    id: string,
    motivo: string,
    quien: ContextoDeConfirmacion,
  ): Promise<DeshacerRechazoRespuestaDto> {
    const manager = this.contexto.manager();
    await tomarCandadoDeConciliacion(manager, companyId);
    const decisiones = await manager.query<DecisionRechazada[]>(
      `SELECT d.id, d.estado, d.movimiento_id AS "movimientoId",
              d.rechazada_por_id AS "rechazadaPorId",
              d.motivo AS "motivoRechazo",
              COALESCE((SELECT array_agg(l.cfdi_id::text ORDER BY l.cfdi_id)
                          FROM decision_lineas l
                         WHERE l.decision_id = d.id AND l.company_id = $1),
                       '{}'::text[]) AS "cfdiIds"
         FROM decisiones d
        WHERE d.id = $2 AND d.company_id = $1 AND d.tipo = 'conciliacion'
          FOR UPDATE OF d`,
      [companyId, id],
    );
    if (decisiones.length === 0) {
      throw new NotFoundException('Conciliación no encontrada');
    }
    const decision = decisiones[0];

    // El 403 va antes del 409: quien no puede deshacer no averigua el estado.
    const roles = await manager.query<{ rol: Rol }[]>(
      `SELECT rol FROM user_company_roles WHERE user_id = $1 AND company_id = $2`,
      [quien.userId, companyId],
    );
    const esAdmin = roles.some((fila) => fila.rol === 'admin');
    if (!esAdmin && decision.rechazadaPorId !== quien.userId) {
      await this.accesosDenegados.registrar({
        companyId,
        userId: quien.userId,
        metodo: quien.metodo,
        ruta: quien.ruta,
        rolesRequeridos: [
          ...rolesConPermiso('conciliaciones.deshacer_rechazo'),
        ],
        rolesDelUsuario: roles.map((fila) => fila.rol),
        ip: quien.ip,
        userAgent: quien.userAgent,
      });
      throw new ForbiddenException(
        'Solo quien rechazó la propuesta o un administrador puede deshacer el rechazo',
      );
    }
    if (decision.estado !== 'rechazada') {
      throw new ConflictException(
        `La conciliación está '${decision.estado}': solo se deshace un rechazo`,
      );
    }

    const filas = await manager.query<{ auditoria: number }[]>(
      `WITH reabierta AS (
         UPDATE decisiones SET estado = 'reabierta', updated_at = now()
          WHERE id = $2 AND company_id = $1 AND estado = 'rechazada'
         RETURNING id
       ),
       auditoria AS (
         INSERT INTO bitacora
                (company_id, user_id, entidad, entidad_id, accion, datos, ip, user_agent)
         SELECT $1::uuid, $4::uuid, 'decisiones', r.id, 'deshacer_rechazo',
                jsonb_build_object(
                  'antes', jsonb_build_object('estado', 'rechazada',
                                              'motivo', $8::text),
                  'despues', jsonb_build_object('estado', 'reabierta'),
                  'motivo', $7::text,
                  'rechazadaPorId', $5::uuid,
                  'cfdiIds', to_jsonb($6::uuid[]),
                  'movimientoId', $3::uuid),
                $9::inet, $10
           FROM reabierta r
         RETURNING id
       ),
       sombra AS (
         INSERT INTO evidencia_sombra (company_id, banco, decision_id, evento, persona_id)
         SELECT $1::uuid, m.banco, r.id, 'deshacer_rechazo', $4::uuid
           FROM reabierta r
           JOIN evidencia_sombra h
             ON h.decision_id = r.id AND h.company_id = $1
            AND h.evento = 'habria_cerrado'
           JOIN movimientos m ON m.id = $3 AND m.company_id = $1
         RETURNING id
       )
       SELECT (SELECT count(*) FROM auditoria)::int AS auditoria
         FROM reabierta`,
      [
        companyId,
        id,
        decision.movimientoId,
        quien.userId,
        decision.rechazadaPorId,
        decision.cfdiIds,
        motivo,
        decision.motivoRechazo,
        quien.ip ?? null,
        quien.userAgent ?? null,
      ],
    );
    if (filas.length !== 1 || filas[0].auditoria !== 1) {
      throw new ConflictException(
        'El rechazo cambió mientras se deshacía: no se aplicó nada',
      );
    }

    // El par vuelve a estar libre: el motor puede proponerlo otra vez.
    this.contexto.alConfirmar(async () => {
      try {
        await this.conciliacion.conciliar(companyId);
      } catch (error) {
        this.logger.error(
          `Empresa ${companyId}: conciliar falló tras deshacer el rechazo de ${id}; el rechazo ya quedó deshecho`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    });

    return {
      id,
      estado: 'reabierta',
      movimientoId: decision.movimientoId,
      cfdiIds: decision.cfdiIds,
      motivo,
    };
  }
}
