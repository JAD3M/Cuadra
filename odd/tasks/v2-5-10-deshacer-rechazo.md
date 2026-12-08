# v2 · 5.10 Deshacer rechazo

Hallazgo 3 de la verificación manual del demo: rechazar una propuesta es irreversible, mientras que
el descarte tiene «Deshacer descarte» y la confirmación tiene «Reabrir». Esta historia agrega
«Deshacer rechazo», con el patrón del descarte y el control de acceso de Reabrir.

## Specs

- S1. Decisión del usuario: «Deshacer rechazo», como el descarte. El rechazo vuelve a estar abierto y el motor puede proponerlo otra vez. Lleva motivo, queda en la bitácora y lo hace quien rechazó o un admin.
- S2. Modelo: la decisión pasa de `rechazada` a `reabierta` (sin estado nuevo, sin borrar la fila). Después del COMMIT se dispara `conciliar` para que el motor pueda volver a proponer el par. Un rechazo ya dejaba abiertos el CFDI y el movimiento, así que el deshacer solo toca la decisión.
- S3. Acceso: copiar el orden de Reabrir (`src/resolucion/reabrir.service.ts`): candado de empresa → cargar la decisión (404 si no existe en la empresa) → 403 si no es admin ni quien rechazó (registrando el acceso denegado) → 409 si no está `rechazada`. Permiso nuevo en la matriz y en `PERMISOS_PROPIOS` (roles: admin, contador, revisor; el auditor no).
- S4. Motivo obligatorio (400 sin él), como en Reabrir. Queda en la bitácora con la acción nueva `deshacer_rechazo`.
- S5. Autoría: columnas nuevas `rechazada_por_id` y `rechazada_at` en `decisiones`, que llena el rechazo. Decisión del usuario sobre los rechazos previos: «Rellenar el autor desde la bitácora (recomendado)»: la migración copia el `user_id` del evento `rechazar`, y quien rechazó podrá deshacerlo.
- S6. Medición. Decisión del usuario: «Registrar un evento «deshacer_rechazo» (recomendado)»: la tasa de desacuerdo descuenta el rechazo deshecho y queda la historia completa.
- S7. Pantalla: el detalle del caso muestra las propuestas rechazadas con su motivo, quién y cuándo, y el botón «Deshacer rechazo» solo si `puedeDeshacer`. Primero se actualiza el mockup del detalle del caso (tema oscuro y claro) y se acuerda; después el código.
- S8. Registro de la historia. Decisión del usuario: «Dentro de la épica 5 (5.10)». Se agrega a `epics.md` y se matiza el FR-14 («un par rechazado no vuelve») en `epics.md` y en `CUADRA.md`.
- S9. Reglas no negociables: toda query con filtro de `company_id`; montos en `NUMERIC`; columnas en `snake_case`; el motor decide; un falso positivo es peor que no conciliar; columnas o tablas nuevas de dominio con `company_id`, RLS con FORCE, política y GRANTs a `cuadra_app` en la misma migración.

## Tasks

- T1 · S8 · escritor (docs) · historia 5.10 en `epics.md` y FR-14 matizado en `epics.md` y `CUADRA.md` · commit: b8fc4a3 ✅
- T2 · S7 · usuario en Claude Code · mockup del detalle del caso con los rechazos y «Deshacer rechazo», oscuro y claro, con sus números de tablero · tableros «3 · Detalle del caso» y «8 · Detalle del caso (tema claro)», canvas versión 1796698317-4c10 · commit: — (fuera del repo) ✅ (revisado por el usuario)
- T3 · S2-S6, S9 · escritor (backend) · migración (columnas, relleno, CHECK de bitácora y evento de sombra), endpoint, servicio, permiso, DTO del caso con los rechazos, tests de integración · Risk: items 1, 2, 3 · commit: 2c981c4 ✅ (verificador independiente: S2-S6 y S9 pasan; revisión nativa review-ebe324643fcd4147 aprobada)
- T4 · S3, S7 · inline (frontend; sin motivo para un escritor aparte) · espejo del permiso y de la acción de bitácora, tarjeta de rechazos, hook y textos según el mockup de T2, tests · commit: 9b5bffd (espejo del enum y su test, va en el PR del backend), 9736f1a (pantalla) ✅ (329 archivos / 5,244 tests, `tsc` y `eslint` limpios; Risk: none; assess del commit: medio, `under_budget`, sin revisión nativa)
- T5 · S1-S9 · verificación independiente y revisión; bitácora, estado en `CUADRA.md`, PR en español (en cadena si pasa de 400 líneas) · commit: — (en curso: documentación lista; falta el PR en cadena, que es decisión del usuario)

## Log

- L1 (2026-12-07). Hallazgo original, guardado en Engram: «DECISIÓN DE PRODUCTO POR REVISAR: rechazar una propuesta es irreversible. Reabrir solo acepta 'confirmada' (reabrir.service.ts:105, 409 si no); no existe «deshacer rechazo»; el índice ux_decisiones_movimiento_huella_abierta (decision.entity.ts:37) impide volver a proponer un conjunto propuesto o rechazado, y casos.service.ts dice que las rechazadas no casan nunca. El usuario opina que no es correcto.»
- L2 (2026-12-07). El usuario eligió «Deshacer rechazo», como el descarte (recomendado), sobre «dejarlo irreversible pero pedir confirmación» y «las dos cosas».
- L3 (2026-12-07). Respuestas del usuario: rechazos viejos → «Rellenar el autor desde la bitácora (recomendado)»; medición → «Registrar un evento «deshacer_rechazo» (recomendado)»; historia → «Dentro de la épica 5 (5.10)».
- L4 (2026-12-07). Exploración (solo lectura): `reabierta` ya está fuera del índice único y de los filtros del motor (`conciliacion.service.ts:85-93`, `evaluar-par.ts:73-77`), y `ck_decisiones_estado` ya la acepta. No hay `rechazada_por_id`. El caso no devuelve rechazadas (`src/casos/dto/caso.dto.ts:54`). La acción nueva de bitácora requiere migración del CHECK `ck_bitacora_accion` y la prueba de deriva. Riesgo menor: `EVENTOS_SOMBRA` no tiene evento para deshacer.
- L5 (2026-12-07). T3 en 2c981c4: `npm test` completo 130 suites / 2291 tests; verificador sin hallazgos bloqueantes (sugiere dos tests extra: rechazo+deshacer+desmarco en la tasa, y deshacer cuando el movimiento ya se concilió por otra decisión). Revisión nativa (risk, resilience, reliability) aprobada. Corte de entrega: T1+T3 suman ~1480 líneas (la mayoría tests); el PR irá en cadena: backend primero, frontend después.
- L6 (2026-12-07). T2 revisada por el usuario: tableros «3 · Detalle del caso» y «8 · Detalle del caso (tema claro)» (canvas versión 1796698317-4c10). T4 hecha inline: `npm test` del frontend 329 archivos / 5,244 pruebas verdes, `tsc` y `eslint` limpios; Risk: none (el servidor decide `puedeDeshacer`; el espejo solo muestra). No se vio en un navegador y no se observó RED antes de implementar: las pruebas se escribieron junto al código. `assess` del commit de la pantalla: medio, `under_budget`, sin revisión nativa. Se separó el espejo del enum (9b5bffd) para que viaje en el PR del backend, como en 5.6 y 9.4.
