import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Historia 5.10 (FR-14, AD-4, AD-7, AD-10, AD-19). Deshacer un rechazo:
 *
 * - `decisiones.rechazada_por_id` y `rechazada_at`: quién rechazó y cuándo,
 *   como `descartada_por_id` y `descartada_at` (5.6). Nulables: solo las llena
 *   un rechazo. `decisiones` ya tiene `company_id`, RLS con FORCE, su política
 *   y GRANT SELECT, INSERT, UPDATE a nivel de tabla: no hace falta otro.
 * - Relleno: cada decisión `rechazada` toma el `user_id` y la fecha de su
 *   último evento `rechazar` de la bitácora (el que dejó la decisión en
 *   `rechazada`, no el que dejó `obsoleta` a una hermana), emparejado por id de
 *   entidad y empresa. Quien rechazó antes podrá deshacerlo. Corre por empresa
 *   con `app.company_id` fijado, porque RLS FORCE también alcanza al dueño.
 * - `ck_bitacora_accion` suma `deshacer_rechazo` y `ck_evidencia_sombra_evento`
 *   suma el evento de sombra del mismo nombre (S6).
 * - `desacuerdo_por_empresa_y_banco()` (9.2) descuenta el rechazo deshecho: una
 *   decisión con `rechazo` y `deshacer_rechazo` ya no contradice a Cuadra ni
 *   cuenta como tratada. Misma regla que `SombraService.tasaDesacuerdo`.
 *
 * `down` borra de la bitácora las filas `deshacer_rechazo` (como 9.4). Si ya hay
 * eventos `deshacer_rechazo` en `evidencia_sombra`, falla a propósito (no se
 * borra evidencia en silencio; ver 6.2 y docs/despliegue.md). Las columnas de
 * autoría se pierden al bajar: el relleno se repite al volver a subir.
 */
const ROL_APP = 'cuadra_app';

const ACCIONES_ANTES =
  "'crear', 'actualizar', 'eliminar', 'cargar', 'confirmar', 'rechazar', 'acceso_denegado', 'invitar', 'reenviar_invitacion', 'cancelar_invitacion', 'cambiar_rol', 'quitar_rol', 'desactivar_separacion', 'descartar', 'deshacer_descarte', 'reabrir', 'comentar', 'verificar_muestra'";

const EVENTOS_ANTES =
  "'habria_cerrado', 'confirmo', 'rechazo', 'desmarco', 'reabrio'";

const CABECERA_FUNCION = `
      CREATE OR REPLACE FUNCTION desacuerdo_por_empresa_y_banco()
      RETURNS TABLE (
        company_id uuid,
        banco character varying,
        propuestas bigint,
        tratadas bigint,
        desacuerdos bigint
      )
        LANGUAGE sql STABLE SECURITY DEFINER
        SET search_path = pg_catalog, public
      AS $$`;

/** La de 9.2, para el `down`. */
const FUNCION_ANTERIOR = `${CABECERA_FUNCION}
        WITH por_decision AS (
          SELECT h.company_id, h.banco, h.decision_id,
                 COALESCE(bool_or(e.evento IN ('rechazo', 'reabrio')), false) AS contradijo,
                 COALESCE(bool_or(e.evento = 'desmarco'), false) AS desmarco,
                 COALESCE(bool_or(e.evento = 'confirmo'), false) AS confirmo,
                 COALESCE(bool_or(e.evento <> 'habria_cerrado'), false) AS tocada,
                 (d.estado <> 'propuesta' OR m.estado <> 'abierto') AS resuelta
            FROM public.evidencia_sombra h
            JOIN public.decisiones d
              ON d.id = h.decision_id AND d.company_id = h.company_id
            JOIN public.movimientos m
              ON m.id = d.movimiento_id AND m.company_id = h.company_id
            LEFT JOIN public.evidencia_sombra e
              ON e.decision_id = h.decision_id AND e.company_id = h.company_id
           WHERE h.evento = 'habria_cerrado'
           GROUP BY h.company_id, h.banco, h.decision_id, d.estado, m.estado
        ),
        clasificada AS (
          SELECT p.company_id, p.banco,
                 (p.tocada AND (p.contradijo OR p.confirmo OR NOT p.desmarco OR p.resuelta)) AS tratada,
                 (p.contradijo OR (p.desmarco AND NOT p.confirmo AND p.resuelta)) AS desacuerdo
            FROM por_decision p
        )
        SELECT c.company_id, c.banco,
               count(*),
               count(*) FILTER (WHERE c.tratada),
               count(*) FILTER (WHERE c.tratada AND c.desacuerdo)
          FROM clasificada c
         GROUP BY c.company_id, c.banco
         ORDER BY c.company_id, c.banco
      $$`;

/** Un rechazo deshecho no contradice ni cuenta como tratado (S6). */
const FUNCION_NUEVA = `${CABECERA_FUNCION}
        WITH por_decision AS (
          SELECT h.company_id, h.banco, h.decision_id,
                 COALESCE(bool_or(e.evento = 'rechazo'), false) AS rechazo,
                 COALESCE(bool_or(e.evento = 'deshacer_rechazo'), false) AS deshizo,
                 COALESCE(bool_or(e.evento = 'reabrio'), false) AS reabrio,
                 COALESCE(bool_or(e.evento = 'desmarco'), false) AS desmarco,
                 COALESCE(bool_or(e.evento = 'confirmo'), false) AS confirmo,
                 (d.estado <> 'propuesta' OR m.estado <> 'abierto') AS resuelta
            FROM public.evidencia_sombra h
            JOIN public.decisiones d
              ON d.id = h.decision_id AND d.company_id = h.company_id
            JOIN public.movimientos m
              ON m.id = d.movimiento_id AND m.company_id = h.company_id
            LEFT JOIN public.evidencia_sombra e
              ON e.decision_id = h.decision_id AND e.company_id = h.company_id
           WHERE h.evento = 'habria_cerrado'
           GROUP BY h.company_id, h.banco, h.decision_id, d.estado, m.estado
        ),
        con_veredicto AS (
          SELECT p.*,
                 (p.reabrio OR (p.rechazo AND NOT p.deshizo)) AS contradijo
            FROM por_decision p
        ),
        clasificada AS (
          SELECT p.company_id, p.banco,
                 ((p.contradijo OR p.desmarco OR p.confirmo)
                    AND (p.contradijo OR p.confirmo OR NOT p.desmarco OR p.resuelta)) AS tratada,
                 (p.contradijo OR (p.desmarco AND NOT p.confirmo AND p.resuelta)) AS desacuerdo
            FROM con_veredicto p
        )
        SELECT c.company_id, c.banco,
               count(*),
               count(*) FILTER (WHERE c.tratada),
               count(*) FILTER (WHERE c.tratada AND c.desacuerdo)
          FROM clasificada c
         GROUP BY c.company_id, c.banco
         ORDER BY c.company_id, c.banco
      $$`;

export class DeshacerRechazo1790726000000 implements MigrationInterface {
  name = 'DeshacerRechazo1790726000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "decisiones" ADD "rechazada_por_id" uuid, ADD "rechazada_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "decisiones" ADD CONSTRAINT "fk_decisiones_rechazada_por" FOREIGN KEY ("rechazada_por_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await this.rellenarAutoria(queryRunner);
    await this.reemplazarAcciones(
      queryRunner,
      `${ACCIONES_ANTES}, 'deshacer_rechazo'`,
    );
    await this.reemplazarEventos(
      queryRunner,
      `${EVENTOS_ANTES}, 'deshacer_rechazo'`,
    );
    await queryRunner.query(FUNCION_NUEVA);
    // CREATE OR REPLACE conserva los privilegios; se reafirman sin ensancharlos.
    await queryRunner.query(
      `REVOKE EXECUTE ON FUNCTION desacuerdo_por_empresa_y_banco() FROM PUBLIC`,
    );
    await queryRunner.query(
      `GRANT EXECUTE ON FUNCTION desacuerdo_por_empresa_y_banco() TO ${ROL_APP}`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(FUNCION_ANTERIOR);
    await queryRunner.query(
      `DELETE FROM "bitacora" WHERE accion = 'deshacer_rechazo'`,
    );
    await this.reemplazarAcciones(queryRunner, ACCIONES_ANTES);
    // Falla (23514) si ya hay eventos deshacer_rechazo: no se borra evidencia.
    await this.reemplazarEventos(queryRunner, EVENTOS_ANTES);
    await queryRunner.query(
      `ALTER TABLE "decisiones" DROP CONSTRAINT "fk_decisiones_rechazada_por"`,
    );
    await queryRunner.query(
      `ALTER TABLE "decisiones" DROP COLUMN "rechazada_at", DROP COLUMN "rechazada_por_id"`,
    );
  }

  private async rellenarAutoria(queryRunner: QueryRunner): Promise<void> {
    const empresas = (await queryRunner.query(
      `SELECT id FROM "companies"`,
    )) as Array<{ id: string }>;
    for (const { id } of empresas) {
      await queryRunner.query(`SELECT set_config('app.company_id', $1, true)`, [
        id,
      ]);
      await queryRunner.query(
        `UPDATE "decisiones" d
            SET rechazada_por_id = b.user_id, rechazada_at = b.created_at
           FROM (
             SELECT DISTINCT ON (entidad_id) entidad_id, user_id, created_at
               FROM "bitacora"
              WHERE company_id = $1 AND accion = 'rechazar'
                AND entidad IN ('decisiones', 'conciliaciones')
                AND datos #>> '{despues,estado}' = 'rechazada'
              ORDER BY entidad_id, created_at DESC, id DESC
           ) b
          WHERE d.company_id = $1 AND d.estado = 'rechazada' AND d.id = b.entidad_id`,
        [id],
      );
    }
    await queryRunner.query(`SELECT set_config('app.company_id', '', true)`);
  }

  private async reemplazarAcciones(
    queryRunner: QueryRunner,
    acciones: string,
  ): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "bitacora" DROP CONSTRAINT "ck_bitacora_accion"`,
    );
    await queryRunner.query(
      `ALTER TABLE "bitacora" ADD CONSTRAINT "ck_bitacora_accion" CHECK (accion IN (${acciones}))`,
    );
  }

  private async reemplazarEventos(
    queryRunner: QueryRunner,
    eventos: string,
  ): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "evidencia_sombra" DROP CONSTRAINT "ck_evidencia_sombra_evento"`,
    );
    await queryRunner.query(
      `ALTER TABLE "evidencia_sombra" ADD CONSTRAINT "ck_evidencia_sombra_evento" CHECK (evento IN (${eventos}))`,
    );
  }
}
