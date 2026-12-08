import { ApiProperty } from '@nestjs/swagger';
import { ComentarioDto } from '../../resolucion/dto/comentar.dto';
import {
  ESTADOS_MOVIMIENTO,
  type EstadoMovimiento,
  NIVELES_CONFIANZA,
  type NivelConfianza,
  ORIGENES_CONCILIACION,
  type OrigenConciliacion,
} from '../../common/entities/tipos';
import {
  CfdiResumenDto,
  ESTADOS_BANDEJA,
  type EstadoBandeja,
} from '../../bandeja/dto/bandeja.dto';

export class CasoMovimientoDto {
  @ApiProperty() id: string;
  @ApiProperty({ example: '2026-09-02', description: 'Día, sin zona horaria.' })
  fecha: string;
  @ApiProperty({
    example: '1160.0000',
    description: 'Texto decimal exacto, nunca flotante.',
  })
  monto: string;
  @ApiProperty() moneda: string;
  @ApiProperty() descripcion: string;
  @ApiProperty({ nullable: true, type: String }) referencia: string | null;
  @ApiProperty({
    enum: ESTADOS_MOVIMIENTO,
    description: 'Estado guardado del movimiento, sin derivar.',
  })
  estado: EstadoMovimiento;
}

export class SinMatchCasoDto {
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Regla que dejó el movimiento sin match.',
  })
  regla: string | null;
  @ApiProperty({ nullable: true, type: String }) motivo: string | null;
}

export class ConfirmadaPorDto {
  @ApiProperty() nombre: string;
}

export class PropuestaCasoDto {
  @ApiProperty() conciliacionId: string;
  @ApiProperty({
    enum: ['propuesta', 'confirmada'],
    description: 'Las rechazadas nunca se devuelven.',
  })
  estado: 'propuesta' | 'confirmada';
  @ApiProperty({ enum: ORIGENES_CONCILIACION })
  origen: OrigenConciliacion;
  @ApiProperty({ nullable: true, type: String, example: '0.9500' })
  score: string | null;
  @ApiProperty({ nullable: true, type: String }) regla: string | null;
  @ApiProperty({
    enum: NIVELES_CONFIANZA,
    nullable: true,
    description:
      'Derivado del score de la regla (alta/media/baja); null si no lo propuso el motor de reglas.',
  })
  confianza: NivelConfianza | null;
  @ApiProperty({ nullable: true, type: String }) motivo: string | null;
  @ApiProperty({ nullable: true, type: String, example: '-0.0040' })
  diferenciaMonto: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-09-03T15:04:05.000Z',
  })
  confirmadaAt: string | null;
  @ApiProperty({ nullable: true, type: ConfirmadaPorDto })
  confirmadaPor: ConfirmadaPorDto | null;
  @ApiProperty({
    description:
      'true si esta decisión quedó por revisar porque una de sus facturas se canceló (4.6).',
  })
  requiereRevision: boolean;
  @ApiProperty({
    type: CfdiResumenDto,
    description:
      'Primera factura (id ascendente); en un grupo, ver `cfdis`. Se conserva para clientes de una sola factura.',
  })
  cfdi: CfdiResumenDto;
  @ApiProperty({
    type: [CfdiResumenDto],
    description:
      'Todas las facturas de la propuesta, en id ascendente (un grupo tiene varias).',
  })
  cfdis: CfdiResumenDto[];
}

export class DescarteCasoDto {
  @ApiProperty({ example: 'Comisión bancaria' }) motivo: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Nombre de quien descartó.',
  })
  por: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Fecha ISO del descarte.',
  })
  fecha: string | null;
  @ApiProperty({
    description:
      'true si quien consulta puede deshacer el descarte: admin o quien lo descartó, con rol que tenga el permiso. El servidor lo decide.',
  })
  puedeDeshacer: boolean;
}

/** Historia 5.10: una propuesta rechazada del caso. */
export class RechazadaCasoDto {
  @ApiProperty() conciliacionId: string;
  @ApiProperty({ nullable: true, type: String }) motivo: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Nombre de quien rechazó; nulo si el rechazo no dejó autor en la bitácora.',
  })
  por: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Fecha ISO del rechazo.',
  })
  fecha: string | null;
  @ApiProperty({
    type: [CfdiResumenDto],
    description: 'Facturas de la propuesta rechazada, en id ascendente.',
  })
  cfdis: CfdiResumenDto[];
  @ApiProperty({
    description:
      'true si quien consulta puede deshacer el rechazo: admin o quien lo rechazó, con rol que tenga el permiso. El servidor lo decide.',
  })
  puedeDeshacer: boolean;
}

export class RespuestaCasoDto {
  @ApiProperty({ type: CasoMovimientoDto }) movimiento: CasoMovimientoDto;
  @ApiProperty({
    enum: ESTADOS_BANDEJA,
    description: 'Mismo estado derivado que GET /bandeja.',
  })
  estado: EstadoBandeja;
  @ApiProperty({
    description:
      'true si alguna decisión del caso requiere revisión (factura cancelada tras confirmar). El caso sigue conciliado; Cuadra nunca lo reabre sola.',
  })
  requiereRevision: boolean;
  @ApiProperty({
    nullable: true,
    type: SinMatchCasoDto,
    description: 'Solo en sin_match; sus campos son nulos si no hay registro.',
  })
  sinMatch: SinMatchCasoDto | null;
  @ApiProperty({
    nullable: true,
    type: DescarteCasoDto,
    description:
      'Solo en un movimiento descartado; nulo en cualquier otro caso.',
  })
  descarte: DescarteCasoDto | null;
  @ApiProperty({
    type: [RechazadaCasoDto],
    description:
      'Historia 5.10: propuestas rechazadas del movimiento, de la más reciente a la más antigua. Una deshecha ya no está.',
  })
  rechazadas: RechazadaCasoDto[];
  @ApiProperty({
    description:
      'true si el caso está conciliado y quien consulta puede reabrir la confirmación: admin o quien la confirmó, con rol que tenga el permiso. El servidor lo decide.',
  })
  puedeReabrir: boolean;
  @ApiProperty({
    type: [ComentarioDto],
    description:
      'Historia 5.9: comentarios de las decisiones del movimiento, del más antiguo al más reciente.',
  })
  comentarios: ComentarioDto[];
  @ApiProperty({
    description:
      'true si el caso tiene una decisión y el rol de quien consulta tiene el permiso de comentar (el auditor no). El servidor lo decide.',
  })
  puedeComentar: boolean;
  @ApiProperty({
    example: '0.5000',
    description: 'Tolerancia de monto de la empresa, texto decimal.',
  })
  toleranciaMonto: string;
  @ApiProperty({
    type: [PropuestaCasoDto],
    description:
      'Propuestas vigentes (score descendente, nulos al final, luego id) o solo la confirmada.',
  })
  propuestas: PropuestaCasoDto[];
}
