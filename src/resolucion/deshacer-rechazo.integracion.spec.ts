import { randomUUID } from 'crypto';
import request from '../testing/supertest-con-origen';
import type { DataSource } from 'typeorm';
import {
  ANA,
  type AppDeCargas,
  FERRETERIA,
  levantarAppDeCargas,
  LUIS,
  TRANSPORTES,
} from '../cargas/testing/app-de-cargas';
import { ConciliacionService } from '../conciliacion/conciliacion.service';
import { filas, una } from '../database/testing/base-de-pruebas';
import { SombraService } from '../sombra/sombra.service';

/**
 * Historia 5.10 (S2-S6) de punta a punta contra Postgres real con RLS:
 * POST /conciliaciones/:id/deshacer-rechazo, la autoría que llena el rechazo,
 * el detalle del caso con las rechazadas y el descuento en la tasa de
 * desacuerdo.
 */

jest.setTimeout(30_000);

let entorno: AppDeCargas;
let ds: DataSource;
let A: string;
let B: string;
let tokenAna: string;
let tokenLuis: string;
let conciliarDeVerdad: (companyId: string) => Promise<unknown>;
let linea = 0;

beforeAll(async () => {
  entorno = await levantarAppDeCargas();
  ({ ds } = entorno);
  A = entorno.empresa(FERRETERIA);
  B = entorno.empresa(TRANSPORTES);
  tokenAna = await entorno.token(ANA, FERRETERIA);
  tokenLuis = await entorno.token(LUIS, FERRETERIA);
  const motor = entorno.app.get(ConciliacionService);
  conciliarDeVerdad = motor.conciliar.bind(motor);
}, 60_000);

afterAll(async () => {
  await entorno?.cerrar();
});

beforeEach(async () => {
  await ds.query(
    'TRUNCATE cfdi, cargas, movimientos, decisiones, decision_lineas, evidencia_sombra, bitacora CASCADE',
  );
  jest
    .spyOn(entorno.app.get(ConciliacionService), 'conciliar')
    .mockResolvedValue({ propuestas: 0 });
});

afterEach(() => {
  jest.restoreAllMocks();
});

/** Una propuesta de la regla 1 creada por el motor (lleva `habria_cerrado`). */
async function propuesta(empresa: string): Promise<{
  id: string;
  movimientoId: string;
  cfdiId: string;
}> {
  linea++;
  const { id: movimientoId } = await una<{ id: string }>(
    ds,
    `INSERT INTO movimientos (company_id, linea_numero, fecha, descripcion, referencia, monto, moneda, banco)
     VALUES ($1,$2,'2026-09-02','SPEI RECIBIDO',$3,'1160.00','MXN','bbva') RETURNING id`,
    [empresa, linea, `A${1000 + linea}`],
  );
  const { id: cfdiId } = await una<{ id: string }>(
    ds,
    `INSERT INTO cfdi (company_id, uuid_fiscal, rfc_emisor, rfc_receptor, serie, folio,
                       fecha_emision, tipo_comprobante, moneda, subtotal, total, estado,
                       metodo_pago, xml_raw)
     VALUES ($1,$2,$3,'XAXX010101000','A',$4,'2026-09-01T10:00:00','I','MXN',1160,1160,'abierta',
             'PUE','{"_xml":"<x/>"}'::jsonb) RETURNING id`,
    [
      empresa,
      randomUUID(),
      empresa === B ? TRANSPORTES : FERRETERIA,
      `${1000 + linea}`,
    ],
  );
  await conciliarDeVerdad(empresa);
  const { id } = await una<{ id: string }>(
    ds,
    `SELECT id FROM decisiones WHERE movimiento_id = $1 AND estado = 'propuesta'`,
    [movimientoId],
  );
  return { id, movimientoId, cfdiId };
}

const rechazar = (id: string, token: string) =>
  request(entorno.app.getHttpServer())
    .post(`/conciliaciones/${id}/rechazar`)
    .set('Cookie', token)
    .send({ motivo: 'No corresponde' });

/** Una propuesta ya rechazada por quien tenga `token`. */
async function rechazada(empresa = A, token = tokenLuis) {
  const p = await propuesta(empresa);
  await rechazar(p.id, token).expect(200);
  return p;
}

const deshacer = (
  id: string,
  token = tokenLuis,
  cuerpo: object = { motivo: 'Me equivoqué' },
) =>
  request(entorno.app.getHttpServer())
    .post(`/conciliaciones/${id}/deshacer-rechazo`)
    .set('Cookie', token)
    .send(cuerpo);

const estadoDe = async (
  tabla: 'cfdi' | 'movimientos' | 'decisiones',
  id: string,
) =>
  (
    await una<{ estado: string }>(
      ds,
      `SELECT estado FROM ${tabla} WHERE id = $1`,
      [id],
    )
  ).estado;

const bitacora = (accion: string) =>
  filas<{
    user_id: string;
    entidad: string;
    entidad_id: string;
    datos: Record<string, unknown>;
  }>(
    ds,
    `SELECT user_id, entidad, entidad_id, datos FROM bitacora WHERE accion = $1`,
    [accion],
  );

const eventos = (decisionId: string) =>
  filas<{ evento: string; persona_id: string | null }>(
    ds,
    `SELECT evento, persona_id FROM evidencia_sombra WHERE decision_id = $1 ORDER BY created_at, id`,
    [decisionId],
  );

describe('el rechazo guarda quién y cuándo (S5)', () => {
  it('rechazar llena rechazada_por_id y rechazada_at', async () => {
    const p = await propuesta(A);

    await rechazar(p.id, tokenLuis).expect(200);

    const fila = await una<{ por: string; at: Date }>(
      ds,
      `SELECT rechazada_por_id AS por, rechazada_at AS at FROM decisiones WHERE id = $1`,
      [p.id],
    );
    expect(fila.por).toBe(entorno.persona(LUIS));
    expect(fila.at).toBeInstanceOf(Date);
  });
});

describe('POST /conciliaciones/:id/deshacer-rechazo', () => {
  it('quien rechazó la deshace: reabierta, bitácora con motivo, evento de sombra y no toca la factura ni el movimiento', async () => {
    const { id, cfdiId, movimientoId } = await rechazada(A, tokenLuis);

    const res = await deshacer(id, tokenLuis, {
      motivo: '  Me equivoqué  ',
    }).expect(200);

    expect(res.body).toEqual({
      id,
      estado: 'reabierta',
      movimientoId,
      cfdiIds: [cfdiId],
      motivo: 'Me equivoqué',
    });
    expect(await estadoDe('decisiones', id)).toBe('reabierta');
    expect(await estadoDe('cfdi', cfdiId)).toBe('abierta');
    expect(await estadoDe('movimientos', movimientoId)).toBe('abierto');
    const [auditoria, ...resto] = await bitacora('deshacer_rechazo');
    expect(resto).toHaveLength(0);
    expect(auditoria.user_id).toBe(entorno.persona(LUIS));
    expect(auditoria.entidad).toBe('decisiones');
    expect(auditoria.entidad_id).toBe(id);
    expect(auditoria.datos).toMatchObject({
      motivo: 'Me equivoqué',
      antes: { estado: 'rechazada' },
      despues: { estado: 'reabierta' },
      rechazadaPorId: entorno.persona(LUIS),
      movimientoId,
      cfdiIds: [cfdiId],
    });
    expect(await eventos(id)).toEqual([
      { evento: 'habria_cerrado', persona_id: null },
      { evento: 'rechazo', persona_id: entorno.persona(LUIS) },
      { evento: 'deshacer_rechazo', persona_id: entorno.persona(LUIS) },
    ]);
  });

  it('un admin deshace el rechazo de otra persona', async () => {
    const { id } = await rechazada(A, tokenLuis);

    await deshacer(id, tokenAna).expect(200);

    expect(await estadoDe('decisiones', id)).toBe('reabierta');
  });

  it('después de COMMIT el motor vuelve a proponer el par', async () => {
    const { id, movimientoId } = await rechazada(A, tokenLuis);
    jest.restoreAllMocks();
    const conciliar = jest.spyOn(
      entorno.app.get(ConciliacionService),
      'conciliar',
    );

    await deshacer(id, tokenLuis).expect(200);

    expect(conciliar).toHaveBeenCalledWith(A);
    const decisiones = await filas<{ id: string; estado: string }>(
      ds,
      `SELECT id, estado FROM decisiones WHERE movimiento_id = $1 ORDER BY estado`,
      [movimientoId],
    );
    expect(decisiones.map((d) => d.estado)).toEqual(['propuesta', 'reabierta']);
    expect(decisiones.find((d) => d.estado === 'propuesta')!.id).not.toBe(id);
  });

  it('quien no rechazó y no es admin recibe 403, queda acceso_denegado y no cambia nada', async () => {
    const { id } = await rechazada(A, tokenAna);

    await deshacer(id, tokenLuis).expect(403);

    expect(await estadoDe('decisiones', id)).toBe('rechazada');
    expect(await bitacora('deshacer_rechazo')).toHaveLength(0);
    expect(await bitacora('acceso_denegado')).toHaveLength(1);
    expect((await eventos(id)).map((e) => e.evento)).toEqual([
      'habria_cerrado',
      'rechazo',
    ]);
  });

  it('un auditor recibe 403 aunque hubiera rechazado', async () => {
    const { id } = await rechazada(A, tokenLuis);
    const cambiarRol = (rol: string) =>
      ds.query(
        `UPDATE user_company_roles SET rol = $3 WHERE user_id = $1 AND company_id = $2`,
        [entorno.persona(LUIS), A, rol],
      );
    await cambiarRol('auditor');
    try {
      await deshacer(id, await entorno.token(LUIS, FERRETERIA)).expect(403);
    } finally {
      await cambiarRol('contador');
    }

    expect(await estadoDe('decisiones', id)).toBe('rechazada');
  });

  it.each([{}, { motivo: '' }, { motivo: '   ' }, { motivo: 42 }])(
    'sin motivo válido (%j) responde 400 y no escribe nada',
    async (cuerpo) => {
      const { id } = await rechazada();

      await deshacer(id, tokenAna, cuerpo).expect(400);

      expect(await estadoDe('decisiones', id)).toBe('rechazada');
      expect(await bitacora('deshacer_rechazo')).toHaveLength(0);
    },
  );

  it('una decisión de otra empresa o inexistente responde 404', async () => {
    // Ana es admin en Ferretería, no en Transportes: la decisión ajena no se ve.
    const ajena = await propuesta(B);
    await ds.query(`UPDATE decisiones SET estado = 'rechazada' WHERE id = $1`, [
      ajena.id,
    ]);
    await deshacer(ajena.id, tokenAna).expect(404);
    await deshacer(randomUUID(), tokenAna).expect(404);

    expect(await estadoDe('decisiones', ajena.id)).toBe('rechazada');
  });

  it('una decisión que no está rechazada responde 409', async () => {
    const { id } = await propuesta(A);

    await deshacer(id, tokenAna).expect(409);

    expect(await estadoDe('decisiones', id)).toBe('propuesta');
    expect(await bitacora('deshacer_rechazo')).toHaveLength(0);
  });

  it('deshacer dos veces seguidas: la segunda responde 409 y queda una sola fila', async () => {
    const { id } = await rechazada();

    await deshacer(id, tokenAna).expect(200);
    await deshacer(id, tokenAna).expect(409);

    expect(await bitacora('deshacer_rechazo')).toHaveLength(1);
  });

  it('dos a la vez: una da 200, la otra 409, y queda una sola fila', async () => {
    const { id } = await rechazada();

    const resultados = await Promise.all([
      deshacer(id, tokenAna),
      deshacer(id, tokenAna),
    ]);

    expect(resultados.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await bitacora('deshacer_rechazo')).toHaveLength(1);
    expect(
      (await eventos(id)).filter((e) => e.evento === 'deshacer_rechazo'),
    ).toHaveLength(1);
  });
});

describe('GET /casos/:movimientoId con rechazos (S7, parte del servidor)', () => {
  const caso = (movimientoId: string, token: string) =>
    request(entorno.app.getHttpServer())
      .get(`/casos/${movimientoId}`)
      .set('Cookie', token);

  it('lista el rechazo con motivo, quién, cuándo y puedeDeshacer según rol y autoría', async () => {
    const { id, movimientoId, cfdiId } = await rechazada(A, tokenLuis);

    const deLuis = (await caso(movimientoId, tokenLuis).expect(200)).body;
    expect(deLuis.propuestas).toEqual([]);
    expect(deLuis.rechazadas).toHaveLength(1);
    expect(deLuis.rechazadas[0]).toMatchObject({
      conciliacionId: id,
      motivo: 'No corresponde',
      por: expect.any(String),
      puedeDeshacer: true,
    });
    expect(deLuis.rechazadas[0].cfdis.map((c: { id: string }) => c.id)).toEqual(
      [cfdiId],
    );
    expect(new Date(deLuis.rechazadas[0].fecha).toISOString()).toBe(
      deLuis.rechazadas[0].fecha,
    );

    // Un admin puede aunque no haya rechazado.
    const deAna = (await caso(movimientoId, tokenAna).expect(200)).body;
    expect(deAna.rechazadas[0].puedeDeshacer).toBe(true);
  });

  it('puedeDeshacer es false para quien tiene el rol pero no rechazó', async () => {
    const { movimientoId } = await rechazada(A, tokenAna);

    const deLuis = (await caso(movimientoId, tokenLuis).expect(200)).body;

    expect(deLuis.rechazadas[0].puedeDeshacer).toBe(false);
  });

  it('un rechazo deshecho ya no aparece y un caso sin rechazos devuelve lista vacía', async () => {
    const { id, movimientoId } = await rechazada(A, tokenLuis);
    await deshacer(id, tokenLuis).expect(200);

    const res = (await caso(movimientoId, tokenLuis).expect(200)).body;

    expect(res.rechazadas).toEqual([]);
  });
});

describe('la tasa de desacuerdo descuenta el rechazo deshecho (S6)', () => {
  it('un rechazo cuenta como desacuerdo y, al deshacerlo, sale de las tratadas y de los desacuerdos', async () => {
    const sombra = entorno.app.get(SombraService);
    const { id } = await rechazada(A, tokenLuis);
    expect(await sombra.tasaDesacuerdo(A)).toMatchObject({
      propuestas: 1,
      tratadas: 1,
      desacuerdos: 1,
    });

    await deshacer(id, tokenLuis).expect(200);

    expect(await sombra.tasaDesacuerdo(A)).toEqual({
      propuestas: 1,
      tratadas: 0,
      desacuerdos: 0,
      tasa: null,
    });
    // La función de plataforma (9.2) usa la misma regla.
    const [fila] = await ds.query<
      { propuestas: string; tratadas: string; desacuerdos: string }[]
    >(
      `SELECT propuestas, tratadas, desacuerdos FROM desacuerdo_por_empresa_y_banco()
        WHERE company_id = $1`,
      [A],
    );
    expect(fila).toEqual({ propuestas: '1', tratadas: '0', desacuerdos: '0' });
    // La historia completa queda: el rechazo y su deshacer siguen en la evidencia.
    expect((await eventos(id)).map((e) => e.evento)).toEqual([
      'habria_cerrado',
      'rechazo',
      'deshacer_rechazo',
    ]);
  });
});
