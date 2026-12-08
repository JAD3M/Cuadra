import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource, type QueryRunner } from 'typeorm';
import { opcionesDataSource } from './data-source';
import { sembrar } from './seeds/seed';
import {
  crearBaseDePruebas,
  una,
  urlDePruebas,
} from './testing/base-de-pruebas';

/**
 * Historia 5.10 (S5): `DeshacerRechazo` rellena `rechazada_por_id` y
 * `rechazada_at` de los rechazos anteriores desde el evento `rechazar` de la
 * bitácora, por id de entidad y empresa. Base propia: se migra hasta la
 * anterior, se siembran los rechazos y se corre la de esta historia.
 */

const FERRETERIA = 'FDB190215QK4';
const TRANSPORTES = 'TCU170830R52';
const ANTERIOR = '1790725000000';

const url = new URL(urlDePruebas());
url.pathname = `${url.pathname}_deshacer_rechazo`;
const URL_PROPIA = url.toString();

async function borrarBase(): Promise<void> {
  const mantenimiento = new URL(URL_PROPIA);
  const nombre = mantenimiento.pathname.replace(/^\//, '');
  mantenimiento.pathname = '/postgres';
  const admin = await new DataSource({
    type: 'postgres',
    url: mantenimiento.toString(),
  }).initialize();
  try {
    await admin.query(
      `DROP DATABASE IF EXISTS "${nombre.replace(/"/g, '""')}" WITH (FORCE)`,
    );
  } finally {
    await admin.destroy();
  }
}

function migraciones(hasta?: string): string[] {
  const dir = join(__dirname, 'migrations');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.ts'))
    .filter((f) => hasta === undefined || f.slice(0, hasta.length) <= hasta)
    .sort()
    .map((f) => join(dir, f));
}

async function comoEmpresa<T>(
  ds: DataSource,
  empresa: string,
  cuerpo: (qr: QueryRunner) => Promise<T>,
): Promise<T> {
  const qr = ds.createQueryRunner();
  await qr.connect();
  await qr.startTransaction();
  try {
    await qr.query(`SELECT set_config('app.company_id', $1, true)`, [empresa]);
    const resultado = await cuerpo(qr);
    await qr.commitTransaction();
    return resultado;
  } catch (e) {
    await qr.rollbackTransaction();
    throw e;
  } finally {
    await qr.release();
  }
}

let ds: DataSource;
let empresa: string;
let otraEmpresa: string;
let persona: string;
let otraPersona: string;
let linea = 0;

async function decision(
  id: string,
  empresaId: string,
  estado: string,
): Promise<string> {
  return comoEmpresa(ds, empresaId, async (qr) => {
    linea += 1;
    const { id: movimientoId } = await una<{ id: string }>(
      qr,
      `INSERT INTO movimientos (company_id, linea_numero, fecha, descripcion, monto)
       VALUES ($1, $2, '2026-09-02', 'SPEI', 300) RETURNING id`,
      [empresaId, linea],
    );
    await qr.query(
      `INSERT INTO decisiones (id, company_id, movimiento_id, tipo, estado, origen, huella_conjunto)
       VALUES ($1, $2, $3, 'conciliacion', $4, 'regla', $5)`,
      [id, empresaId, movimientoId, estado, `v1:${id}`],
    );
    return id;
  });
}

const evento = (
  empresaId: string,
  decisionId: string,
  userId: string,
  estadoFinal: string,
  fecha: string,
) =>
  comoEmpresa(ds, empresaId, (qr) =>
    qr.query(
      `INSERT INTO bitacora (company_id, user_id, entidad, entidad_id, accion, datos, created_at)
       VALUES ($1, $2, 'decisiones', $3, 'rechazar',
               jsonb_build_object('despues', jsonb_build_object('estado', $4::text)), $5)`,
      [empresaId, userId, decisionId, estadoFinal, fecha],
    ),
  );

const autoria = (empresaId: string, id: string) =>
  comoEmpresa(ds, empresaId, (qr) =>
    una<{ por: string | null; at: Date | null }>(
      qr,
      `SELECT rechazada_por_id AS por, rechazada_at AS at FROM decisiones
        WHERE id = $1 AND company_id = $2`,
      [id, empresaId],
    ),
  );

const IDS = {
  conEvento: '11111111-1111-4111-8111-111111111111',
  sinEvento: '22222222-2222-4222-8222-222222222222',
  propuesta: '33333333-3333-4333-8333-333333333333',
  conObsoleta: '44444444-4444-4444-8444-444444444444',
  deOtraEmpresa: '55555555-5555-4555-8555-555555555555',
};

beforeAll(async () => {
  await borrarBase();
  await crearBaseDePruebas(URL_PROPIA);
  ds = await new DataSource({
    ...opcionesDataSource,
    url: URL_PROPIA,
    migrations: migraciones(ANTERIOR),
  }).initialize();
  await ds.runMigrations();
  await sembrar(ds);
  empresa = (
    await una<{ id: string }>(ds, `SELECT id FROM companies WHERE rfc = $1`, [
      FERRETERIA,
    ])
  ).id;
  otraEmpresa = (
    await una<{ id: string }>(ds, `SELECT id FROM companies WHERE rfc = $1`, [
      TRANSPORTES,
    ])
  ).id;
  [{ id: persona }, { id: otraPersona }] = await ds.query(
    `SELECT id FROM users ORDER BY id LIMIT 2`,
  );

  await decision(IDS.conEvento, empresa, 'rechazada');
  await decision(IDS.sinEvento, empresa, 'rechazada');
  await decision(IDS.propuesta, empresa, 'propuesta');
  await decision(IDS.conObsoleta, empresa, 'rechazada');
  await decision(IDS.deOtraEmpresa, otraEmpresa, 'rechazada');
  await evento(
    empresa,
    IDS.conEvento,
    persona,
    'rechazada',
    '2026-09-03T10:00:00Z',
  );
  // Un evento `rechazar` que dejó `obsoleta` no es el rechazo de la decisión.
  await evento(
    empresa,
    IDS.conObsoleta,
    persona,
    'rechazada',
    '2026-09-03T11:00:00Z',
  );
  await evento(
    empresa,
    IDS.conObsoleta,
    otraPersona,
    'obsoleta',
    '2026-09-04T11:00:00Z',
  );
  await evento(
    empresa,
    IDS.propuesta,
    persona,
    'obsoleta',
    '2026-09-04T11:00:00Z',
  );
  await evento(
    otraEmpresa,
    IDS.deOtraEmpresa,
    otraPersona,
    'rechazada',
    '2026-09-05T11:00:00Z',
  );

  await ds.destroy();
  ds = await new DataSource({
    ...opcionesDataSource,
    url: URL_PROPIA,
    migrations: migraciones(),
  }).initialize();
  await ds.runMigrations();
}, 240_000);

afterAll(async () => {
  if (ds?.isInitialized) await ds.destroy();
  await borrarBase();
}, 60_000);

describe('relleno de la autoría del rechazo (S5)', () => {
  it('copia el user_id y la fecha del evento rechazar a la decisión rechazada', async () => {
    const fila = await autoria(empresa, IDS.conEvento);
    expect(fila.por).toBe(persona);
    expect(fila.at?.toISOString()).toBe('2026-09-03T10:00:00.000Z');
  });

  it('ignora el evento rechazar que dejó obsoleta a otra decisión', async () => {
    const fila = await autoria(empresa, IDS.conObsoleta);
    expect(fila.por).toBe(persona);
    expect(fila.at?.toISOString()).toBe('2026-09-03T11:00:00.000Z');
  });

  it('una rechazada sin evento se queda sin autor y una propuesta no se toca', async () => {
    expect(await autoria(empresa, IDS.sinEvento)).toEqual({
      por: null,
      at: null,
    });
    expect(await autoria(empresa, IDS.propuesta)).toEqual({
      por: null,
      at: null,
    });
  });

  it('empareja por empresa: cada decisión toma el evento de la suya', async () => {
    const fila = await autoria(otraEmpresa, IDS.deOtraEmpresa);
    expect(fila.por).toBe(otraPersona);
  });

  it('la bitácora acepta deshacer_rechazo y el down la limpia y quita las columnas; up las restaura con el relleno', async () => {
    await comoEmpresa(ds, empresa, (qr) =>
      qr.query(
        `INSERT INTO bitacora (company_id, user_id, entidad, entidad_id, accion, datos)
         VALUES ($1, $2, 'decisiones', $3, 'deshacer_rechazo', '{}'::jsonb)`,
        [empresa, persona, IDS.conEvento],
      ),
    );

    await ds.undoLastMigration();

    const columnas = await ds.query(
      `SELECT 1 FROM information_schema.columns
        WHERE table_name = 'decisiones' AND column_name LIKE 'rechazada_%'`,
    );
    expect(columnas).toHaveLength(0);
    await expect(
      comoEmpresa(ds, empresa, (qr) =>
        qr.query(
          `INSERT INTO bitacora (company_id, user_id, entidad, entidad_id, accion, datos)
           VALUES ($1, $2, 'decisiones', $3, 'deshacer_rechazo', '{}'::jsonb)`,
          [empresa, persona, IDS.conEvento],
        ),
      ),
    ).rejects.toThrow(/ck_bitacora_accion/);

    await ds.runMigrations();
    expect((await autoria(empresa, IDS.conEvento)).por).toBe(persona);
  });
});
