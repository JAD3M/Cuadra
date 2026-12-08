# Cuadra — contexto del proyecto

> Conciliación automática de facturas CFDI contra movimientos bancarios,
> con revisión humana en los casos dudosos.

| | |
|---|---|
| **Estado** | CU-01 a CU-26, más CU-04b · 26 / 26 historias · 99 / 99 pts · Épicas A–H cerradas (CU-24, CU-25 y CU-26 integradas a `master`) |
| **Entrega** | 2 de octubre de 2026 (backend, CU-01 a CU-18); el frontend (CU-19 a CU-26) no tiene fecha; todo está integrado |
| **Contexto** | Estancia profesional en michelada.io |
| **Alcance** | 26 historias · 99 puntos (69 del backend y 30 de la interfaz) · 9 días hábiles para el backend |
| **Última actualización** | 7 oct 2026 |

Este archivo es la fuente de verdad del proyecto. Vive en la raíz del repo.
Si usas un agente de código, apúntalo aquí desde `CLAUDE.md` o `AGENTS.md`
para que lo lea antes de tocar nada.

---

## 1. El problema

El CFDI dice que **se debe** cobrar algo. El estado de cuenta dice que
**entró** dinero. Nada los une automáticamente.

Cada mes alguien en contabilidad abre el archivo del banco al lado del
listado de facturas y los empata a mano, línea por línea. Con unos cientos
de movimientos son días de trabajo, y los errores de asignación no dejan
rastro: un pago mal empatado se descubre meses después, cuando un cliente
reclama que ya pagó.

Tres cosas lo hacen difícil de automatizar:

- **Cada banco entrega su estado de cuenta distinto.** Columnas, formatos
  de fecha, cómo nombran la referencia. No hay estándar.
- **El match rara vez es exacto.** Llegan pagos con comisión descontada,
  pagos que cubren varias facturas, referencias mal capturadas.
- **PUE y PPD son lógicas distintas.** Una factura de pago en una
  exhibición se liquida de golpe; una de pago diferido se paga en partes y
  además exige su complemento de pago.

### El requisito silencioso

**Un falso positivo es peor que no conciliar.** Marcar como pagada una
factura que no se pagó rompe la contabilidad de forma difícil de detectar.
Esto define todo el diseño: el sistema solo concilia solo cuando la
evidencia es fuerte; todo lo demás va a revisión humana.

---

## 2. Cómo funciona

```mermaid
flowchart LR
  A["CFDI 4.0<br/>(XML)"] --> C["Ingesta<br/>valida · dedup"]
  B["Estado de cuenta<br/>(CSV)"] --> C
  C -->|encola| D["Cola<br/>BullMQ"]
  D --> E["Motor de reglas"]
  E --> F["Conciliado<br/>evidencia fuerte"]
  E --> G["Ambiguo<br/>LLM sugiere y explica"]
  E --> H["Sin match"]
  G --> I["Bandeja de revisión<br/>decide un humano"]
  H --> I
```

El motor de reglas es quien decide. El LLM solo interviene en la rama
ambigua y nunca cierra un caso por su cuenta. Si el modelo falla, el
movimiento cae en la bandeja — que es el comportamiento correcto de todos
modos.

### Las reglas del match

Cuatro señales: **monto, fecha, RFC y referencia.**

1. La referencia normalizada (sin guiones, espacios ni ceros a la
   izquierda) es la primera llave.
2. El monto con tolerancia configurable es el confirmador.
3. Si el monto difiere más de la tolerancia, el par baja a sugerencia y no
   se concilia.

Todo el pipeline es idempotente: la huella de cada archivo se guarda como
hash, así que subir el mismo estado de cuenta dos veces no duplica
movimientos.

---

## 3. Infraestructura

```mermaid
flowchart LR
  subgraph compose["docker compose"]
    api["api — NestJS<br/>auth · cfdi · bancos · conciliacion"]
    pg[("postgres")]
    redis[("redis<br/>colas BullMQ")]
    api -->|TypeORM| pg
    api -->|jobs| redis
  end
  api -->|"HTTPS · solo ambiguos"| llm["Proveedor LLM"]
```

Tres contenedores y un comando. El módulo `sugerencias` es el único que
habla con el LLM, detrás de una interfaz propia (`ProveedorSugerencia`) — cambiar de proveedor, o
pasar a un modelo local, es reemplazar un adaptador sin tocar el motor de
reglas.

### Stack

| Pieza | Para qué | Por qué ésta |
|---|---|---|
| NestJS | API y lógica de dominio | Módulos con fronteras explícitas: la misma estructura que tendrían los microservicios, sin la red en medio |
| PostgreSQL | Facturas, movimientos, conciliaciones, bitácora | `NUMERIC` exacto, `JSONB` para el CFDI crudo, índices parciales, RLS para multiempresa |
| Redis + BullMQ | Procesamiento en segundo plano | Un estado de cuenta con cientos de movimientos no cabe en un request |
| Docker Compose | Levantar todo con un comando | Requisito de demo, no lujo |
| Jest | Tests del parseo y del motor | Es donde vive el riesgo real |

Complementos: `fast-xml-parser` para el CFDI, `zod` o `class-validator`
para validar lo que entra, Swagger generado por decoradores de Nest.

### Convenciones

- Nombres de columna en `snake_case` (`company_id`), traducidos a camelCase
  por el ORM. Postgres distingue mayúsculas si se citan identificadores.
- Montos siempre en `NUMERIC`, nunca en flotante.
- Ninguna query del dominio sale sin filtro de `company_id`.

---

## 4. Modelo de datos, tabla por tabla

### El mapa

```mermaid
flowchart TD
  subgraph L1["1 · quién eres"]
    companies[(companies)]
    ucr[(user_company_roles)]
    users[(users)]
  end
  subgraph L2["2 · qué subiste"]
    cargas[(cargas)]
  end
  subgraph L3["3 · qué hay adentro"]
    cfdi[(cfdi)]
    movimientos[(movimientos)]
  end
  subgraph L4["4 · qué concluimos"]
    conciliaciones[(conciliaciones)]
  end
  bitacora[(bitacora<br/>observa todo)]

  companies --- ucr --- users
  companies --> cargas
  cargas --> cfdi
  cargas --> movimientos
  cfdi --> conciliaciones
  movimientos --> conciliaciones
  conciliaciones -.-> bitacora
```

Cuatro capas: **quién eres**, **qué subiste**, **qué hay adentro**, **qué
concluimos** — y la bitácora observando todo. Las seis tablas de dominio
llevan `company_id` con FK `RESTRICT`: no se puede borrar una empresa que
todavía tiene datos.

---

### `companies` — la raíz

Las empresas que usan el sistema. Es el inquilino.

| Columna | Tipo | Notas |
|---|---|---|
| `rfc` | varchar(13) | único |
| `razon_social` | varchar(255) | |
| `regimen_fiscal` | varchar(3) | opcional, catálogo `c_RegimenFiscal` |
| `activa` | boolean | default `true` |

**No lleva `company_id` porque lo es.** Único caso del esquema.

`varchar(13)` porque el RFC es de 12 para persona moral y 13 para física.
`activa` en vez de borrar: cuando un cliente se va se desactiva, porque
borrarlo rompería su contabilidad histórica — y la FK `RESTRICT` de hecho lo
impide.

### `users` — globales, no de una empresa

| Columna | Tipo | Notas |
|---|---|---|
| `email` | varchar(320) | único sobre `lower(email)` |
| `nombre` | varchar(255) | |
| `password_hash` | varchar(255) | nunca texto plano |
| `activo` | boolean | default `true` |

**Un usuario no pertenece a una empresa**, pertenece al sistema. Es lo que
permite que un contador externo atienda tres clientes con una sola cuenta,
en vez de tres cuentas con tres contraseñas.

`varchar(320)` es el máximo del estándar de correo: 64 de parte local + `@`
+ 255 de dominio. El nombre `password_hash` es documentación: quien lo lea
sabe que ahí no va texto plano.

**La unicidad va sobre `lower(email)`, no sobre `email`.** Un `UNIQUE` plano
deja convivir `ana@x.mx` y `Ana@x.mx` como dos personas distintas, y el día
que el login normalice a minúsculas una de las dos queda inalcanzable para
siempre. El índice es `ux_users_email_lower`, y el login busca comparando
`lower(email)` — si buscara por `email` directo, el índice no lo usaría
nadie.

### `user_company_roles` — la tabla puente

| Columna | Tipo | Notas |
|---|---|---|
| `user_id` | uuid | FK → users, `CASCADE` |
| `company_id` | uuid | FK → companies, `CASCADE` |
| `rol` | varchar(32) | `admin` · `contador` · `revisor` |

Sin ella el rol viviría en `users` —y sería global— o en `companies` —y no
sabrías de quién. `CASCADE` en ambas llaves porque un acceso de un usuario
que ya no existe no significa nada.

**La unicidad es sobre la terna `(user_id, company_id, rol)`**, no sobre el
par: una persona puede tener dos roles en la misma empresa, a propósito. Ver
[D-08](#d-08--varios-roles-por-persona-y-la-segregación-a-nivel-de-acción).

Historias: CU-03, CU-04.

### `cargas` — la puerta de entrada

| Columna | Tipo | Notas |
|---|---|---|
| `tipo` | varchar(32) | `cfdi` · `estado_cuenta` |
| `estado` | varchar(32) | pendiente → procesando → procesada / con_errores / fallida (CU-08). `pendiente_vista_previa` (v2, 3.3): un PDF cuyos saldos cuadran, con sus movimientos en espera; no entra a la cola ni a conciliación. `rechazada` (v2, 3.4): el contador descartó la vista previa (su motivo queda en `motivo_rechazo`, v2, 3.7); no entra nada a `movimientos`. Se distingue de `fallida` (falló la lectura) |
| `saldo_inicial`, `saldo_final` | NUMERIC(18,4) | v2, 3.4: los saldos del PDF, escritos al guardarlo; nulos en cargas que no vienen de PDF (y en las de la 3.3 anteriores a la migración) |
| `nombre_archivo` | varchar(512) | como lo llamó el usuario |
| `hash_archivo` | char(64) | SHA-256 en hex: del archivo (estado de cuenta) o de los hashes ordenados del lote (CFDI) |
| `total_registros`, `registros_ok`, `registros_error`, `registros_existentes` | int | `CHECK >= 0`; suma exacta al terminar (`ck_cargas_total_cuadra`) |
| `resultados` | jsonb | CFDI: uno por archivo; estado de cuenta: una por fila que no entró |
| `banco`, `cuenta` | varchar(128), varchar(32) | estado de cuenta: se copian a cada movimiento (CU-09) |
| `error_mensaje` | text | solo en `fallida`, genérico |
| `subido_por_id` | uuid | FK `SET NULL` |

Sin esta tabla no sabrías de dónde vino cada factura. `char(64)` y no
`varchar` porque un SHA-256 en hexadecimal mide exactamente 64 caracteres
siempre.

El índice único `(company_id, hash_archivo)` es la idempotencia de CU-07.
`subido_por_id` con `SET NULL`: si el usuario se va, la carga sobrevive sin
dueño — es información histórica que no debe desaparecer porque alguien
renunció.

Historias: CU-06, CU-07, CU-08, CU-09.

### `cfdi` — la tabla con más decisiones

| Columna | Tipo | Notas |
|---|---|---|
| `uuid_fiscal` | varchar(36) | folio fiscal del SAT |
| `rfc_emisor`, `rfc_receptor` | varchar(13) | |
| `fecha_emision` | **timestamp** | sin zona horaria |
| `tipo_comprobante` | varchar(1) | `I` `E` `T` `N` `P` |
| `moneda` | char(3) | default `MXN` |
| `tipo_cambio` | numeric(18,**6**) | opcional |
| `subtotal`, `descuento`, `total` | numeric(18,4) | |
| `metodo_pago` | varchar(3) | `PUE` / `PPD` |
| `forma_pago` | varchar(2) | catálogo del SAT |
| `estado` | varchar(32) | abierta · conciliada · cancelada |
| `xml_raw` | **jsonb** | obligatorio |

**`fecha_emision` es `timestamp`, no `timestamptz`** — la única columna del
esquema sin zona horaria, y es correcto: el SAT emite la fecha en hora local
sin offset. Convertirla a UTC inventaría un dato que el documento no tiene, y
una factura del 31 de marzo podría volverse del 1 de abril.

**`tipo_cambio` con 6 decimales**, no 4: los montos llevan 4 porque es lo que
el SAT permite en impuestos, pero el tipo de cambio se cotiza con más
precisión.

**`uuid_fiscal` único por `(company_id, uuid_fiscal)`, no global.** El folio
es irrepetible en México, pero dos empresas del mismo grupo pueden recibir el
mismo CFDI y cada una lo concilia. Hay dos tests que prueban los dos lados.

**Índice parcial** `(company_id, rfc_emisor) WHERE estado = 'abierta'`: al año
habrá miles de conciliadas y decenas abiertas; el motor solo busca entre las
abiertas, así que el índice se mantiene pequeño para siempre.

**`ck_cfdi_xml_raw_integro`** exige que `xml_raw` sea un objeto y contenga la
llave `_xml` con el XML tal como llegó. El criterio "se conserva íntegro"
dejó de ser promesa. Además, si mañana hace falta un campo del SAT no
previsto, está ahí sin migrar nada.

Historias: CU-05, CU-06; es la fuente de candidatos de CU-11.

### `movimientos` — cada línea del banco

| Columna | Tipo | Notas |
|---|---|---|
| `linea_numero` | int | línea física del archivo, encabezado = 1 (CU-09), `CHECK >= 0` |
| `fecha` | **date** | sin hora |
| `descripcion` | text | |
| `referencia` | varchar(128) | opcional |
| `monto` | numeric(18,4) | `CHECK <> 0` |
| `banco`, `cuenta` | varchar | opcionales |
| `estado` | varchar(32) | abierto · conciliado · descartado · `pendiente_revision` (v2, 3.5): un dudoso (misma huella que uno existente pero otra referencia cruda); no se concilia ni se descarta, queda fuera de la bandeja y de la conciliación |
| `huella` | varchar(70) | v2, 3.5: `v1:` + SHA-256 de cuenta normalizada, fecha, monto con 4 decimales y referencia normalizada. Nula en filas que no la tienen. Índice **no único** `ix_movimientos_company_id_huella` sobre `(company_id, huella)` |

**`fecha` es `date`**: el banco da el día, no la hora. Guardar medianoche
inventaría precisión y al convertir zonas podría saltar al día anterior.

**Los movimientos se clasifican por huella, con multiplicidad (v2, 3.5).**
Reprocesar el mismo archivo ya no duplica, pero tampoco se deduplica a ciegas
por contenido: dos cargos legítimos pueden ser idénticos el mismo día — dos
pagos de $500 del mismo cliente son dos pagos. Por eso cada movimiento nuevo
se empareja uno a uno contra los que ya existen en la empresa, en cualquier
estado:

- **Exacto:** misma huella y misma referencia cruda (tras `trim`). Se omite y
  se cuenta en `registros_existentes`.
- **Dudoso:** misma huella pero referencia cruda distinta. Entra como
  `pendiente_revision`, sin conciliar ni descartar.
- **Nuevo:** sin pareja. Entra como `abierto`.
- **Multiplicidad:** el emparejamiento es 1 a 1, así que filas idénticas
  legítimas dentro de un mismo archivo se respetan por cantidad; el lote no se
  empareja consigo mismo.

La clasificación (`src/bancos/clasificar-huellas.ts`) corre dentro del candado
de empresa (AD-19), tanto al aceptar la vista previa de un PDF como en el
worker del CSV, para que dos cargas simultáneas no dupliquen. La huella la
calcula `huellaMovimiento` (`src/bancos/huella-movimiento.ts`); la función SQL
`huella_movimiento` hace lo mismo para el backfill de las filas viejas, que la
migración `1790710400000-HuellaMovimientos` ejecuta empresa por empresa (el
RLS con FORCE lo exige), y una prueba de paridad compara ambas. El índice no es
único a propósito: la unicidad la decide el emparejamiento, no la base.

**`referencia_norm` (CU-11):** columna generada `STORED` con su índice
`(company_id, referencia_norm)`, calculada por la función SQL
`normalizar_referencia` para que ninguna vía de inserción la olvide. Quita
todo lo que no sea `[A-Za-z0-9]`, pasa a mayúsculas y borra los ceros a la
izquierda solo del primer bloque de dígitos tras las letras iniciales
(`A-0001001` → `A1001`). El normalizador de TypeScript
(`src/conciliacion/referencia-normalizer.ts`) implementa lo mismo y
`referencia-normalizer.paridad.spec.ts` compara ambos contra Postgres.

- **Decisión de diseño:** declarar una columna generada en la entidad hace
  que el ejecutor de TypeORM cree `typeorm_metadata` en cada corrida, así
  que ninguna migración puede dejar esa tabla ausente al revertir. La
  migración solo inserta y borra su fila, y la prueba de reversibilidad de
  `esquema.spec.ts` exime esa tabla igual que `migrations`.
- **Hueco aceptado:** dígitos pegados a la serie sin separador (el banco
  escribe `120034` para serie 12, folio 0034) no coinciden.

#### Formato canónico del estado de cuenta (CU-09)

`POST /cargas/estado-cuenta`, multipart: un archivo en el campo `archivo`
(`.csv`, 10 MB máximo) y, opcionales, `banco` (≤ 128) y `cuenta` (≤ 32,
se guarda tal como llega: el cliente solo pide los últimos dígitos y el
servidor no la enmascara), que se copian a cada movimiento, y `perfil` (CU-10, por
defecto `cuadra`). Roles admin y contador. El formato canónico es el perfil
`cuadra` (`src/bancos/perfiles/cuadra.json`); el de cada banco se normaliza
a estos mismos datos, más la moneda, que el perfil siempre declara.

```csv
fecha,descripcion,referencia,monto,moneda
2026-09-01,DEPOSITO SPEI FERRETERIA DEL BAJIO,A1001,4466.58,MXN
2026-09-02,"PAGO FACTURA A-1001, A-1002",,-1500.00,MXN
```

| Regla | Detalle |
|---|---|
| Codificación | UTF-8; el BOM se tolera. Latin-1 u otra → 400. |
| Separador | Coma, con comillas dobles estándar: `""` dentro de comillas es una comilla, y un campo entre comillas puede traer comas y saltos de línea. Fin de línea LF o CRLF. |
| Encabezados | Exactamente `fecha,descripcion,referencia,monto`, en ese orden y en minúsculas, más la columna obligatoria `moneda` (en cualquier posición). Otro → 400. |
| `fecha` | `AAAA-MM-DD`, un día que exista. |
| `descripcion` | Obligatoria; no puede ser solo espacios. |
| `referencia` | Opcional (vacía = sin referencia), máximo 128 caracteres. |
| `monto` | Con signo: positivo = abono, negativo = cargo. Punto decimal, sin separador de miles ni notación científica, máximo 4 decimales y 14 enteros, distinto de 0. |
| `moneda` | **Obligatoria**, en cualquier posición del encabezado. Toda fila debe decir `MXN` (sin importar mayúsculas ni espacios). Sin la columna en el encabezado, o con una celda vacía, se rechaza el archivo completo (400, `error: "moneda_faltante"`: «El estado de cuenta no declara su moneda. Agrega la columna "moneda" con MXN en todas las filas.»). Con cualquier otra moneda también se rechaza (400, `error: "moneda_no_mxn"`: «El estado de cuenta no está en MXN. Cuadra solo procesa estados de cuenta en pesos mexicanos.»). En ambos casos sin carga ni movimientos. No se asume MXN por omisión. Los perfiles de banco declaran su moneda con el campo `moneda` del JSON en lugar de la columna. |

- **Archivo completo, en el POST, antes de guardar nada:** extensión,
  UTF-8, sin bytes nulos, CSV bien formado (comillas cerradas), encabezados
  exactos y al menos una fila. Si falla → 400 con motivo y no se crea
  carga.
- **Cada fila, en el worker:** una fila malformada (columnas de más o de
  menos, fecha inválida, monto no numérico, en 0 o con más de 4 decimales,
  referencia larga, descripción vacía) se reporta como `{fila, motivo}` en
  `cargas.resultados`, y el resto se carga. `fila` es la línea física: el
  contador la encuentra al abrir el archivo.
- Las líneas vacías se ignoran y no cuentan como filas.
- Idempotencia: SHA-256 del archivo. El mismo archivo dos veces en la
  empresa → 200 `yaExistia`, sin movimientos nuevos.

#### Cómo agregar un banco (CU-10)

Agregar un banco es configuración, no código: un archivo
`src/bancos/perfiles/<id>.json`, con el `id` igual al nombre del archivo, y
reiniciar la api. El perfil dice cómo leer el CSV del banco:
- codificación (`utf-8` o `windows-1252`) y separador (`,`, `;` o tabulador);
- cuántas líneas de preámbulo saltar antes del encabezado;
- la fila de encabezados **exacta y completa**, en orden, incluidas las
  columnas que no se usan, como el saldo. Si el banco cambia su formato, el
  archivo se rechaza en vez de leerse mal;
- qué encabezado es la fecha, el concepto y la referencia (opcional), y el
  monto: una columna con signo, o `cargo` + `abono` (monto = abono − cargo;
  sin signo, exactamente uno por fila);
- la moneda, **obligatoria**: o `"moneda": "MXN"` (código fijo del perfil, el
  caso de los bancos) o `"columnaMoneda"` (el encabezado de una columna del
  archivo que no va en `encabezados`; la usa el perfil `cuadra`). Exactamente
  una de las dos. Cuadra solo procesa MXN: un perfil con otra moneda rechaza
  todo archivo con `moneda_no_mxn`;
- el formato de fecha y los separadores de miles y decimal.

Solo datos: nada de funciones, regex ni código en el JSON. Se validan con
Zod al arrancar (`src/bancos/perfil.ts`), y un perfil inválido impide que la
api levante, con el archivo y el campo en el error. Las líneas que se
reportan son las del archivo original, preámbulo incluido. `GET
/bancos/perfiles` lista los disponibles.

```json
{
  "id": "banco-norte",
  "nombre": "Banco del Norte (sintético)",
  "codificacion": "utf-8",
  "separador": ",",
  "lineasPreambulo": 0,
  "encabezados": ["Fecha", "Concepto", "Referencia", "Cargo", "Abono", "Saldo"],
  "columnas": {
    "fecha": "Fecha",
    "concepto": "Concepto",
    "referencia": "Referencia",
    "cargo": "Cargo",
    "abono": "Abono"
  },
  "moneda": "MXN",
  "formatoFecha": "DD/MM/AAAA",
  "separadorMiles": ",",
  "separadorDecimal": "."
}
```

`formatoFecha`: `AAAA-MM-DD`, `DD/MM/AAAA` o `DD-MM-AAAA`.
`separadorMiles`: `","`, `"."` o `null`. `separadorDecimal`: `"."` o `","`.
Con monto con signo, `"columnas"` lleva `"monto"` en lugar de `"cargo"` y
`"abono"`.

Historias: CU-09, CU-10.

#### Estado de cuenta en PDF (v2, historia 3.2)

Los bancos en PDF no usan perfil JSON: cada uno es un lector puro en código
(`src/bancos/pdf/`), registrado en `lectores-pdf.ts`; hoy solo `bbva`. El
texto sale del PDF con `unpdf` (`extraerTextoPdf`) y el lector devuelve saldo
inicial, saldo final, movimientos en el formato canónico y las líneas que no
pudo leer. El signo se deduce del saldo corrido, porque la extracción pierde
la columna cargo/abono; si no cuadra, la línea no se lee.
`POST /cargas/estado-cuenta/pdf` (permiso `cargas.cargar`; multipart
`archivo` + `banco`). Desde la historia 3.3 **guarda lo que cuadra y rechaza
todo lo demás**:

- **Cuadre:** una sola función común, `cuadrarSaldos` (`src/bancos/cuadre-saldos.ts`):
  saldo inicial + movimientos = saldo final, exacto, tolerancia cero, con
  `dinero` (nunca flotantes), igual para cualquier banco.
- **Orden de las comprobaciones:** errores del lector (`pdf_sin_texto`,
  `pdf_ilegible`, `moneda_no_mxn`) → `saldos_no_cuadran` → `lineas_no_leidas`
  (cualquier línea sin leer rechaza, aunque los saldos cuadren) →
  `sin_movimientos`. El 400 trae `error`, `message` y las líneas no leídas
  (`{linea, texto}`); `saldos_no_cuadran` suma `saldoFinal`, `saldoEsperado` y
  `diferencia`.
- **Rechazo:** no crea carga ni movimientos. Deja una entrada de bitácora
  `rechazar` sobre `cargas`, sin `entidad_id`, con archivo, banco, motivo y
  conteos (nunca el contenido ni el texto de las líneas); se escribe en su
  propia transacción para que sobreviva al 400.
- **Éxito:** una sola transacción crea la carga en `pendiente_vista_previa`
  (no se encola), guarda los movimientos en `movimientos_pendientes` y deja la
  bitácora `cargar`. Solo se guardan los movimientos leídos y el hash; **no se
  guarda el PDF**. La respuesta suma `cargaId`, `estado` y `yaExistia`.
- **Idempotencia:** el mismo PDF en la empresa devuelve la carga existente con
  `yaExistia`, sin duplicar nada (índice único por empresa y hash). Un PDF
  rechazado se puede volver a subir: reabre la misma carga (mismo hash) con la
  espera rellenada y responde `yaExistia: false`.
- **`movimientos_pendientes`:** la zona de espera, con las mismas columnas de
  dato que `movimientos`, `company_id`, RLS con FORCE y política; `cuadra_app`
  tiene `SELECT`, `INSERT` y, desde la 3.4, `DELETE` (solo de su empresa, por
  RLS), para vaciarla al aceptar o rechazar.

**Vista previa (v2, historia 3.4).** El contador revisa lo que se leyó antes de
que entre a conciliación:

- `GET /cargas/:id/vista-previa` (`cargas.ver`): movimientos (fecha, monto,
  referencia), total y saldos, con montos como texto NUMERIC. 404 si la carga no
  existe, es ajena o no está en `pendiente_vista_previa`.
- `POST /cargas/:id/aceptar` (`cargas.cargar`): toma el candado de empresa
  (AD-19), pasa las filas a `movimientos` con un `INSERT … SELECT` en una sola
  transacción (exige que lo movido cuadre con `total_registros`, si no
  revierte), vacía la espera y deja la carga `procesada`. La conciliación y las
  sugerencias se arrancan después del commit y no hacen fallar la respuesta.
  Bitácora `confirmar` sobre `cargas`. 409 si ya no está en espera.
- `POST /cargas/:id/rechazar` (`cargas.cargar`): vacía la espera y deja la carga
  `rechazada`; nada entra a `movimientos`. Bitácora `rechazar` sobre `cargas`.
- Sin `cargas.cargar`: 403 y `acceso_denegado` en bitácora. Mientras la carga
  espera, bandeja y conciliación no ven sus movimientos.
- Frontend: pantalla `/cargas/:cargaId/vista-previa` (mockup 18 «Vista previa
  del PDF»), con el enlace «Revisar vista previa» en Cargas. Un corte de red al
  decidir muestra «No pudimos confirmar el resultado», sin afirmar que no se
  aplicó nada.

**Pendientes (3.4):** el lector de BBVA sigue sin validarse con un PDF real y
aceptar manda datos de ese lector a conciliación; el revisor no tiene
`cargas.ver` a propósito (FR-9, FR-53, la matriz y el mockup de Cargas coinciden: ve la
pantalla «sin acceso»; la nota anterior que decía lo contrario era un error);
`ContratoError` se clasifica como `servidor` aunque la
escritura probablemente se aplicó.

**Huellas (v2, historia 3.5).** La vista previa y el resultado del CSV
distinguen lo nuevo de lo que ya estaba:

- `GET /cargas/:id/vista-previa` suma `resumen {nuevos, existentes, dudosos}`
  (informativo, sin candado) y una `clase` por movimiento. La pantalla muestra
  «Qué pasará al aceptar» y una columna Estado.
- Aceptar reclasifica dentro del candado e importa **nuevos y dudosos**; omite
  los exactos. La respuesta suma `nuevos`, `existentes` y `dudosos`; conciliar
  y sugerir solo arrancan si hay al menos un nuevo.
- El CSV omite los exactos y los cuenta en `registros_existentes`; los dudosos
  cuentan en `registros_ok` y entran como `pendiente_revision`.
- Cargas muestra «N nuevos, M ya existían, K dudosos, E con error». `dudosos`
  se calcula al consultar la carga (count de sus movimientos
  `pendiente_revision`, solo en estados de cuenta `procesada`/`con_errores`),
  sin migración de contador y sin índice en `movimientos.carga_id`.

**Pendientes (3.5):** no hay pantalla para resolver un `pendiente_revision`:
quedan estacionados, fuera de la conciliación y de la bandeja. Si el conteo de
`dudosos` se vuelve lento, evaluar un índice en `movimientos.carga_id`. La
moneda duplicada entre el lector y la normalización sigue pendiente de
refactor. El lector de BBVA sigue sin validarse con un PDF real.

**Vista previa levantada por banco (v2, historia 3.6).** La vista previa de un
PDF es obligatoria hasta que el dueño la levanta para ese banco:

- Tabla `bancos_vista_previa` (`banco` PK normalizado en minúsculas,
  `levantada_por` FK a `plataforma_usuarios`, `levantada_en`). Clase 3 (AD-2):
  global, sin `company_id` ni RLS; solo `plataforma/` la nombra y `cuadra_app`
  tiene `SELECT` e `INSERT`. `cargas` pregunta a
  `BancosVistaPrevia.estaLevantado(banco)`.
- «Revisada» es solo una carga **aceptada** (`procesada`, de PDF, con
  `saldo_inicial`); las rechazadas no cuentan. El mínimo es 5
  (`MINIMO_CARGAS_ACEPTADAS`) y sale del backend como `minimoAceptadas`. El
  conteo se calcula por consulta con `cargas_aceptadas_por_banco()`
  (`SECURITY DEFINER`, `search_path` fijo, `EXECUTE` solo `cuadra_app`, devuelve
  solo banco y conteo); nunca hay un contador guardado.
- **Operación:** el rol que migra (dueño de la función) debe ser superusuario o
  `BYPASSRLS`, porque `cargas` tiene RLS con FORCE y si no el conteo daría cero.
  La migración falla con un error claro si no lo es.
- Endpoints del dueño: `GET /plataforma/bancos` y `POST
  /plataforma/bancos/:banco/levantar-vista-previa` (422 con menos de 5
  aceptadas, 409 si ya estaba levantado, 404 banco desconocido, 403 a sesiones
  de empresa). Una sola transacción con `bitacora_plataforma` (acción
  `levantar_vista_previa`); `ON CONFLICT DO NOTHING` para la carrera.
- Con el banco levantado, el PDF que cuadra pasa directo a conciliación por
  `VistaPreviaService.aceptar` (mismas huellas, dudosos y contadores); el
  cuadre de saldos sigue aplicando y la bitácora `confirmar` lleva
  `datos.via = 'banco_levantado'`. Sin levantar, igual que antes.
- Frontend: sección «Bancos» en la pantalla del dueño (mockup en
  `Plataforma.dc.html` y `PlataformaClaro.dc.html`); la lectura de PDF solo
  avisa que «quedan en espera» con `pendiente_vista_previa`.

**Pendientes (3.6):** levantar no es reversible desde la API (sin operación
inversa). Falta la verificación visual de «Bancos» en tema claro y oscuro. Los
tests de cargas con banco levantado simulan el estado con un spy porque
`arquitectura.spec` prohíbe que `cargas` nombre la tabla.

**Motivo del descarte (v2, historia 3.7), terminada el 3 nov 2026.** Admin y
contador abren una carga `rechazada` desde Cargas y ven por qué se descartó:

- `cargas.motivo_rechazo` (texto, nulo): migración
  `1790710600000-MotivoRechazoCarga`. `POST /cargas/:id/rechazar` acepta
  `motivo` opcional (texto, recortado, máximo 500); si falta o va en blanco se
  guarda «Descartada desde la vista previa». `GET /cargas/:id` expone
  `motivoRechazo`; carga de otra empresa responde 404.
- Frontend: la Vista previa gana el campo «Motivo (opcional)» al confirmar el
  rechazo; en Cargas la fila `rechazada` se expande (una abierta a la vez) y
  pide el motivo a `GET /cargas/:id`. Mockups 4 y 18 actualizados y aprobados.
- Solo cuenta el descarte de la vista previa. El texto de líneas no leídas no se
  guarda: AD-8 rechaza el PDF antes de crear la carga.

**Pendientes (3.7):** crear la carga `rechazada` por cuadre o líneas ilegibles,
con motivo y líneas, sería historia aparte y exige enmendar AD-8; solo si el
contador lo necesita. Falta la verificación visual en navegador.

**Tablas de decisiones (v2, historia 4.1), terminada el 4 nov 2026.** Paso 1 y 2
de AD-20: el modelo nuevo existe y tiene los datos de la v1, pero la aplicación
sigue leyendo y escribiendo `conciliaciones` (eso es la 4.2):

- `decisiones` y `decision_lineas`: migración `1790710700000-TablasDecisiones`.
  Clase 1 (`company_id`, RLS con FORCE, política, GRANTs `SELECT, INSERT, UPDATE`
  sin `DELETE`). Estados `VARCHAR` con `CHECK` (`ESTADOS_DECISION`,
  `TIPOS_DECISION` en `tipos.ts`, con espejo en el frontend). Columnas
  generadas `vigente` e índices únicos parciales: una decisión vigente por
  movimiento y una línea vigente por factura. FK compuesta
  `(decision_id, estado_decision)` con `ON UPDATE CASCADE`.
- `huella_conjunto(uuid[])`: función SQL (`'v1:'` + sha256 de los ids ordenados
  unidos con `|`) con espejo en `src/conciliacion/huella-conjunto.ts` y prueba
  de paridad. Migración `1790710800000-HuellaConjunto`.
- Copia de la v1: migración `1790710900000-CopiarConciliacionesADecisiones`.
  Cada fila de `conciliaciones` nace como decisión con el mismo `id` y una
  línea; es idempotente y falla si los conteos no coinciden.

**Pendientes (4.1):** `decision_comentarios` entró con la 5.9. La FK compuesta de
AD-4 no incluye `company_id`: solo el dueño del esquema podría cruzar empresas
(RLS cubre al rol de la app); cerrarlo exige enmendar el spine.

**Propuestas y confirmaciones sobre decisiones (v2, historia 4.2), terminada el
4 nov 2026.** Paso 3 de AD-20: toda la aplicación lee y escribe `decisiones` y
`decision_lineas`; `conciliaciones` queda solo como historial hasta la 4.3. La
API y el frontend no cambian (`/conciliaciones/:id/*`, `conciliacionId` = id de
la decisión):

- Motor y sugerencias de la IA insertan decisión, línea y bitácora (entidad
  `decisiones`) en una sola sentencia. «Vigente» es `propuesta` o `confirmada`;
  una `rechazada` bloquea volver a proponer el par y una `obsoleta` no. Un
  rechazo puede deshacerse por quien lo rechazó o un admin (historia 5.10):
  la decisión pasa a `reabierta` y el motor puede volver a
  proponer el par.
- Confirmar es una sola sentencia atómica: confirma, pasa las hermanas (mismo
  movimiento o mismo CFDI) a `obsoleta`, cierra factura y movimiento y escribe
  la bitácora (`confirmar` y un `rechazar` por hermana). Bloqueo AD-19: candado
  de empresa, decisiones por `id`, CFDI, movimiento. Se verifica `rowCount` y
  la auditoría; un `rowCount` en 0, un choque de unicidad (`23505`) o una
  transición fuera de la tabla de AD-4 dan 409, nunca 500.
- Bandeja y detalle del caso leen `decisiones`; las `obsoleta` y `rechazada` no
  aparecen. El historial de bitácora junta las filas históricas
  (`conciliaciones`) y las nuevas (`decisiones`) por el mismo id.

**Retiro de `conciliaciones` (v2, historia 4.3), terminada el 4 nov 2026.** Paso 4
de AD-20: la tabla vieja ya no existe; `decisiones` y `decision_lineas` son la
única fuente de verdad de una confirmación:

- Migración `1790711000000-RetirarConciliaciones`. `up` verifica por empresa que
  cada fila tenga su decisión (mismo id y movimiento) y su línea (mismo CFDI) y
  falla sin cambiar nada si no; luego borra la tabla. La bitácora conserva sus
  filas históricas de la entidad `conciliaciones`.
- `down` recrea la tabla idéntica (RLS con FORCE, política y GRANTs) y la
  repuebla desde `decisiones`, de mejor esfuerzo: no devuelve decisiones con
  varias líneas ni en estados que la tabla vieja no tenía. Corre con el rol
  dueño (`cuadra_app` no tiene `DELETE`); el procedimiento y el respaldo previo
  están en `docs/despliegue.md`.
- Una prueba de arquitectura impide que el código de producción vuelva a nombrar
  la tabla (SQL, `@Entity` o la entidad `Conciliacion`). Quedan nombres
  históricos que no cuentan: la entidad en la bitácora, la ruta `/conciliaciones`
  y el permiso `conciliaciones.resolver`.

**Pendientes (4.3):** que el `down` registre cuántas decisiones omite al
restaurar (hoy lo hace en silencio, documentado). La reversión no se probó en
producción.

**Pareja de factura y pago (v2, historia 4.4), terminada el 4 nov 2026.** El
motor propone, con su regla y su confianza, y nunca cierra un caso (AD-3):

- Un CFDI que no está en MXN no se empata. Si la referencia del movimiento lo
  señala, el caso queda con el motivo `moneda_no_soportada` (migración
  `1790712000000-MonedaNoSoportada`).
- Cada propuesta de una regla lleva su `confianza` (`alta`, `media`, `baja`),
  derivada de la puntuación: regla 1 `alta`, regla 2 `media`, regla 3 `baja`. Las
  propuestas de la IA no llevan nivel de regla.
- Una prueba de arquitectura impide que `conciliacion/` y `sugerencias/`
  escriban una decisión `confirmada` o las columnas de la persona.

**Pendientes (4.4):** mostrar el nivel en la pantalla del caso (antes hay que
actualizar el mockup); probar directamente el `down` de la migración nueva
(resuelto en la 4.5).

**Depósito que cubre varias facturas (v2, historia 4.5), terminada el 4 nov 2026.**
El motor propone un depósito que paga varias facturas a la vez, sin cerrar nunca
el caso (AD-3, AD-4):

- Una propuesta de grupo es una decisión con una línea por factura y la diferencia
  del grupo (`regla = suma_grupo`, puntuación 0.6, nivel `media`). Solo se busca
  cuando las reglas de una factura no encontraron candidato por referencia ni por
  monto.
- «Misma contraparte» es el mismo `rfc_receptor`. La búsqueda prueba subconjuntos
  de 2 a 5 facturas y se detiene en 20 candidatos por RFC (`candidatos_excedidos`);
  si dos o más subconjuntos suman el monto dentro de la tolerancia no propone nada
  (`combinaciones_multiples`). Son constantes con nombre, fáciles de cambiar.
- Confirmar y rechazar un grupo es todo o nada en una sentencia; la respuesta y la
  bitácora llevan `cfdiIds`. Casos y bandeja muestran el grupo una vez.
- Migración `1790713000000-CombinacionesMultiples`: dos motivos nuevos de
  `regla_sin_match`.

**Pendientes (4.5):** mostrar un grupo en la pantalla del caso (antes, el
mockup); la búsqueda no tiene poda (~21 mil subconjuntos por RFC y movimiento en el
peor caso).

**Facturas canceladas (v2, historia 4.6), terminada el 5 nov 2026.** Una factura
cancelada deja de proponerse; Cuadra no consulta al SAT y nunca reabre sola una
decisión confirmada (AD-4, AD-7, AD-19):

- La señal es el atributo `Estatus="Cancelado"` en el nodo `Comprobante`
  (`src/cfdi/lector-cfdi.ts`). Es una convención de Cuadra, no del SAT: un CFDI 4.0
  real no trae marca de cancelación. Un CFDI nuevo con la señal nace `cancelada`.
- `cancelarCfdi` (`src/cfdi/cancelar-cfdi.ts`) es una sentencia con CTE bajo el
  orden de bloqueo AD-19. Un CFDI abierto, con parcialidades o conciliado pasa a
  `cancelada`; sus propuestas vivas pasan a `obsoleta` (un grupo, entero); una
  decisión `confirmada` sigue `confirmada` con `requiere_revision = true`, sin
  reabrirse y sin tocar `movimientos.estado`. Bitácora `actualizar` sobre la
  entidad `cfdi`. Es idempotente: una ya cancelada no cambia nada ni escribe
  bitácora.
- Resubir un CFDI que ya existe con la señal lo cancela; el resultado de la carga
  sigue siendo `ya_existia` y suma `cancelada: true`. Sin la señal no cambia nada.
- El motor, las sugerencias y la resolución ya filtraban `estado = 'abierta'`; la
  4.6 lo fija con pruebas (pares y grupos).
- Bandeja y casos exponen `requiereRevision`; una `confirmada` marcada aparece en
  la bandeja (con el filtro `sugerencia`, que incluye el default, o con
  `conciliado`), sin cambiar el orden. Ningún endpoint limpia la marca: reabrir es
  de la 5.7.
- El frontend la muestra (mockups de Bandeja y Detalle acordados el 5 nov 2026): chip
  ámbar «⚠ Requiere revisión» en la bandeja y tarjeta ámbar de solo lectura en el
  detalle. `CfdiResumenDto` trae el `estado` de cada CFDI y la tarjeta nombra solo
  las facturas `cancelada`, para no señalar una equivocada en una confirmada de grupo
  (hallazgo de la revisión nativa).
- Sin migración: la acción de bitácora es la existente `actualizar`.

**Pendientes (4.6):** (a) consultar al SAT: un XML real no marca la cancelación;
detectar las reales exigiría consultar el servicio de estatus del SAT (RFC emisor,
RFC receptor, total y UUID; devuelve Vigente, Cancelado o No Encontrado, con
cancelación «en proceso» posible). Es un no objetivo del PRD (§6, FR-66); sería una
historia aparte con enmienda del PRD, FR-66 y el spine, y con decisión de qué estado
queda si el SAT no responde. (b) Resuelto: el historial del caso (`GET /conciliaciones/:id/historial`) suma la
cancelación de las facturas de la decisión (entidad `cfdi`, acción `actualizar`, estado
final `cancelada`) y el frontend la dibuja como en el mockup: «La factura A-1044 se marcó
cancelada», con punto ámbar. Una cancelación de una factura ajena a la decisión no entra. (c) Resumen
de la bandeja: la `confirmada` marcada cuenta como `conciliado` y no entra en «por
revisar»; cambiarlo exige mockup. (d) Si `cancelarCfdi` falla al resubir un archivo
(409 o error de SQL), la excepción aborta todo el lote: es el diseño de CU-08 (falla de
infraestructura, el lote se revierte y el job se reintenta desde cero; el 409 de
`cancelarCfdi` es transitorio y dice «reintenta»). Quedó fijado con pruebas en
`cargas.integracion.spec.ts` (falla pasajera: el reintento completa el lote sin duplicar
la bitácora; falla siempre: carga `fallida` y nada a medias). (e) Resuelto: `cfdi` entra a `ENTIDADES_BITACORA` (backend y espejo del frontend) y la
bitácora redacta la cancelación: «estado: conciliada → cancelada · 1 decisión por revisar»
o «estado: abierta → cancelada · 1 propuesta obsoleta»; sin estado utilizable muestra «—».
Mockup 6 (Bitácora) acordado el 5 nov 2026. (f) La
`confirmada` marcada no tiene orden prioritario en la bandeja.

**Sugerencias de la IA (v2, historia 4.7), terminada el 5 nov 2026.** El módulo
`sugerencias` ya existía desde CU-17 y ya trabajaba sobre `decisiones` con el candado
de empresa (AD-21, AD-19); la historia lo verificó contra sus criterios y cerró dos
huecos con pruebas:

- La sugerencia vive en `decisiones` (propuesta, `origen = 'llm'`, explicación en
  `motivo`); `sugerencias_ia` solo registra qué se consultó (`input_hash`). El
  criterio de `epics.md` se corrigió para decirlo.
- Prueba de backend: todo lo que escribe el módulo es `propuesta` sin persona, aun con
  confianza alta. Prueba de frontend: una sugerencia de IA se muestra pendiente, sin
  cierre, y ver el caso no envía ninguna escritura.
- El proveedor real (Anthropic) no se usa ni se paga: sin `ANTHROPIC_API_KEY` el
  módulo queda desactivado. La prueba real con el proveedor llega en la épica 7.

**Bandeja por confianza (v2, historia 5.1), terminada el 5 nov 2026.** Primera historia
de la épica 5. La bandeja ordena por la confianza de la regla y señala con su motivo las
decisiones que requieren revisión (FR-17, AD-4):

- Orden: regla 1, depósito con varias facturas, regla 2, regla 3, IA, sin match y las
  conciliadas normales al final; dentro de cada rango, monto de mayor a menor.
- `motivoRevision` en cada fila: `cfdi_cancelado` solo si la decisión está marcada y su
  factura está cancelada; sin migración. Otra causa de revisión exigiría una columna.
- **Resumen (pendiente 4.6 c, resuelto):** `GET /bandeja/resumen` suma `requiereRevision`,
  cuántas conciliadas están marcadas. Siguen contando en `conteos.conciliado` y no entran al
  «Monto por revisar»; la tarjeta «Conciliados» muestra «⚠ N requieren revisión» (mockups
  Bandeja y Bandeja claro, aprobados el 5 nov 2026). No hay botón de filtro nuevo: ya aparecen
  en la vista por defecto con su chip y su motivo.
- **Pendiente (5.1):** los candidatos de un `sin_match` no se muestran porque el motor no
  los guarda; mostrarlos pide persistirlos.

**Confirmar o rechazar un caso individual (v2, historia 5.2), terminada el 5 nov 2026.**
Ya estaba construida desde CU-15 y CU-23; la historia la verificó criterio por criterio:

- Ante un 409 (alguien más resolvió el caso) la pantalla muestra «Este caso ya cambió.»,
  bloquea los controles y ofrece «Recargar caso»; no recarga sola. El criterio de `epics.md`
  se corrigió para decirlo.
- Prueba de backend nueva: un auditor abre el detalle del caso (200) con el mismo cuerpo que
  un admin; sus intentos de confirmar y rechazar dan 403 (cubierto en
  `permisos.integracion.spec.ts`).

**Confirmar un lote con la regla 1 ya marcada (v2, historia 5.3), terminada el 5 nov 2026.**
Segunda historia de la épica 5 que ata FR-18, FR-19 y FR-31 (AD-4, AD-7, AD-19):

- `POST /conciliaciones/lotes` con `{ ids }` (1 a 500) devuelve `{ loteId | null, confirmadas,
  omitidas: [{ id, razon }] }`. Cada propuesta se confirma con la MISMA sentencia atómica de un
  caso suelto (`ResolucionService.confirmarUna`), ahora con `lote_id`, dentro de su propio
  SAVEPOINT; una que no se puede se omite con su razón y no frena a las demás. Razones:
  `no_existe`, `ya_resuelta`, `cfdi_no_abierto`, `movimiento_no_abierto`,
  `separacion_de_funciones`, `choca_con_otra_del_lote`, `cambio_concurrente`. Una entrada de
  bitácora `confirmar` por decisión, con `loteId`; la confirmación de un caso sigue sin él.
- Si dos propuestas marcadas chocan entre sí (mismo movimiento o misma factura) se omiten LAS
  DOS: no se elige una al azar, porque un falso positivo es peor que no conciliar.
- La regla de separación de funciones (D-08) vive en un solo lugar,
  `src/common/separacion-funciones.ts`. En un lote se omite en silencio (sin 403 ni
  `acceso_denegado`); `GET /bandeja` suma `motivoBloqueo` por fila para que la pantalla la
  muestre desmarcada y deshabilitada. Desde la 5.4 (AD-13) la regla respeta
  `companies.separacion_funciones` (default `true`) con `separacionActiva`: solo un `false`
  explícito la desactiva; fila ausente, valor raro o lectura fallida (SAVEPOINT) la dejan activa.
  La confirmación, el lote (una lectura) y la bandeja usan la misma decisión.
  Desde la 5.5 (AD-5, AD-7, AD-13) solo el dueño la cambia: `PUT
  /plataforma/empresas/:id/separacion-funciones` con `{activa, motivo}` (motivo obligatorio también
  al reactivar; 400 sin él, 404 si no existe, 409 si ya estaba en ese estado). Apagar y reactivar
  son la MISMA acción `desactivar_separacion`; el sentido va en `antes/despues` del detalle. Queda
  en `bitacora_plataforma` y en la `bitacora` de la empresa (`user_id` NULL, el dueño en `datos`) en
  una sola transacción. Una sesión de empresa, incluso admin, recibe 403 del guard y queda un
  `acceso_denegado` en `bitacora_plataforma`. `cuadra_app` solo tiene `UPDATE (separacion_funciones)`
  sobre `companies`. `GET /auth/contexto` trae `empresa.separacionFunciones`; con `false` explícito
  la bandeja y la bitácora muestran el aviso «Esta empresa opera sin separación de funciones.»
  (mockups 2, 6 y 7), que se relee al abrir cada pantalla.
- Desde la 5.6 (AD-4, AD-7) un movimiento `abierto` se descarta con `POST
  /movimientos/:id/descartar {motivo}` (motivo obligatorio, 400 sin él; 404 si no existe; 409 si ya
  tiene una decisión vigente). Crea una decisión `tipo = descarte`, `estado = descartada`, sin
  líneas, y pone el movimiento en `descartado`; sale de la bandeja y sus propuestas no se muestran.
  `POST /movimientos/:id/deshacer-descarte` la pasa a `reabierta` y el movimiento vuelve a
  `abierto`; lo hace quien descartó (`decisiones.descartada_por_id`) o un admin, y otra persona con
  el rol recibe 403 más `acceso_denegado`. Ambas escriben `descartar` y `deshacer_descarte` en la
  bitácora en la misma sentencia, con el motivo. `GET /casos/:id` trae `descarte { motivo, por,
  fecha, puedeDeshacer }`, que calcula el servidor (mockups 3, 8 y 6).
- Desde la 5.7 (AD-4, AD-7, AD-19) una confirmación se reabre con `POST
  /conciliaciones/:id/reabrir {motivo}` (motivo obligatorio, 400 sin él; 404 si no existe en la
  empresa; 403 más `acceso_denegado` si no es admin ni quien la confirmó; 409 si no está
  `confirmada` o si otra reapertura ganó). La decisión pasa a `reabierta`, las facturas
  `conciliada` vuelven a `abierta` (una `cancelada` se queda así), el movimiento vuelve a `abierto`
  y `requiere_revision` se limpia, todo en una sentencia con la fila `reabrir` de la bitácora
  (motivo en `datos.motivo`). Las propuestas hermanas que la confirmación dejó `obsoleta` no se
  restauran: después del COMMIT corre `conciliar()` y puede proponer de nuevo, y la
  reconfirmación es una decisión nueva con las mismas reglas. `GET /casos/:id` trae
  `puedeReabrir` (calculado en el servidor) y el historial de la propuesta nueva incluye los
  eventos de las confirmaciones reabiertas del mismo movimiento (mockups 3, 8 y 6).
- Desde la 5.8 (AD-4, AD-19) un lote se reabre completo con `POST
  /conciliaciones/lotes/:loteId/reabrir {motivo}` (el `loteId` es el que devuelve `POST
  /conciliaciones/lotes`; motivo obligatorio, 400 sin él). En una sola transacción, con el candado
  de empresa y los ids en orden ascendente (decisiones, CFDI, movimientos), todas las decisiones del
  lote que sigan `confirmada` pasan a `reabierta` con el mismo efecto que reabrir un caso (5.7). La
  respuesta es `{ loteId, reabiertas, omitidas: [{id, razon}] }`; se omiten las que ya no están
  confirmadas (`ya_reabierta`, `reconfirmada`, `no_confirmada`), y si no queda ninguna por reabrir
  sigue siendo 200. Queda una fila `reabrir` por caso, con el motivo y el `loteId` en `datos`. Un
  admin reabre cualquier lote; otra persona solo uno que confirmó entero (si no, 403 más
  `acceso_denegado`). 404 si el lote no existe en la empresa; 409 y nada cambia si algo no cuadra.
  `conciliar()` corre una sola vez al terminar. La pantalla es el botón «Reabrir lote» del
  resultado de «Confirmar en lote» (mockups 2 y 7); no hay una pantalla que liste lotes. Índice
  parcial `ix_decisiones_company_lote` sobre `(company_id, lote_id)`.
- Desde la 5.9 (AD-4, AD-7, AD-11, FR-68) se deja un comentario con `POST
  /conciliaciones/:id/comentarios {texto}` (permiso `conciliaciones.comentar`: admin, contador y
  revisor; el auditor recibe 403 más `acceso_denegado`). El texto se recorta, no puede quedar vacío
  (400 «El comentario no puede estar vacío») ni pasar de 1000 caracteres ni traer U+0000; 404 si la
  decisión no existe en la empresa o es un descarte. Se guarda en `decision_comentarios` (clase 1, solo
  agregar: `cuadra_app` tiene `SELECT` e `INSERT`, FK `RESTRICT`) junto con la fila `comentar` de la
  bitácora, en una sola sentencia; no cambia la decisión, las facturas ni el movimiento, y no se edita
  ni se borra. Quien está de acuerdo reabre con la 5.7. `GET /casos/:id` trae `comentarios` (del más
  antiguo al más reciente, de todas las decisiones del movimiento) y `puedeComentar`. La pantalla es la
  tarjeta «Comentarios» del detalle (mockups 3 y 8) y el evento «Comentario» del historial; la bitácora
  muestra la acción «Comentario» (mockup 6). El texto se pinta siempre como texto.
- Desde la 5.10 (AD-4, AD-7, FR-14) un rechazo se deshace con `POST /conciliaciones/:id/deshacer-rechazo
  {motivo}` (permiso `conciliaciones.deshacer_rechazo`: admin, contador y revisor; el auditor recibe 403 más
  `acceso_denegado`). Mismo orden que reabrir: candado de empresa, 404 si la decisión no existe en la empresa,
  403 si no es admin ni quien rechazó, 409 si ya no está `rechazada`; sin motivo, 400. La decisión pasa de
  `rechazada` a `reabierta` (sin borrar la fila) y, ya hecho el COMMIT, `conciliar()` corre una vez para que el
  motor pueda volver a proponer el par. Queda la acción `deshacer_rechazo` en la bitácora y el evento de sombra
  del mismo nombre, que descuenta el rechazo de la tasa de desacuerdo. Las columnas nuevas `rechazada_por_id` y
  `rechazada_at` de `decisiones` las llena el rechazo; la migración `1790726000000` rellena las de los rechazos
  anteriores desde la bitácora. `GET /casos/:id` trae `rechazadas` (más reciente primero, con `conciliacionId`,
  `motivo`, `por`, `fecha`, `cfdis` y `puedeDeshacer`, que decide el servidor). La pantalla es la tarjeta
  «Propuestas rechazadas» del detalle (mockups 3 y 8) con su formulario de motivo obligatorio; el 409 dice «Este
  rechazo ya se deshizo.»; la bitácora y el historial muestran «Rechazo deshecho».
- Cualquier texto con U+0000 (cuerpo, consulta o ruta) da 400 «La petición contiene caracteres no
  válidos» (`SinNulosPipe`, global, después de la validación del DTO). Antes Postgres lo rechazaba y la
  API respondía 500.
- Mismo permiso que confirmar un caso (`conciliaciones.resolver`): el auditor recibe 403. Un id
  en mayúsculas es el mismo id (se normaliza antes de validar).
- Frontend (mockups 2 y 7): botón «Confirmar en lote» en la barra de filtros, barra con
  contador, casilla por fila (solo la regla 1 marcada; grupo, reglas 2 y 3 e IA desmarcados) y
  resultado con las omitidas y su razón en palabras. Trabaja sobre la página que se ve (50 filas);
  cambiar de página o de filtro cancela el lote. Si todas se omiten el recuadro es ámbar y no
  dice «Lote confirmado». Un error sin respuesta legible no afirma que nada se aplicó.
- Revisado por un verificador independiente (alto riesgo: concurrencia): un blocker, corregido.

**Pendientes (5.3):** no hay forma de consultar un lote por su id (queda en la decisión y su
bitácora); reabrir un lote es la 5.7. El lote no abarca varias páginas: un mes grande se hace en
varias tandas.

**Modo sombra: lo que Cuadra habría cerrado sola (v2, historia 6.1), terminada el 10 nov 2026.**
Primera historia de la épica 6 (FR-34, FR-38; AD-2, AD-3, AD-10). Cuadra anota, sin cerrar nada, qué
propuestas habría cerrado sola:

- Tabla `evidencia_sombra` (clase 1, solo agregar: `company_id`, RLS con FORCE y política;
  `cuadra_app` solo tiene `SELECT` e `INSERT`; FK `RESTRICT`; migración `1790719000000`). Columnas:
  `banco` (nulo si el movimiento no lo trae), `decision_id`, `evento`, `persona_id` (nulo en
  `habria_cerrado`; la 6.2 lo llena) y la fecha (`created_at`). El CHECK de `evento` coincide con
  `EVENTOS_SOMBRA` (`tipos.ts` y su espejo), que hoy solo tiene `habria_cerrado`; `confirmo`, `rechazo`,
  `desmarco` y `reabrio` llegan con la 6.2. Un índice único parcial evita registrar dos veces
  `habria_cerrado` para la misma decisión.
- El motor la escribe en la MISMA sentencia que la propuesta (`ConciliacionService.insertar`, CTE
  `sombra`): solo cuando la regla es `referencia_monto_exacto` y la diferencia es exactamente cero. Una
  propuesta de la regla 1 con diferencia dentro de la tolerancia, las reglas 2 y 3, un depósito con
  varias facturas (`suma_grupo`), las sugerencias del LLM y los descartes no registran. Sale de las
  filas que el `INSERT` de decisiones realmente creó, así que re-correr el motor no duplica evidencia.
  Si la evidencia falla, tampoco queda la propuesta. No cambia el estado de nada.
- Sin interruptor por empresa: el registro empieza con la migración (fase 2a). No hay pantalla ni
  endpoint de lectura todavía.
- Decisiones mías, a confirmar: «sin tolerancia» es diferencia cero, y una re-propuesta tras reabrir
  (decisión nueva) vuelve a registrar `habria_cerrado`.
- Revisado por un verificador independiente (alto riesgo: tabla de dominio nueva y la sentencia central
  del motor): sin blockers.

**Pendientes (6.1):** si la 6.2 calcula la tasa por movimiento, hay que contar por movimiento y no por
fila de `habria_cerrado`. Ninguna prueba cubre aún un movimiento con `banco` de varias empresas ni
borrar decisiones (las FK `RESTRICT` lo impiden a propósito).

**Modo sombra: qué hizo la persona después (v2, historia 6.2), terminada el 11 nov 2026.**
Segunda historia de la épica 6 (FR-35; AD-10, AD-4, AD-12). Cuadra anota, sin cerrar nada, qué hizo la
persona con cada propuesta de la regla 1 que ya tenía `habria_cerrado`, y calcula la tasa de desacuerdo:

- `evidencia_sombra` suma `confirmo`, `rechazo`, `desmarco` y `reabrio` (migración `1790720000000`,
  solo reescribe el CHECK; RLS y GRANTs no cambian). `EVENTOS_SOMBRA` y su espejo tienen los cinco.
  Solo agregar: nunca se actualiza ni se borra una fila. Sin índice único nuevo (`desmarco` puede
  repetirse).
- Confirmar, rechazar, reabrir y reabrir un lote escriben su evento en la MISMA sentencia que el cambio
  de estado (CTE `sombra`, con JOIN a `habria_cerrado`: otra regla, o una propuesta sin evidencia, no
  anota nada). Dentro de un lote el SAVEPOINT también deshace la evidencia de la omitida. La hermana
  `obsoleta` no es un rechazo humano y no se anota.
- `POST /conciliaciones/lotes` acepta `desmarcadas` (opcional, mismas reglas que `ids`, sin mínimo): las
  propuestas que venían marcadas y la persona quitó. Una id en `ids` y en `desmarcadas` da 400; las
  desmarcadas sin evidencia, ya resueltas o de otra empresa se ignoran. El frontend las envía (sin cambio
  visual). `ids` puede ir vacío si viene `desmarcadas` con alguna (el lote no confirma nada y solo anota
  la evidencia); vacíos los dos da 400. El botón «Confirmar» sigue deshabilitado con cero marcadas;
  ese caso lo dispara «Cancelar», que manda las desmarcadas (sin cambio visual) antes de salir del lote.
- `SombraService.tasaDesacuerdo(companyId)`: consulta sobre los eventos, nada guardado. Por decisión,
  desacuerdo = `rechazo` o `reabrio`, o `desmarco` ya resuelta de otra forma (la decisión salió de
  `propuesta` o su movimiento ya no está abierto) y sin `confirmo`. Una desmarcada que sigue pendiente
  no entra en la tasa hasta que se resuelva (decisión del usuario, 11 nov). `tasa = desacuerdos /
  tratadas`; sin endpoint ni pantalla todavía.
- Al reabrir, el motor re-propone con una decisión nueva, que es otra propuesta más (decisión mía, a
  confirmar).
- Revisado por un verificador independiente (alto riesgo: CHECK de una tabla con RLS y las sentencias
  que cierran y reabren casos): sin blockers.

**Pendientes (6.2):** la tasa aún no se ve en ninguna pantalla ni endpoint (historia 9.1); los probes de
concurrencia del verificador no se ejecutaron en vivo. El frontend de esta historia se escribió antes que
sus pruebas (sin RED observado). El `down()` con datos ya se prueba (`down-con-datos.migracion.spec.ts`):
con eventos de la persona falla a propósito y no deja nada a medias.

**Medir PPD, parcialidades y comisiones (v2, historia 6.3), terminada el 11 nov 2026.**
- `movimientos.clase` (`comision`, `parcialidad` o nula; `CLASES_MOVIMIENTO` en `tipos.ts` y su espejo, con
  su CHECK `ck_movimientos_clase`). La asigna `clasificarMovimiento(descripcion, monto)` (función pura en
  `src/bancos/clasificar-movimiento.ts`) al importar, tanto del CSV (`guardar-movimientos.ts`) como al
  aceptar la vista previa de un PDF (`vista-previa.service.ts`). Solo mide: no toca el estado, la huella
  ni la conciliación. Lo importado antes de la 6.3 queda en nulo (sin relleno).
- Criterios iniciales (SUPUESTO: se afinan con PDFs reales), iguales para todo banco: `comision` = cargo
  cuya descripción contiene «COMISION»; `parcialidad` = abono cuya descripción contiene «PARCIALIDAD»,
  «PAGO PARCIAL» o «ABONO PARCIAL» (mayúsculas, sin acentos). El signo manda: un abono «comisión» es una
  devolución y un cargo «parcialidad» es dinero que sale; ninguno se clasifica.
- `fracciones_por_empresa()`: función SQL `SECURITY DEFINER` que solo devuelve conteos por empresa
  (como `cargas_aceptadas_por_banco()`). `GET /plataforma/fracciones` (solo sesión de plataforma; 401 sin
  sesión, 403 a cualquier sesión de empresa) devuelve por empresa facturas (total y PPD) y movimientos
  (total, parcialidades, comisiones) con las tres fracciones a cuatro decimales (`null` sin denominador).
  Se calcula por consulta cada vez; no se guarda nada. «Total de facturas» y «total de movimientos» son
  todas las filas de la empresa.
- La pantalla de estas fracciones es la historia 9.2 (necesita mockup, UX-DR9).

**Pendientes (6.3):** los criterios de clase son un supuesto hasta ver PDFs reales; los movimientos viejos
quedan sin clase, así que las fracciones de clase subestiman hasta que entre volumen nuevo. Su `down()`
con datos ya se prueba: quita la columna y la función sin perder movimientos ni facturas.

**Archivos de ejemplo de BBVA (v2, historia 7.1), terminada el 11 nov 2026.**
- `ejemplos/bbva/`: septiembre de 2026 de Ferretería, todo sintético. Un PDF de BBVA que cuadra (8
  movimientos, saldo de 10,000.00 a 18,650.00), el mismo con el saldo final alterado en 100.00 (se rechaza
  completo), el CSV equivalente (perfil `cuadra`) y nueve CFDI. `ejemplos/MANIFIESTO.json` marca cada
  archivo como `sintetico` o `publico`; `ejemplos/LEEME.md` cuenta el caso de cada movimiento y
  `ejemplos/COMO-ANONIMIZAR.md` explica cómo preparar un estado real (que nunca se sube).
- Los genera `npm run ejemplos:generar` (`scripts/ejemplos/`, mismas piezas que la demo CU-18); la tabla
  `scripts/ejemplos/juego.ts` es la única fuente y declara lo que el motor debe producir. La demo CU-18
  (`demo/`) no cambió; `CfdiDemo` ganó un `cancelado` opcional.
- Casos que produce al cargarse completo: regla 1, regla 2, regla 3, un depósito que cubre varias facturas
  (`suma_grupo`), un depósito ambiguo (dos facturas iguales), uno que apunta a una factura cancelada, una
  comisión (clase `comision`) y un pago a proveedor; más una factura en dólares y el PDF que no cuadra.
- Guardas: `src/ejemplos/ejemplos-bbva.spec.ts` (lector y cuadre sobre los PDF, CSV igual al PDF, lista
  cerrada de RFC, sin cadenas largas de dígitos, lo commiteado es lo generado y todo archivo en el
  manifiesto como sintético o público) y `.gitignore` (`/ejemplos/real/`, `*.real.*`).
  `ejemplos-bbva.integracion.spec.ts` carga el juego por HTTP con Postgres real.
- Los PDF de Banorte y Santander llegan en la épica 8.

**Pendientes (7.1):** el layout del PDF sigue siendo el sintético acordado en la 3.2 (falta validarlo con un
PDF real); el manifiesto lo genera el mismo generador, así que la guarda atrapa archivos agregados a mano,
no un archivo real que alguien meta también al generador.

**Recorrido de punta a punta UJ-2 (v2, historia 7.2), terminada el 11 nov 2026.**
- `src/e2e/uj2-alta-empresa.integracion.spec.ts`: «Carlos deja lista su empresa» por HTTP, con la API,
  Postgres y Redis reales (la app corre como `cuadra_app`, sujeta a RLS) y el correo simulado. Un solo
  recorrido encadenado: el dueño inicia sesión, crea la empresa (RFC) e invita a Carlos, que acepta leyendo
  el enlace del correo simulado; Carlos invita a una contadora, un revisor y una auditora y el «menú» de
  cada quien (`capacidades` de `GET /auth/contexto`) es exactamente `permisosDeRoles([rol])` y ninguna ve
  la administración de usuarios (403); reenviar una invitación deja el enlace anterior en `reemplazada`
  (410 al aceptar) y el nuevo funciona; el único administrador no pierde su rol (409); y a un administrador
  de dos empresas al que otro administrador le quita el rol de una se le cierra esa sesión (401 en la
  siguiente petición) y conserva la otra.
- No hay un endpoint de menú: el menú es `capacidades` y el frontend lo traduce a su navegación.
- El CI no cambió: el job `pruebas` ya corre `npm test` con Postgres y Redis como servicios y la prueba es
  una `*.spec.ts` más, con su prefijo de Redis y su limpieza.
- Falta para la 7.3: el recorrido de la conciliación del mes (UJ-1).

**Recorrido de punta a punta UJ-1 (v2, historia 7.3), terminada el 12 nov 2026.**
- `src/e2e/uj1-conciliar-el-mes.integracion.spec.ts`: «Marisol concilia el mes» por HTTP, con Postgres (RLS) y
  Redis reales y el juego de `ejemplos/bbva`; la empresa se crea como en la 7.2 (dueño, invitaciones). El PDF que no cuadra se rechaza completo (`saldos_no_cuadran`, nada
  queda); el que cuadra entra al aceptar la vista previa. Con los nueve CFDI, la bandeja ordena por confianza
  (1.0, 0.6, 0.5, 0.4), el depósito de dos facturas es una sola propuesta (que Ana desmarca del lote), los dos sin
  pareja traen su razón y la factura en dólares queda con `monedaNoSoportada`. Luis ve la separación de funciones
  y su lote no confirma nada; el lote de Ana deja un solo `lote_id`. Descartar con motivo saca el movimiento de la
  bandeja y deshacer lo devuelve. Reabrir el lote devuelve el caso a la bandeja y la bitácora conserva quién
  (y cuándo). La sesión de una empresa no ve la otra. `afterAll` limpia y comprueba que no quedan datos.
- El CI no cambió: la prueba es una `*.spec.ts` más del job `pruebas`.

**Recorrido de punta a punta UJ-3 (v2, historia 7.4), terminada el 12 nov 2026.**
- `src/e2e/uj3-controlar-el-mes.integracion.spec.ts`: «Pedro controla que el mes sea confiable» por HTTP, con
  Postgres (RLS) y Redis reales. Empresa creada como en la 7.2 y mes conciliado con el juego de `ejemplos/bbva`
  (la administradora confirma la regla 1). El revisor: menú solo con bandeja y bitácora (`capacidades`); bandeja
  con lo pendiente, sus candidatos y su explicación; reabrir una confirmación ajena (sola o por lote) da 403 y
  deja un acceso denegado cada vez; su comentario sale en el detalle y en la bitácora sin cambiar el estado. La
  auditora ve bandeja y bitácora y cada acción le da 403.
- «Editarla» no tiene endpoint: lo único que cambia una confirmación es reabrirla.
- El CI no cambió; el spec entra en la lista blanca de `arquitectura.spec.ts` (siembra y limpia al dueño).
- Ampliada con la verificación de la muestra mensual (historia 9.4, 22 nov 2026).

**Lista de verificación manual del demo (v2, historia 7.5), terminada el 12 nov 2026.**
- `docs/verificacion-demo.md`: preparación del entorno (1.7), personas del seed y tres recorridos con la pantalla
  real: A. alta y equipo (el dueño crea una empresa e invita a su administrador; Ana invita a un revisor y a una
  auditora), B. conciliar el mes en Ferretería con `ejemplos/bbva/` (PDF que no cuadra, CFDI, vista previa,
  bandeja, lote, reabrir, descartar, aislamiento) y C. revisión (revisor y auditora). Cada paso dice qué hacer,
  qué se debe ver y qué revisar si falla. Incluye la revisión de una pantalla de cada flujo en los dos temas con
  la comprobación de montos, y un registro de corridas.
- Es documentación: sin código ni pruebas nuevas. Todavía no se ha corrido en el navegador.
- Pendiente (épica 9): sumar el paso de la verificación de la muestra mensual al recorrido C.
- Falta de la épica 7: la 7.6 (Playwright), opcional.

**Leer un PDF de Banorte (v2, historia 8.1), terminada el 12 nov 2026.**
- `src/bancos/pdf/lector-banorte.ts`: lector puro de la cuenta empresarial (`texto → saldos, movimientos y líneas
  no leídas`), registrado en `lectores-pdf.ts`. Pasa por el mismo cuadre, la misma vista previa y los mismos
  rechazos que BBVA (moneda, escaneado, 10 MB); un PDF que no es el diseño empresarial de Banorte se rechaza con
  un mensaje claro. `lector-comun.ts` guarda el tipo del resultado y los helpers que comparten los lectores.
- Sin migración: el contador de cargas revisadas se calcula por consulta y por banco, así que el de Banorte es
  independiente del de BBVA, y `movimientos.clase` la asigna `clasificarMovimiento`, común a todos los bancos.
- Frontend: el selector de Banco de la tarjeta de PDF ahora trae BBVA y Banorte y manda el elegido. El mockup
  «4 · Cargas (admin y contador)» cambió: «PDF» en el botón, la alerta de formato sin nombre de banco y la opción
  Banorte.
- **El layout de Banorte es sintético [SUPUESTO]**: no hay un estado de cuenta empresarial real en el repositorio
  (Banorte no publica uno de muestra). Falta validarlo y afinar la clasificación de comisiones y parcialidades con
  un PDF real anonimizado.

**Leer un PDF de Santander, incluso con contraseña (v2, historia 8.2), terminada el 12 nov 2026.**
- `src/bancos/pdf/lector-santander.ts`: lector puro de la cuenta empresarial, registrado en `lectores-pdf.ts`; mismo
  cuadre, vista previa y rechazos que los otros bancos. Sin migración: Santander tiene su propio conteo de cargas.
- Contraseña: `POST /cargas/estado-cuenta/pdf` acepta un campo opcional `contrasena` (hasta 128 caracteres, sin
  recortar). `extraerTextoPdf(buffer, contrasena?)` la pasa a `unpdf` y solo vive en memoria: no se guarda, no sale
  en la respuesta, la bitácora ni los registros. Un PDF protegido sin contraseña responde 400 `pdf_requiere_contrasena`
  (antes caía en `pdf_ilegible`) y con una incorrecta 400 `pdf_contrasena_incorrecta`; ninguno crea carga. Pedir la
  contraseña no deja bitácora (es el primer paso normal); la incorrecta sí, con su motivo y sin la contraseña. Un PDF
  sin protección ignora la contraseña que sobre.
- Frontend: el select de Banco suma Santander; el campo «Contraseña del PDF» solo aparece cuando el servidor la pide,
  se olvida al cambiar de archivo o de banco y tras leer. Mockup «4 · Cargas (admin y contador)» actualizado
  (Santander, el campo y dos estados nuevos: «pdf_pide_contrasena» y «pdf_contrasena_incorrecta»).
- **Supuestos [SUPUESTO]**: el layout de Santander es sintético (no hay un PDF real) y que Santander proteja sus PDF
  con contraseña sale de una guía, no de un archivo real. Los fixtures `santander-sintetico.pdf` y
  `santander-protegido-sintetico.pdf` (contraseña de prueba `clave-prueba`) no traen datos reales.

**Los tres bancos cumplen el mismo contrato (v2, historia 8.3), terminada el 12 nov 2026.**
- Contrato: `src/bancos/pdf/contrato-lectores.spec.ts` recorre `BANCOS_PDF` y exige la misma forma de datos, la
  misma normalización de un mismo mes, el mismo rechazo de moneda y que ningún lector importe el cuadre (solo
  `cargas.service.ts` llama a `cuadrarSaldos`). Un banco nuevo debe entrar a `src/testing/estados-de-cuenta-de-prueba.ts`
  o la prueba falla. `estado-cuenta-pdf-contrato.integracion.spec.ts` comprueba por HTTP que un PDF que no cuadra se
  rechaza completo y con el mismo cuerpo en los tres bancos.
- **Sin cuadre automático [SUPUESTO]:** si un lector devuelve los dos saldos en `null`, la carga omite el cuadre,
  queda `pendiente_vista_previa` aunque la vista previa del banco esté levantada y la respuesta trae
  `cuadreAutomatico: false`; con un solo saldo se rechaza. Los tres lectores actuales siguen exigiendo los saldos
  (sin saldo inicial no se deduce el signo del primer movimiento), así que el camino se probó con un lector de prueba.
  Una carga sin saldos aceptada por una persona no cuenta para `cargas_aceptadas_por_banco()` (usa
  `saldo_inicial IS NOT NULL`).
- Lista de bancos (UX-DR4): `GET /bancos/pdf` (permiso `cargas.cargar`) sale del registro de lectores, que ahora
  guarda el nombre; la tarjeta de cargas lo pide con `useBancosPdf` (select apagado con «Cargando…» y, si falla,
  «No se pudieron cargar los bancos.» con Reintentar). `NOMBRES_DE_BANCO` queda solo para rotular la vista previa y
  la plataforma. Mockup «4 · Cargas (admin y contador)» actualizado con tres estados nuevos: `pdf_sin_cuadre`,
  `pdf_bancos_cargando` y `pdf_bancos_error`.
- Puerta de salida de la fase 2b: `src/e2e/tres-bancos-un-mes.integracion.spec.ts` da de alta una empresa por banco,
  sube el PDF del mes de 7.1, acepta la vista previa, sube los CFDI y verifica las mismas propuestas en el mismo
  orden. Los PDF de Banorte y Santander siguen siendo sintéticos [SUPUESTO].

**Ver la tasa de desacuerdo de mi empresa (v2, historia 9.1), terminada el 12 nov 2026.**
- Backend: permiso nuevo `medicion.ver` (solo `admin`, en la matriz y en su espejo del frontend, mismo orden) y
  `GET /medicion/desacuerdo` en `SombraModule`, que expone `SombraService.tasaDesacuerdo` (la definición de la 6.2) para
  la empresa de la sesión: `{propuestas, tratadas, desacuerdos, tasa}` con la tasa como texto de cuatro decimales y
  `null` mientras no haya propuestas tratadas. Se calcula en cada consulta; no se guarda nada. Contador, revisor y
  auditor reciben 403; la administración de otra empresa solo ve la suya.
- Frontend: sección «Medición» en el menú (entre Tolerancia y Usuarios, solo con `medicion.ver`) y ruta `/medicion`. La
  tasa se muestra como porcentaje con dos decimales desplazando la coma sobre el texto (`0.0400` -> `4.00 %`), con las
  tres cifras (propuestas hechas, tratadas por el equipo, con desacuerdo) y una tarjeta «Cómo se cuenta». Sin propuestas
  dice «Todavía no hay datos»; con propuestas pero ninguna tratada, «Todavía no hay propuestas tratadas»: nunca un
  0 % que afirme un acuerdo no medido. Un 0.00 % solo sale si hay propuestas tratadas y ninguna en desacuerdo. La ruta
  directa sin el permiso muestra «No tienes permiso para esta acción.» y no pide la medición.
- Mockup nuevo: «19 · Medición (admin)» (solo tema oscuro, como Tolerancia), acordado con el usuario antes de escribir
  la pantalla. Los otros tableros no muestran la entrada «Medición» en su menú.
- Pendiente: la 9.2 (el dueño ve la tasa por banco y empresa, y las fracciones de PPD).

**El dueño ve la tasa por banco y empresa, y las fracciones de PPD (v2, historia 9.2), terminada el 17 nov 2026
(integrada a `master`, PR #147 y #148).**
- Backend: la función SQL `desacuerdo_por_empresa_y_banco()` (migración `1790722000000`, `SECURITY DEFINER`, mismo
  patrón que `fracciones_por_empresa()`) cruza empresas y devuelve **solo conteos** por empresa y banco: propuestas,
  tratadas y desacuerdos; nunca ids de decisión, montos ni RFC. `GET /plataforma/desacuerdo` (sesión `plataforma`; una
  sesión de empresa recibe 403) suma la razón social y la tasa como texto de cuatro decimales (`null` sin tratadas).
  Una empresa sin propuestas no aparece. Las fracciones de PPD, parcialidades y comisiones ya salían de
  `GET /plataforma/fracciones` (6.3). Una prueba exige que la suma por empresa sea igual a
  `SombraService.tasaDesacuerdo` (6.2): la definición de desacuerdo vive en dos consultas SQL y esa prueba evita que se
  desincronicen. El `down` de la migración quita solo la función.
- Frontend: la cabecera del dueño ahora tiene pestañas, «Empresas y bancos» (`/plataforma`) y «Medición»
  (`/plataforma/medicion`), sobre un marco compartido (`MarcoPlataforma`). La pantalla muestra la tabla de desacuerdo
  (con «Tratadas (muestra)» para que un porcentaje alto con pocos casos no engañe; «—» y no 0 % si no hay tratadas) y los
  casos difíciles por empresa, cada porcentaje con su conteo («10 de 40 facturas»). Estados: cargando, error con
  «Reintentar» y sin datos. Un 401 o 403 termina la sesión de plataforma.
- Mockups: «20 · Plataforma: medición» y «21 · Plataforma: medición (tema claro)», acordados antes del código. Los
  tableros 10 y 11 ahora llevan las pestañas.
- Decisión: AD-5 solo cubre acciones de plataforma que escriben. Esta lectura agregada entre empresas, sin bitácora de
  empresa y sin filas de dominio, **extiende** AD-5; el spine no se enmendó (queda pendiente decidir si se anota allí).
- Pendiente: el número de la historia en Jira (KAN) no se pudo verificar desde la sesión; hay que pasarla a
  Finalizado al integrar.

**Generar la muestra de verificación del mes (v2, historia 9.3), terminada el 17 nov 2026 (integrada: PR #151 y #152, este
último el 22 nov 2026).**
- Tabla `muestras_verificacion` (migración `1790723000000`, clase 1, solo agregar: `cuadra_app` solo hace `SELECT` e
  `INSERT`; `company_id`, RLS con FORCE, política y GRANTs en la misma migración): `company_id`, `mes` (primer día,
  UTC) y `decision_id`. Índice único `(company_id, mes, decision_id)`.
- `MuestrasService.generar(empresa, 'AAAA-MM')`, bajo el candado de empresa (AD-19): elige al azar el 5 % (hacia
  arriba, mínimo 20, o todas si hay menos) de las decisiones `confirmada`, de la regla 1 (`referencia_monto_exacto`),
  con `lote_id` y `confirmada_at` dentro del mes. Una reabierta ya no cuenta. La muestra se guarda y no se
  re-sortea: otra corrida del mismo mes devuelve las mismas filas (`existente`) aunque lleguen más confirmaciones.
  Sin confirmaciones en lote no crea nada y lo registra (`sin_casos`, `Logger`).
- Trabajo en segundo plano: cola `muestras` (`ColaMuestras.encolar(empresa, mes)`, `jobId` por empresa y mes) y
  `ProcesadorMuestras`, ambos en `SombraModule`.
- Decisión (acordada con el usuario): la tabla es de solo agregar. La 9.4 agregará cada marca (verificador, resultado,
  fecha) como fila nueva en la misma tabla, sin `UPDATE`; el estado de un caso es su última marca. La 9.4 tendrá que
  ajustar el índice único a parcial.
- Disparo mensual (22 nov 2026): `ProgramadorMuestras` registra un programador repetible de BullMQ en la cola
  `muestras` (`upsertJobScheduler`, `0 5 1 * *`, UTC: día 1, 05:00). Al correr, `ProcesadorMuestras` lo reconoce
  por su nombre (`programar-muestras`) y encola, para el mes anterior, a cada empresa con `activa = true`. Un fallo
  con una empresa no frena a las demás y hace fallar el trabajo al final. Cada encolado ya era idempotente por
  empresa y mes. Se registra solo en el proceso que consume las colas (el worker en producción).
- Jira: KAN-168, Finalizado al integrar (PR #151 y #152).

**Verificar la muestra, caso por caso (v2, historia 9.4), terminada el 22 nov 2026 (integrada, PR #154 y #155; KAN-169 Finalizado).**
- Migración `1790724000000`: `muestras_verificacion` sigue de solo agregar (`cuadra_app`: `SELECT` e `INSERT`). Cada marca
  es una fila nueva con `verificador_id` y `resultado` (`conforme` | `desacuerdo`); la fecha es `created_at`. El CHECK
  `ck_muestras_verificacion_marca` exige que van juntos o ninguno (la fila del sorteo no tiene marca) y el índice único
  pasó a parcial (`WHERE resultado IS NULL`): el sorteo es único por empresa, mes y decisión; las marcas se acumulan y el
  estado de un caso es su última. La acción `verificar_muestra` entró a `tipos.ts`, a su espejo y al CHECK de la bitácora.
- Permiso nuevo `muestra.ver` (admin, revisor, auditor) para abrir la sección; `muestra.verificar` (admin, revisor) ya existía.
- API (`src/sombra/muestra.controller.ts`, `verificacion-muestra.service.ts`): `GET /muestra?mes=AAAA-MM` (sin mes, el
  más reciente) y `POST /muestra/casos/:decisionId/verificar`. La empresa sale de la sesión. Quién marca lo decide el
  servidor con una sola función (`puedeMarcar`) que alimenta el botón y el POST: revisores activos y, solo si no hay
  ninguno, administradores; quien confirmó el lote queda fuera si hay otra persona elegible. El POST toma el candado de
  empresa (como reabrir), escribe la marca y su fila de bitácora en la misma sentencia y deja `acceso_denegado` ante un 403
  de regla de negocio, antes del 409.
- «En desacuerdo» no reabre nada; la pantalla enlaza al detalle del caso, donde ya vive la reapertura (5.7).
- Decisión mía (no pedida por la historia): un caso reabierto se muestra pero no se marca (409) y no cuenta como
  pendiente (`avance.reabiertas`). El mockup todavía no tiene ese estado.
- Frontend (`frontend/src/features/muestra/`, ruta `/muestra`, ítem «Muestra» del menú): mockups 22 y 23. Quien consulta
  se identifica como «propio» por `confirmadaPorMi`, que da el servidor, no por el nombre.
- La E2E de Pedro (7.4) cubre la verificación: sorteo, marcas, bitácora, la administradora que ya no marca con revisor,
  la auditora que solo ve y la contadora que no la ve.
- Pendiente: mirar la pantalla en un navegador (el escritor no pudo abrirla). El paso de la muestra del recorrido C del
  demo se resolvió con `npm run sortear:muestra -- AAAA-MM [--empresa=RFC]` (reutiliza `MuestrasService.generar`; no
  pasa por HTTP ni por la cola).

**La condición del cierre automático (v2, historia 9.5), terminada el 24 nov 2026 (integrada, PR #157 y #158; KAN-170 Finalizado).**
- Es solo lectura: informa si los datos de todas las empresas cumplen la condición del PRD y no activa nada. El cierre
  automático sigue sin existir en la v2 (AD-3: `confirmada` exige persona).
- Migración `1790725000000`: la función `conteos_condicion_cierre()` (`SECURITY DEFINER`, `search_path` fijo, `EXECUTE` solo
  para `cuadra_app`) devuelve una fila de conteos: empresas y meses con propuestas, casos verificados y los que salieron en
  desacuerdo (de cada caso de la muestra, solo su última marca). No hay tabla nueva ni nada guardado.
- API: `GET /plataforma/condicion-cierre` (sesión de plataforma; una sesión de empresa recibe 403). El servicio combina esos
  conteos con `desacuerdo_por_empresa_y_banco()` (9.2) y se los pasa a `evaluarCondicionCierre`, una función pura
  (`src/plataforma/condicion-cierre.ts`). Se calcula en cada consulta.
- Umbrales: al menos 1,000 propuestas de la regla 1, 3 empresas y 3 meses, y tasa de desacuerdo <= 0.5 %. La tasa se evalúa
  con la más alta de las respuestas registradas (la definición de la 6.2) y de la muestra verificada. Se compara con
  enteros (`200·d <= n`), nunca con flotante; las tasas viajan como texto de cuatro decimales. El servidor decide `cumple`
  y `falta`; el frontend solo pinta.
- Supuestos míos (el mockup 20 y 21 los refleja): «meses» son meses calendario (UTC) distintos con propuestas, no el lapso;
  y si falta una de las dos medidas (sin tratadas o sin verificados) el criterio de la tasa no se cumple, porque un falso
  positivo es peor que no conciliar.
- Frontend (`frontend/src/features/plataforma/`, sección nueva en Medición): mockups 20 y 21.
- Revisión nativa del backend (ítem 2 de riesgo: función que lee entre empresas): aprobada. Su aviso de que el exceso salía
  en cero al redondear la tasa se corrigió, y el conteo de meses en UTC tiene su prueba (con la sesión de la base en
  otra zona).
- Con esta queda cerrada la épica 9.
- Pendiente: acordar en el mockup los estados que no tenía: caso reabierto, tarjeta del CFDI sin fecha (la API no la da),
  moneda distinta de MXN y botones deshabilitados sin texto para quien no es elegible.

El layout de BBVA es sintético: falta validarlo con un PDF real.

**Pendiente (3.2): validar el lector de BBVA con un estado de cuenta real.**
Hasta entonces el fixture y el layout son sintéticos y no se sabe si el texto
que extrae `unpdf` de un PDF real coincide con lo que el lector espera. Al
tenerlo: usarlo en una prueba local (sin versionar datos reales de clientes,
ver la tabla de riesgos), ajustar el lector si el layout difiere y confirmar
que el saldo corrido cuadra. Mientras no se valide, ni la 3.3 ni la 3.4
(aceptar una vista previa manda esos datos a conciliación) deben confiar en
este lector con datos reales.

### `conciliaciones` — donde vive la regla de oro

| Columna | Tipo | Notas |
|---|---|---|
| `cfdi_id` | uuid | FK `CASCADE` |
| `movimiento_id` | uuid | FK `CASCADE` |
| `estado` | varchar(32) | propuesta · confirmada · rechazada |
| `origen` | varchar(32) | regla · llm · manual |
| `regla` | varchar(64) | cuál regla disparó |
| `score` | numeric(5,4) | confianza en `[0,1]` |
| `diferencia_monto` | numeric(18,4) | |
| `motivo` | text | legible |
| `confirmada_por_id` | uuid | FK `RESTRICT` |
| `confirmada_at` | timestamptz | |

Es una tabla y no dos columnas en `cfdi` porque la conciliación **tiene
historia propia**: nace como propuesta, alguien la revisa, y termina
confirmada o rechazada. Con dos columnas solo cabría un match por factura y
no habría dónde guardar el porqué.

**Tres índices únicos:**

- `ux_conciliaciones_par (company_id, cfdi_id, movimiento_id)` — no se
  propone el mismo par dos veces.
- `ux_conciliaciones_cfdi_confirmada` — parcial, `WHERE estado='confirmada'`.
- `ux_conciliaciones_movimiento_confirmada` — parcial, igual.

Los dos parciales permiten muchas propuestas pero **una sola confirmada** por
factura y por movimiento. Es "un falso positivo es peor que no conciliar"
escrito en el esquema: aunque el código tenga un bug, la base no deja que un
pago se aplique a dos facturas.

**`ck_conciliaciones_confirmada_requiere_persona`**: llegar a `confirmada`
exige `confirmada_por_id` y `confirmada_at`. El motor y el LLM solo producen
`propuesta`, porque no tienen un `user_id` que poner. La decisión D-03 dejó
de depender de que el código se porte bien.

**`RESTRICT` en `confirmada_por_id`**: no se puede borrar a quien confirmó
algo. Si alguien se va, se desactiva. En un sistema contable, poder decir
"esto lo confirmó Fulano el 15 de marzo" tres años después no es opcional.

Historias: CU-11 a CU-15, CU-17.

### `bitacora` — append-only por construcción

| Columna | Tipo | Notas |
|---|---|---|
| `user_id` | uuid | FK `SET NULL`, **opcional** |
| `entidad` | varchar(64) | nombre de la tabla afectada |
| `entidad_id` | uuid | **opcional solo en `rechazar`** (v2, 3.3): un PDF rechazado no crea carga, así que no hay entidad a la que apuntar (CHECK `ck_bitacora_entidad_id_solo_rechazo`) |
| `accion` | varchar(32) | crear · actualizar · eliminar · cargar · confirmar · rechazar |
| `datos` | jsonb | el antes y el después |
| `ip` | **inet** | |
| `user_agent` | text | |
| `created_at` | timestamptz | **sin `updated_at`** |

**No hereda de `EntidadBase`**, y ésa es la decisión que la define: heredaría
`updated_at`, y una bitácora que se puede modificar no sirve como evidencia.

`user_id` opcional porque no toda acción la hace una persona: cuando el motor
concilia solo, `NULL` significa exactamente "lo hizo el sistema".

`ip` es tipo `inet`, nativo de Postgres: valida el formato, ocupa menos que
texto y permite consultas por subred.

El diseño genérico —`entidad` + `entidad_id` en vez de una FK por tabla—
permite auditar cualquier cosa sin agregar columnas. El costo es que no hay
integridad referencial, lo cual en una bitácora es correcto: quieres
conservar el registro aunque la fila original desaparezca.

Historia: CU-16.

### `migrations` — la que no diseñaste

TypeORM la crea sola: `id serial`, `timestamp bigint`, `name varchar`.
Guarda qué migraciones ya se aplicaron, y es por eso que `migration:run`
sabe qué no repetir. Es la única tabla del esquema con `id serial` — a
TypeORM no le importa la convención de UUIDv7 para su tabla interna.

---

## 5. Alcance

### Dentro — entrega 2 de octubre

- Parseo de CFDI 4.0 con validación de RFC, montos e impuestos
- Ingesta de estado de cuenta en CSV con mapeo por banco
- Motor de conciliación por monto, fecha, RFC y referencia
- Bandeja de revisión con estados y bitácora de auditoría
- Multiempresa con `company_id`, JWT y roles por empresa

### Fuera — propuesta de continuidad

- Microservicios y RabbitMQ
- Extracción de PDF bancario con LLM
- MinIO, Prometheus, Grafana, webhooks, rate limiting (por eso tampoco hay
  bloqueo de cuenta por intentos fallidos: ver D-11)
- Adaptador Ollama para modelo local
- Complemento de pago, chat de consultas, reportes

El alcance está confirmado: **el proyecto entrega el 2 de octubre.** La
columna de fuera no es "fase 2 del mismo proyecto" — es lo que se le
presenta a la empresa como siguiente paso, con el sistema ya funcionando
como evidencia.

---

## 6. Decisiones

### D-01 · Monolito modular en lugar de microservicios

Los módulos quedan con las mismas fronteras que tendrían los servicios,
pero corren en un proceso. Extraerlos después es mover carpetas y agregar
transporte, no rediseñar.

**Qué se pierde:** escalado independiente por servicio y el argumento de
arquitectura distribuida. Ninguno se necesita para la entrega.

### D-02 · CSV antes que PDF con LLM

La extracción de PDF es la parte más vistosa y la más impredecible. Con CSV
el pipeline completo queda garantizado.

**Qué se pierde:** el argumento más fuerte del proyecto — "cada banco
entrega formato distinto y el sistema lo resuelve". Es la primera deuda a
pagar en la continuidad.

### D-03 · La IA sugiere, nunca decide

El motor de reglas resuelve los casos claros. El LLM solo opina sobre los
ambiguos, y su salida va a una bandeja humana. Si el modelo falla o no
responde, el caso queda en revisión.

**Qué se pierde:** nada. Y es la respuesta a "¿por qué IA aquí?": para lo
que las reglas no alcanzan, con un humano al final.

### D-04 · `company_id` desde la primera migración

La única pieza de la continuidad que se adelanta. Todo lo demás se agrega
después sin dolor; multiempresa retrofiteado obliga a tocar cada query.

**Qué cuesta:** una hora hoy. Tres días si se pospone.

### D-05 · El rol vive en la relación usuario–empresa

Tabla `user_company_roles` con `user_id + company_id + rol`. La misma
persona puede ser contador en una empresa y revisor en otra — el caso
normal cuando quien opera el sistema es un despacho contable o una
consultora. Los roles son un enum extensible (`admin`, `contador`,
`revisor`; después `auditor`, `super_admin`, `api`).

**Qué cuesta:** un join más en cada verificación de permiso.
Reestructurar la relación después es tocar auth completo.

### D-08 · Varios roles por persona, y la segregación a nivel de acción

Una persona **sí** puede tener varios roles en la misma empresa: la unicidad
de `user_company_roles` se queda sobre la terna, no sobre el par. El guard de
CU-03 autoriza si cualquiera de los roles del usuario en esa empresa alcanza.

La alternativa —un rol por empresa— se descartó porque en una empresa de tres
personas el contador *es* el revisor; obligar a que sean distintos daría un
sistema que nadie puede usar.

El riesgo que eso abre —que alguien confirme una conciliación de una factura
que él mismo cargó— **se cierra en CU-15, a nivel de acción y no de rol**:
quien subió una carga no puede confirmar sus conciliaciones. Es como lo
resuelven los sistemas contables, porque la segregación de funciones real se
impone sobre lo que se hace, no sobre cómo se llama el puesto.

**Qué cuesta:** una regla más en CU-15. Cambiar la unicidad después sí sería
una migración con datos encima.

### D-07 · Llaves primarias UUIDv7, no UUIDv4 ni serial

`UUID` porque con multiempresa un ID secuencial filtra volumen: un cliente
podría deducir cuántas facturas tienen los demás. Pero **v7, no v4**: el v4
es aleatorio, así que cada insert cae en una hoja distinta del B-tree,
fragmenta el índice y lo infla. El v7 lleva timestamp en los bits altos, así
que los inserts caen ordenados en el borde derecho del índice, como un
`bigserial`, sin perder la no-enumerabilidad.

Generación: `uuidv7()` nativo de Postgres 18. Alternativa en 17: el paquete
`uuidv7` de npm, generando en la aplicación.

**Qué cuesta:** nada frente a v4. A la escala del proyecto (cientos de
movimientos al mes) ni v4 se habría notado, pero el costo de elegir bien es
cero y el de corregirlo con datos encima no.

### D-06 · PostgreSQL sobre MySQL

Cuatro razones concretas: `NUMERIC` exacto para montos; `JSONB` para
guardar el CFDI parseado sin migrar el esquema cada vez que aparece un
campo del SAT no previsto; índices parciales sobre
`WHERE estado = 'abierta'`, que es justo lo que el motor consulta en cada
movimiento; y Row-Level Security, que convierte el aislamiento multiempresa
en garantía de la base en vez de disciplina del código.

**Qué cuesta:** curva de aprendizaje a mitad de un sprint de nueve días.
Se mitiga usándolo como relacional normal desde el día 1 y dejando RLS y
JSONB para cuando el flujo básico ya corra.

### D-09 · Dos tokens: selección (5 min) y sesión (15 min)

> **Retirada el 13 oct 2026 (v2, historia 1.1).** La reemplaza AD-6: una fila
> en `sesiones` con cookie `httpOnly`, `Secure` y `SameSite=Lax`, que el
> servidor puede cancelar y que vence tras 8 horas sin actividad. El JWT y
> `JWT_SECRET` ya no existen. Lo que sigue describe la v1 y se conserva como
> historial.
>
> Desde la historia 1.3 (13 oct 2026) `sesiones` también tiene sesiones de
> tipo `plataforma` para el dueño de Cuadra: sin `company_id`, con
> `plataforma_usuario_id`, rutas bajo `/plataforma` y 403 si se cruzan los
> dos mundos (AD-5).
>
> Desde la historia 1.4 (14 oct 2026) el dueño crea empresas desde
> `POST /plataforma/empresas`: RFC normalizado en el servidor, único, sin
> genéricos, y alta en `bitacora_plataforma` y en la `bitacora` de la empresa
> en una sola transacción. `companies` no tiene RLS; `cuadra_app` solo puede
> insertar `rfc` y `razon_social`.
>
> Desde la historia 1.5 (14 oct 2026) el dueño invita al primer administrador
> con `POST /plataforma/empresas/:id/invitaciones`; la persona acepta en
> `/invitacion/:token`. El token es de un solo uso, se guarda con hash y vence
> a los 7 días; la respuesta al invitar no revela si el correo tenía cuenta y
> aceptar nunca cambia la contraseña de una cuenta existente. El correo sale
> por `ProveedorCorreo` (simulado en desarrollo y pruebas, SMTP por variables
> en producción).
>
> Desde la historia 1.6 (14 oct 2026) cualquier cuenta, de empresa o del dueño
> de plataforma, recupera su contraseña con `POST /auth/recuperacion`; la
> persona la fija en `/recuperar/:token`. El token es de un solo uso, se guarda
> con hash y vence a la hora; pedir otro deja inservible el anterior y la
> respuesta no revela si el correo tenía cuenta. Al restablecer se borran todas
> las sesiones de esa cuenta y no se abre ninguna: la persona entra después
> por el login. La ruta de pedir usa el límite de la 1.2 contando también los
> envíos exitosos.
>
> Desde la historia 1.7 (14 oct 2026) el despliegue es repetible: el
> `docker-compose.yml` por defecto es el de producción, con `api` y `worker`
> separados (la API ya no consume las colas), Redis con `noeviction` y
> migraciones como paso explícito (`--profile tools run --rm migrate`). Las
> contraseñas de la base salen de `.env` y, con `NODE_ENV=production`, la API
> no arranca con credenciales de desarrollo y nombra la variable. El desarrollo
> usa `docker-compose.dev.yml`. Procedimiento, respaldo con restauración
> verificada y criterio para elegir el host: [`docs/despliegue.md`](docs/despliegue.md).

Una persona puede pertenecer a varias empresas (D-05). El login **no** puede
saber a cuál va a entrar, así que el acceso se parte en dos pasos, cada uno
con su propio token:

| | `scope: 'seleccion'` | `scope: 'sesion'` |
|---|---|---|
| Lo emite | `POST /auth/login` | `POST /auth/empresa/:id` |
| Lleva | `sub` | `sub` + `companyId` |
| Vive | 5 min | 15 min |
| Sirve para | elegir empresa | todo lo demás |

El token de selección solo abre la lista de empresas del usuario y el
endpoint que canjea una. Dura 5 minutos porque es una pantalla de un clic —
si alguien lo roba, no alcanza a usarlo y de todos modos no abre nada del
dominio.

**El `companyId` viaja firmado dentro del token, no como parámetro.** Si
fuera un `?companyId=` o un header suelto, cualquiera lo cambiaría por el de
otra empresa; dentro del token lo protege la firma, y la validación de que
esa persona sí pertenece a esa empresa ocurre una sola vez, al canjear.

Lo que **no** va en el token son los roles: se leen de
`user_company_roles` en cada request. Un token es un papel firmado que ya
no se puede retirar — si el rol viviera ahí, quitarle permisos a alguien
tardaría hasta que expirara el token. Leyéndolos de la base, la revocación
es inmediata.

**El default del módulo se queda corto a propósito.** `JwtModule` define
`signOptions: { expiresIn: '5m' }` aunque cada `sign()` pase el suyo
explícito. Razón: si se olvida el `expiresIn` en un punto de firma y no hay
default, `jsonwebtoken` emite el token **sin `exp`**, y `verify()` acepta
tokens sin expiración para siempre. Un token eterno no se nota porque todo
"funciona". Una sesión que caduca en 5 minutos sí se nota, y se arregla en
un minuto. El default tiene que ser el restrictivo para que la falla sea
ruidosa en vez de silenciosa.

**Qué cuesta:** un request más en el login y un test por tipo de token que
decodifique el `exp` y verifique la duración — no opcional, es lo que
sostiene el punto anterior.

### D-10 · Proveedor de LLM: Anthropic detrás de un adaptador

CU-17 usa **Anthropic, modelo `claude-sonnet-5-5`**, con el SDK oficial
`@anthropic-ai/sdk`. El servicio no conoce al proveedor: habla con el puerto
`ProveedorSugerencia`; `AdaptadorAnthropic` es una implementación, y hay un
`ProveedorFalso` (pruebas) y un `ProveedorDesactivado` (función apagada).

- **Llamada:** `messages.create` con salida estructurada
  (`output_config.format` = esquema JSON) y `effort: 'low'`: elegir entre
  pocos candidatos no pide razonamiento largo. Sin `thinking`, sin
  `tool_choice`, sin betas. La respuesta se valida con zod; si el modelo
  rompe el contrato, es un fallo del proveedor, no un "no sé".
- **Sin respaldo del lado del servidor** (`fallbacks`): la documentación no
  confirma que combine con salida estructurada. Un rechazo (`refusal`) o un
  corte por `max_tokens` es simplemente "sin sugerencia".
- **Qué sale de la casa:** del movimiento, `fecha`, `monto`, `moneda`,
  `descripcion` y `referencia`; de cada CFDI, una etiqueta opaca (`C1..CN`),
  serie-folio, total, fecha y `nombre_receptor`. **Nunca** RFC, UUID, XML ni
  ids. La etiqueta solo la traduce el servidor.
- **Texto no confiable:** descripción, referencia y receptor vienen de
  bancos y terceros. Viajan como datos JSON y el prompt de sistema lo dice;
  aun si el modelo obedeciera una instrucción inyectada, la etiqueta se
  valida contra el conjunto que se le mostró.
- **Solo propone:** crea una conciliación `origen 'llm'`, `estado
  'propuesta'`, `regla 'llm_sugerencia'`, sin score, que una persona confirma
  o rechaza (CU-15). Se aceptan confianza `alta` y `media`; `baja` se
  descarta. Un falso positivo es peor que no conciliar.
- **Apagado por omisión (opt-in):** activa solo con `LLM_HABILITADO=true` **y**
  `ANTHROPIC_API_KEY`. Habilitado sin llave queda inerte con un aviso, no
  truena el arranque: el CI no necesita secretos.
- **Asíncrono:** cola `sugerencias` (BullMQ, un intento, un job por empresa),
  encolada después de conciliar una carga. Un fallo de la cola o del
  proveedor nunca falla ni altera una carga.

| Variable | Por omisión | Qué hace |
|---|---|---|
| `LLM_HABILITADO` | `false` | Interruptor. Solo `true`/`false`. |
| `ANTHROPIC_API_KEY` | (vacía) | Llave. Vacía = ausente. |
| `LLM_MODEL` | `claude-sonnet-5-5` | Modelo. Entra en la huella de la entrada. |
| `LLM_TIMEOUT_MS` | `15000` | Espera máxima por llamada (≥ 1000). |
| `LLM_MAX_LLAMADAS_POR_CORRIDA` | `20` | Tope de llamadas por corrida. |
| `LLM_CANDIDATOS_MAX` | `10` | Más candidatos que esto y se omite el movimiento. |

**Qué cuesta:** cada pregunta es una llamada de pago y sale texto bancario
al proveedor (por eso el opt-in y la lista cerrada de campos). Ollama sigue
fuera de alcance: el puerto lo permite cuando haga falta.

### D-11 · Sin bloqueo de cuenta por intentos fallidos

> **Actualizada el 13 oct 2026 (v2, historia 1.2).** El límite ya no se
> delega a un proxy: vive dentro de la aplicación (AD-15), con contadores en
> Redis por dirección de cliente, 5 intentos fallidos por minuto en el inicio
> de sesión (429), y falla cerrada con 503 si Redis no responde. **Sigue sin
> haber bloqueo de cuenta**: el límite es por origen y por tiempo, nunca por
> correo. Lo que sigue describe la v1 y se conserva como historial.

El login **no bloquea cuentas** ni cuenta intentos fallidos. Una contraseña
incorrecta devuelve siempre el mismo 401 "Credenciales inválidas" (CU-03),
sin importar cuántas veces se repita.

- **Por qué no:** cualquiera que conozca el correo de un usuario podría
  bloquearlo con cinco contraseñas erróneas. Sería una negación de servicio
  gratuita contra una persona legítima.
- **Por qué tampoco una respuesta "cuenta bloqueada":** distinguiría los
  correos que existen de los que no, y rompería el 401 único de CU-03 y el
  hash señuelo que iguala los tiempos de respuesta.

**Qué cuesta:** la aplicación no frena la fuerza bruta contra una contraseña.
Esa mitigación queda en el borde (limitación de tasa en el proxy), que es
parte de lo que sigue fuera de alcance (sección 5).

**Cuándo revisarla:** si la limitación de tasa pasa a la aplicación o si hay
evidencia de ataques de fuerza bruta. Entonces el freno debe ser por origen
o por tiempo, sin un estado de "cuenta bloqueada" visible por correo.

**Fuera de CU-19:** el token de refresco, un endpoint de cierre de sesión
(logout), los cambios de CORS y los cambios en la duración de los tokens
(D-09) no forman parte de esta historia.

---

## 7. Historias

Puntos = tamaño relativo entre historias, no horas.

### Épica A · Fundación — 22–23 sep · 16 pts

| ID | Historia | Pts | Día |
|---|---|---|---|
| CU-01 | Entorno reproducible | 3 | 22 sep |
| CU-02 | Modelo de datos multiempresa | 5 | 22 sep |
| CU-03 | Acceso con roles por empresa | 5 | 23 sep |
| CU-04 | Aislamiento verificado | 3 | 23 sep |

### Épica B · Facturas — 24–25 sep · 13 pts

| ID | Historia | Pts | Día |
|---|---|---|---|
| CU-05 | Lectura del CFDI 4.0 | 5 | 24 sep |
| CU-06 | Carga de archivos | 3 | 24 sep |
| CU-07 | Carga idempotente | 2 | 25 sep |
| CU-08 | Procesamiento en segundo plano | 3 | 25 sep |

### Épica C · Banco — 25–28 sep · 8 pts

| ID | Historia | Pts | Día |
|---|---|---|---|
| CU-09 | Carga del estado de cuenta | 3 | 25 sep |
| CU-10 | Un formato por banco | 5 | 28 sep |

### Épica D · Conciliación — 29–30 sep · 13 pts

| ID | Historia | Pts | Día |
|---|---|---|---|
| CU-11 | Match por referencia y monto | 8 | 29 sep |
| CU-12 | Tolerancia configurable | 2 | 30 sep |
| CU-13 | Cada resultado explicado | 3 | 30 sep |

### Épica E · Revisión y entrega — 30 sep–2 oct · 19 pts

| ID | Historia | Pts | Día |
|---|---|---|---|
| CU-14 | Bandeja de revisión | 5 | 30 sep |
| CU-15 | Resolver un caso | 3 | 1 oct |
| CU-16 | Bitácora de auditoría | 3 | 1 oct |
| CU-17 | Sugerencia asistida por IA | 5 | 2 oct |
| CU-18 | Demo y datos sintéticos | 3 | 2 oct |

### Frontend (épicas F, G y H · 30 pts)

El frontend vive en `frontend/`, dentro de este repositorio. Se construye
con SDD, una historia a la vez; cada pantalla sigue los mockups aprobados
(referencia: la sección `## Frontend` de `CLAUDE.md`) y admite tema claro y
oscuro. Estas épicas no tienen fecha, salvo CU-19. Los criterios de
CU-20 a CU-26 están en Jira; solo CU-19 los lleva en este archivo.

### Épica F · Base de la interfaz — KAN-96 · 10 pts

| ID | Historia | Pts | Día | Jira | Qué entrega |
|---|---|---|---|---|---|
| CU-19 | Contexto de sesión para el cliente | 2 | 1 oct | KAN-97 | El API expone usuario, roles y RFC en el login y `GET /auth/contexto` |
| CU-20 | Base del frontend con tema claro y oscuro | 5 | 1 oct | KAN-98 | Proyecto en `frontend/`, estructura y tema claro y oscuro |
| CU-21 | Inicio de sesión y elección de empresa | 3 | 5 oct | KAN-99 | Pantallas de login y de elección de empresa; sesión real en memoria |

### Épica G · Revisión en pantalla — KAN-105 · 10 pts

| ID | Historia | Pts | Día | Jira | Qué entrega |
|---|---|---|---|---|---|
| CU-22 | Bandeja de revisión en pantalla | 5 | 5 oct | KAN-100 | La bandeja de revisión (CU-14) en la interfaz, con `GET /bandeja/resumen` para los indicadores y el contador de la barra lateral. Integrada a `master` el 5 oct y probada en el navegador por el usuario |
| CU-23 | Detalle y resolución de un caso en pantalla | 5 | 5 oct | KAN-101 | El detalle del caso y su resolución (CU-15) en la interfaz, con `GET /casos/:movimientoId` (movimiento, propuestas, CFDI y tolerancia en una sola lectura). Integrada a `master` el 6 oct y probada en el navegador por el usuario |

### Épica H · Cargas y control — KAN-106 · 10 pts

| ID | Historia | Pts | Día | Jira | Qué entrega |
|---|---|---|---|---|---|
| CU-24 | Cargas desde la interfaz | 5 | 6 oct | KAN-102 | Subida de CFDI y estados de cuenta y su seguimiento en pantalla, con `GET /cargas` (las últimas 20 cargas de la empresa) para el historial. Integrada a `master` el 7 oct; el usuario la recorrió en el navegador y falta probar una subida real de archivos |
| CU-25 | Tolerancia desde la interfaz | 2 | 7 oct | KAN-103 | Consulta y cambio de la tolerancia (CU-12) en pantalla: valor exacto de hasta 4 decimales, formulario solo para el administrador y los últimos 5 cambios. Solo frontend, sin cambios en el backend. Integrada a `master` el 7 oct; falta la revisión manual en el navegador |
| CU-26 | Bitácora en pantalla | 3 | 7 oct | KAN-104 | Consulta de la bitácora de auditoría (CU-16) en pantalla: tabla paginada con fecha, usuario, acción, entidad y detalle exacto; filtros por entidad, acción, usuario y fechas en la URL; accesos denegados resaltados y solo lectura. Suma `GET /bitacora/usuarios`. Integrada a `master` el 7 oct; backend verificado con Postgres 18 (852 pruebas) y frontend con 3,946; falta la revisión manual en el navegador |

### Carga por día

| Día | Fecha | Pts |
|---|---|---|
| 1 | 22 sep | 8 |
| 2 | 23 sep | 8 |
| 3 | 24 sep | 8 |
| 4 | 25 sep | 8 |
| 5 | 28 sep | 5 |
| 6 | 29 sep | 8 |
| 7 | 30 sep | 10 |
| 8 | 1 oct | 8 |
| 9 | 2 oct | 8 |

Los días 5 y 8 quedaron ligeros a propósito: el 5 es lunes después de fin de
semana y CU-10 suele traer sorpresas; el 8 es el colchón antes de entregar.
El 1 oct sumó CU-19 (2 pts) a los 6 del plan original; CU-20 a CU-26 no
tienen fecha y no entran en esta tabla.

Los criterios de aceptación completos de cada historia están en el CSV de
Jira (`cuadra-jira.csv`) y en las issues importadas. La excepción es CU-19,
cuyos criterios se registran aquí abajo.

### Criterios de aceptación de CU-19 (EARS)

- **CU-19.1** Cuando una persona envía credenciales válidas, el sistema
  devolverá `usuario {id, nombre, email}` y, por cada empresa, `id`,
  `razonSocial`, `rfc` y `roles`.
- **CU-19.2** El sistema devolverá `roles` como un arreglo en orden fijo
  (admin, contador, revisor), con una entrada por cada rol que la persona
  tenga en esa empresa (D-08).
- **CU-19.3** Cuando un token de selección pida `GET /auth/empresas`, el
  sistema devolverá la misma lista que el login, como arreglo simple, con
  `rfc` y `roles`.
- **CU-19.4** Cuando un token de sesión pida `GET /auth/contexto`, el
  sistema devolverá `usuario`, `empresa {id, razonSocial, rfc}` y los `roles`
  de la empresa del token.
- **CU-19.5** El sistema tomará el id de la empresa solo del token de sesión
  firmado y no aceptará ningún parámetro de empresa en `GET /auth/contexto`.
- **CU-19.6** El sistema leerá usuario, empresa y roles de la base de datos
  en cada llamada, de modo que un cambio o una revocación se reflejen en la
  siguiente.
- **CU-19.7** Si el token falta, expiró o no es de scope `sesion`, el sistema
  responderá 401 "No autorizado".
- **CU-19.8** Si la membresía, el usuario o la empresa ya no están activos,
  el sistema responderá 403 "Sin acceso a esta empresa" y registrará el
  rechazo en la bitácora (CU-03.3).
- **CU-19.9** Una lectura exitosa no escribirá en la bitácora y el sistema
  no registrará en logs el correo ni el nombre.
- **CU-19.10** Los errores 400 y 403 del login seguirán igual y no incluirán
  `usuario`.
- **CU-19.11** Si las credenciales son inválidas, el sistema responderá el
  mismo 401 exista o no el correo, sin campos nuevos.
- **CU-19.12** El sistema no incluirá roles en ningún JWT (D-09) ni expondrá
  `passwordHash`.
- **CU-19.13** El sistema no bloqueará cuentas por intentos fallidos (D-11).

Nota para el cliente: cada llamada rechazada escribe una fila
`acceso_denegado` en la bitácora. Un 403 de `GET /auth/contexto` debe
tratarse como el fin de la sesión: el cliente deja de consultar y vuelve a
la elección de empresa o al login.

---

## 8. Riesgos

| Nivel | Riesgo | Mitigación |
|---|---|---|
| Cerrado | ¿Qué proveedor de LLM? | Anthropic, `claude-sonnet-5-5`, con `@anthropic-ai/sdk` detrás de `ProveedorSugerencia` (D-10). El adaptador aísla la elección: cambiar de proveedor no toca el motor. |
| Abierto | La sugerencia por IA no se ha probado contra la API real | Los tests usan un cliente doble y nunca llaman a la red. Antes de activarla en un entorno real hay que correr la prueba de humo manual (ver bitácora de CU-17). |
| Alto | El motor de match se puede ir de las manos | Cada regla nueva atrapa más casos y genera más falsos positivos. La tolerancia empieza estricta y se afloja con datos reales, nunca al revés. |
| Alto | Nueve días son nueve días | El alcance es entrega final, no hay "lo termino en la fase 2". Si algo se atrasa se corta una historia completa, nunca se entrega media. |
| Medio | CFDI 4.0 tiene más reglas del SAT de las que caben en un día | Parsear solo los campos que el motor necesita y dejar el XML íntegro en `JSONB` para extraer más después. |
| Medio | Datos de prueba | Todo el desarrollo corre con CFDI y estados de cuenta sintéticos. Nunca datos reales de clientes sin permiso explícito por escrito. |

---

## 9. Bitácora

La bitácora vive en [`docs/bitacora.md`](docs/bitacora.md): cada cambio de
decisión, alcance o plan se agrega ahí, con lo más reciente arriba. Se separó
de este archivo el 1 oct 2026 para que el contexto vigente se pueda leer sin
cargar todo el historial.

---

## Archivos del proyecto

| Archivo | Qué es |
|---|---|
| `CUADRA.md` | Este archivo. Fuente de verdad del contexto. |
| `docs/bitacora.md` | Bitácora: historial de cambios de decisión, alcance y plan. |
| `cuadra-1-epicas-historias.csv` | Paso 1 de la importación: 5 épicas y 18 historias. |
| `cuadra-3-historias-a-epicas.csv` | Paso 2: vincula cada historia con su épica. |
| `cuadra-4-tareas-en-descripcion.csv` | Paso 3: las 64 tareas como checklist en la descripción. |
| Artifact "Cuadra" | Vista navegable del mismo contenido, para compartir. |
