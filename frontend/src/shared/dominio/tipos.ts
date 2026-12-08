// Espejo de src/common/entities/tipos.ts (backend). El frontend no importa
// código del backend: copia los valores y tests/dominio/deriva.test.ts falla
// si alguna lista cambia de valores, de orden o si el backend agrega una.
// Al cambiar el backend, actualiza este archivo; el orden importa.

export const ROLES = ['admin', 'contador', 'revisor', 'auditor'] as const;
export type Rol = (typeof ROLES)[number];

export const TIPOS_CARGA = ['cfdi', 'estado_cuenta'] as const;
export type TipoCarga = (typeof TIPOS_CARGA)[number];

export const ESTADOS_CARGA = [
  'pendiente',
  'procesando',
  'procesada',
  'con_errores',
  'fallida',
  'pendiente_vista_previa',
  'rechazada',
] as const;
export type EstadoCarga = (typeof ESTADOS_CARGA)[number];

export const ESTADOS_CFDI = [
  'abierta',
  'parcialidades',
  'conciliada',
  'cancelada',
] as const;
export type EstadoCfdi = (typeof ESTADOS_CFDI)[number];

/** c_TipoDeComprobante del SAT: Ingreso, Egreso, Traslado, Nómina, Pago. */
export const TIPOS_COMPROBANTE = ['I', 'E', 'T', 'N', 'P'] as const;
export type TipoComprobante = (typeof TIPOS_COMPROBANTE)[number];

export const ESTADOS_MOVIMIENTO = [
  'abierto',
  'conciliado',
  'descartado',
  'pendiente_revision',
] as const;
export type EstadoMovimiento = (typeof ESTADOS_MOVIMIENTO)[number];

export const ESTADOS_CONCILIACION = [
  'propuesta',
  'confirmada',
  'rechazada',
] as const;
export type EstadoConciliacion = (typeof ESTADOS_CONCILIACION)[number];

/** Ciclo de vida cerrado de una decisión (AD-4). */
export const ESTADOS_DECISION = [
  'propuesta',
  'confirmada',
  'rechazada',
  'reabierta',
  'descartada',
  'obsoleta',
] as const;
export type EstadoDecision = (typeof ESTADOS_DECISION)[number];

export const TIPOS_DECISION = ['conciliacion', 'descarte'] as const;
export type TipoDecision = (typeof TIPOS_DECISION)[number];

export const ORIGENES_CONCILIACION = ['regla', 'llm', 'manual'] as const;
export type OrigenConciliacion = (typeof ORIGENES_CONCILIACION)[number];

/** Espejo del backend: lo que anota la evidencia del modo sombra (6.1, 6.2). */
export const EVENTOS_SOMBRA = [
  'habria_cerrado',
  'confirmo',
  'rechazo',
  'desmarco',
  'reabrio',
  'deshacer_rechazo',
] as const;
export type EventoSombra = (typeof EVENTOS_SOMBRA)[number];

/** Espejo del backend: clase de un movimiento importado (6.3). */
export const CLASES_MOVIMIENTO = ['comision', 'parcialidad'] as const;
export type ClaseMovimiento = (typeof CLASES_MOVIMIENTO)[number];

export const REGLAS_SIN_MATCH = [
  'referencia_ambigua',
  'referencia_cfdi_ocupado',
  'referencia_cfdi_no_compatible',
  'sin_candidato_monto',
  'monto_multiples_candidatos',
  'monto_candidato_ocupado',
  'cfdi_multiples_movimientos',
  'moneda_no_soportada',
  'combinaciones_multiples',
  'candidatos_excedidos',
] as const;
export type ReglaSinMatch = (typeof REGLAS_SIN_MATCH)[number];

/** Por qué una decisión confirmada quedó por revisar (5.1). */
export const MOTIVOS_REVISION = ['cfdi_cancelado'] as const;
export type MotivoRevision = (typeof MOTIVOS_REVISION)[number];

/** Por qué quien consulta no puede confirmar una propuesta (5.3); espejo del backend. */
export const MOTIVOS_BLOQUEO = ['separacion_de_funciones'] as const;
export type MotivoBloqueo = (typeof MOTIVOS_BLOQUEO)[number];

/** Por qué una propuesta marcada en un lote se deja fuera (5.3); espejo del backend. */
export const RAZONES_OMISION_LOTE = [
  'no_existe',
  'ya_resuelta',
  'cfdi_no_abierto',
  'movimiento_no_abierto',
  'separacion_de_funciones',
  'choca_con_otra_del_lote',
  'cambio_concurrente',
] as const;
export type RazonOmisionLote = (typeof RAZONES_OMISION_LOTE)[number];

/** Por qué un caso de un lote se deja fuera al reabrir el lote (5.8); espejo del backend. */
export const RAZONES_OMISION_REAPERTURA = [
  'ya_reabierta',
  'reconfirmada',
  'no_confirmada',
] as const;
export type RazonOmisionReapertura =
  (typeof RAZONES_OMISION_REAPERTURA)[number];

/** Nivel de confianza de una propuesta del motor de reglas (AC6). */
export const NIVELES_CONFIANZA = ['alta', 'media', 'baja'] as const;
export type NivelConfianza = (typeof NIVELES_CONFIANZA)[number];

export const REGLA_LLM_SUGERENCIA = 'llm_sugerencia';

export const RESULTADOS_SUGERENCIA = ['propuesta', 'sin_sugerencia'] as const;
export type ResultadoSugerencia = (typeof RESULTADOS_SUGERENCIA)[number];

export const ACCIONES_BITACORA = [
  'crear',
  'actualizar',
  'eliminar',
  'cargar',
  'confirmar',
  'rechazar',
  'acceso_denegado',
  'invitar',
  'reenviar_invitacion',
  'cancelar_invitacion',
  'cambiar_rol',
  'quitar_rol',
  'desactivar_separacion',
  'descartar',
  'deshacer_descarte',
  'reabrir',
  'comentar',
  'verificar_muestra',
  'deshacer_rechazo',
] as const;
export type AccionBitacora = (typeof ACCIONES_BITACORA)[number];

export const ENTIDADES_BITACORA = [
  'conciliaciones',
  'decisiones',
  'companies',
  'cargas',
  'cfdi',
] as const;
export type EntidadBitacora = (typeof ENTIDADES_BITACORA)[number];

export const ACCIONES_BITACORA_PLATAFORMA = [
  'acceso_denegado',
  'iniciar_sesion_plataforma',
  'cerrar_sesion_plataforma',
  'crear_empresa',
  'invitar',
  'restablecer_contrasena',
  'levantar_vista_previa',
  'desactivar_separacion',
] as const;
export type AccionBitacoraPlataforma =
  (typeof ACCIONES_BITACORA_PLATAFORMA)[number];
