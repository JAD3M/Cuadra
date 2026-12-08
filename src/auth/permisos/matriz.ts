import type { Rol } from '../../common/entities/tipos';

/**
 * FR-53 / AD-11. La única matriz de permisos: qué rol de empresa puede cada
 * cosa. Se evalúa en el servidor (`RolesGuard`); el frontend solo tiene un
 * espejo (frontend/src/shared/dominio/permisos.ts) y una prueba de deriva.
 *
 * Nombres: `seccion.accion`. Las filas de acciones que todavía no tienen
 * endpoint (descartar, reabrir, verificar la muestra, comentar) ya están: la
 * historia que las construya solo las usa.
 */
export const PERMISOS = [
  // Secciones.
  'bandeja.ver',
  'cargas.ver',
  'tolerancia.ver',
  'bitacora.ver',
  'usuarios.ver',
  // Historia 9.1: la medición de la empresa.
  'medicion.ver',
  // Historia 9.4: ver la muestra de verificación (el auditor la ve, no la marca).
  'muestra.ver',
  // Acciones.
  'cargas.cargar',
  'conciliaciones.resolver',
  'movimientos.descartar',
  'movimientos.deshacer_descarte',
  'conciliaciones.comentar',
  'conciliaciones.reabrir',
  'conciliaciones.deshacer_rechazo',
  'muestra.verificar',
  'tolerancia.editar',
  'usuarios.gestionar',
  // Dueño de Cuadra (no es rol de empresa).
  'plataforma.administrar',
] as const;
export type Permiso = (typeof PERMISOS)[number];

/**
 * Permisos del dueño: los evalúa la sesión `plataforma` (AD-5), no
 * `RolesGuard`. Se declaran aquí para que la matriz sea una sola.
 */
export const PERMISOS_DUENO = ['plataforma.administrar'] as const;

/** Permisos que se pueden declarar con `@Permiso` en un endpoint de empresa. */
export type PermisoEmpresa = Exclude<Permiso, (typeof PERMISOS_DUENO)[number]>;

/**
 * Acciones que contador y revisor solo ejercen sobre lo que ellos mismos
 * hicieron («solo lo que descartó / confirmó»). El guard solo comprueba el
 * rol; la historia que construya la acción verifica la autoría.
 *
 * `muestra.verificar` también queda condicionada (admin solo si no hay
 * revisor, [SUPUESTO] del PRD; y no quien confirmó el lote si hay otra
 * persona). Lo verifica `VerificacionMuestraService` (historia 9.4).
 */
export const PERMISOS_PROPIOS = [
  'movimientos.deshacer_descarte',
  'conciliaciones.reabrir',
  'conciliaciones.deshacer_rechazo',
] as const;

export const MATRIZ_PERMISOS: Record<Permiso, readonly Rol[]> = {
  'bandeja.ver': ['admin', 'contador', 'revisor', 'auditor'],
  'cargas.ver': ['admin', 'contador'],
  'tolerancia.ver': ['admin', 'contador'],
  'bitacora.ver': ['admin', 'contador', 'revisor', 'auditor'],
  'usuarios.ver': ['admin'],
  'medicion.ver': ['admin'],
  'muestra.ver': ['admin', 'revisor', 'auditor'],
  'cargas.cargar': ['admin', 'contador'],
  'conciliaciones.resolver': ['admin', 'contador', 'revisor'],
  'movimientos.descartar': ['admin', 'contador', 'revisor'],
  'movimientos.deshacer_descarte': ['admin', 'contador', 'revisor'],
  'conciliaciones.comentar': ['admin', 'contador', 'revisor'],
  'conciliaciones.reabrir': ['admin', 'contador', 'revisor'],
  'conciliaciones.deshacer_rechazo': ['admin', 'contador', 'revisor'],
  'muestra.verificar': ['admin', 'revisor'],
  'tolerancia.editar': ['admin'],
  'usuarios.gestionar': ['admin'],
  'plataforma.administrar': [],
};

export function rolesConPermiso(permiso: Permiso): readonly Rol[] {
  return MATRIZ_PERMISOS[permiso];
}

/** Permisos de empresa, en el orden de `PERMISOS` (sin los del dueño). */
export const PERMISOS_EMPRESA: readonly PermisoEmpresa[] = PERMISOS.filter(
  (permiso): permiso is PermisoEmpresa =>
    !(PERMISOS_DUENO as readonly Permiso[]).includes(permiso),
);

/**
 * Capacidades de una persona: los permisos de empresa que tiene alguno de
 * sus roles (unión), en el orden de `PERMISOS` y sin repetidos. Es lo que el
 * frontend usa para mostrar menú y botones; el servidor sigue decidiendo con
 * `RolesGuard`.
 */
export function permisosDeRoles(roles: readonly Rol[]): PermisoEmpresa[] {
  return PERMISOS_EMPRESA.filter((permiso) =>
    MATRIZ_PERMISOS[permiso].some((rol) => roles.includes(rol)),
  );
}
