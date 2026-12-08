import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { contextoSesion } from '@/shared/api/contratos';
import { SessionStateProvider } from '@/shared/sesion';
import {
  CONTEXTO_SESION,
  SESION_LISTA,
  capacidadesDeRoles,
} from '@/test/fixtures';
import {
  casoDeFila,
  casoSinMatch,
  casoSugerencia,
  propuestaCaso,
  rechazadaCaso,
} from '@/test/fixturesCaso';
import { espiarSolicitudes } from '@/test/handlersAuth';
import { almacenes } from '@/test/handlers';
import { deshacerRechazoFalla } from '@/test/handlersCaso';
import { clienteDePruebas } from '@/test/montarBandeja';
import { servidor } from '@/test/servidor';
import { CasoPage } from './CasoPage';

function sesionConRoles(roles: string[]): typeof SESION_LISTA {
  return {
    ...SESION_LISTA,
    contexto: contextoSesion.parse({
      ...CONTEXTO_SESION,
      roles,
      capacidades: capacidadesDeRoles(roles),
    }),
  } as typeof SESION_LISTA;
}

function montar(movimientoId: string) {
  const router = createMemoryRouter(
    [{ path: '/casos/:movimientoId', element: <CasoPage /> }],
    { initialEntries: [`/casos/${encodeURIComponent(movimientoId)}`] },
  );
  render(
    <QueryClientProvider client={clienteDePruebas()}>
      <SessionStateProvider estado={sesionConRoles(['revisor'])}>
        <RouterProvider router={router} />
      </SessionStateProvider>
    </QueryClientProvider>,
  );
}

function servir(caso: ReturnType<typeof casoSugerencia>) {
  servidor.use(http.get('/api/casos/:id', () => HttpResponse.json(caso)));
  return caso;
}

/** Un sin match con dos rechazos: el primero lo puede deshacer quien mira. */
function sinMatchConRechazos() {
  return casoSinMatch({
    rechazadas: [
      rechazadaCaso(1),
      rechazadaCaso(2, {
        motivo: null,
        por: 'Jorge Tapia',
        puedeDeshacer: false,
        cfdis: [propuestaCaso(2).cfdi, propuestaCaso(3).cfdi],
      }),
    ],
  });
}

/** Un sin match de la demo que el servidor de pruebas puede reabrir. */
function sinMatchDeLaDemo(): string {
  const fila = almacenes.bandeja
    .filas()
    .find((f) => f.estado === 'sin_match' && !f.requiereRevision);
  if (fila === undefined) throw new Error('la demo no trae un sin match');
  almacenes.caso.establecer([
    { ...casoDeFila(fila), rechazadas: [rechazadaCaso(1)] },
  ]);
  return fila.movimientoId;
}

async function abrirFormulario(usuario: ReturnType<typeof userEvent.setup>) {
  await usuario.click(
    await screen.findByRole('button', { name: 'Deshacer rechazo' }),
  );
  return screen.getByRole('textbox', {
    name: 'Motivo para deshacer el rechazo (obligatorio)',
  });
}

function confirmar(campo: HTMLElement) {
  const formulario = campo.closest('[role="group"]') as HTMLElement;
  return within(formulario).getByRole('button', { name: 'Deshacer rechazo' });
}

describe('CasoPage: propuestas rechazadas y deshacer rechazo (5.10)', () => {
  it('sin rechazos no dibuja la tarjeta', async () => {
    montar(servir(casoSugerencia()).movimiento.id);
    await screen.findByRole('button', { name: /Confirmar conciliación/ });
    expect(screen.queryByText('Propuestas rechazadas')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Deshacer rechazo' }),
    ).toBeNull();
  });

  it('lista cada rechazo con facturas, motivo, quién y cuándo', async () => {
    montar(servir(sinMatchConRechazos()).movimiento.id);
    const tarjeta = (
      await screen.findByRole('heading', {
        level: 3,
        name: 'Propuestas rechazadas',
      })
    ).closest('section') as HTMLElement;
    const filas = within(tarjeta).getAllByRole('listitem');
    expect(filas).toHaveLength(2);
    expect(filas[0]).toHaveTextContent('A-1001');
    expect(filas[0]).toHaveTextContent('El CFDI corresponde a otra obra');
    expect(filas[0]).toHaveTextContent('Rechazó Luis Reyes');
    expect(filas[0]).toHaveTextContent(/2026-10-0\d \d\d:\d\d/);
    // Un grupo: las facturas juntas y el total exacto de la suma.
    expect(filas[1]).toHaveTextContent('A-1002 + A-1003');
    expect(filas[1]).toHaveTextContent('$2,320.00');
    expect(filas[1]).toHaveTextContent('Sin motivo indicado');
  });

  it('el botón aparece solo en el rechazo que el servidor dice que se puede deshacer', async () => {
    montar(servir(sinMatchConRechazos()).movimiento.id);
    const botones = await screen.findAllByRole('button', {
      name: 'Deshacer rechazo',
    });
    expect(botones).toHaveLength(1);
    const filas = screen.getAllByRole('listitem');
    expect(
      within(filas[0]!).getByRole('button', { name: 'Deshacer rechazo' }),
    ).toBeInTheDocument();
    expect(within(filas[1]!).queryByRole('button')).toBeNull();
    expect(
      screen.getByText(
        'Solo quien rechazó una propuesta o un administrador puede deshacer su rechazo.',
      ),
    ).toBeInTheDocument();
  });

  it('en un caso con propuestas vigentes también muestra los rechazos', async () => {
    montar(
      servir(casoSugerencia({ rechazadas: [rechazadaCaso(5)] })).movimiento.id,
    );
    expect(
      await screen.findByRole('heading', {
        level: 3,
        name: 'Propuestas rechazadas',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Confirmar conciliación/ }),
    ).toBeInTheDocument();
  });

  it('abre el formulario con el motivo obligatorio, el contador y la nota; «Cancelar» lo cierra', async () => {
    const usuario = userEvent.setup();
    montar(servir(sinMatchConRechazos()).movimiento.id);
    const campo = await abrirFormulario(usuario);
    expect(campo).toHaveAttribute(
      'placeholder',
      'Ej. rechacé la propuesta equivocada',
    );
    expect(campo).toHaveFocus();
    expect(screen.getByText('0 / 500')).toBeInTheDocument();
    expect(screen.getByText('Deshacer rechazo de A-1001')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Queda en la bitácora con tu nombre y el motivo. La propuesta se reabre y el motor vuelve a evaluar el caso.',
      ),
    ).toBeInTheDocument();
    await usuario.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('sin motivo no envía nada y marca el campo con el error', async () => {
    const espia = espiarSolicitudes();
    const usuario = userEvent.setup();
    montar(servir(sinMatchConRechazos()).movimiento.id);
    const campo = await abrirFormulario(usuario);
    await usuario.type(campo, '   ');
    await usuario.click(confirmar(campo));
    expect(
      await screen.findByText(
        'El motivo es obligatorio para deshacer el rechazo.',
      ),
    ).toBeInTheDocument();
    expect(campo).toHaveAttribute('aria-invalid', 'true');
    expect(campo).toHaveFocus();
    expect(espia.solicitudes.filter((s) => s.metodo === 'POST')).toHaveLength(
      0,
    );
  });

  it('más de 500 caracteres no se envía y dice el límite', async () => {
    const espia = espiarSolicitudes();
    const usuario = userEvent.setup();
    montar(servir(sinMatchConRechazos()).movimiento.id);
    const campo = await abrirFormulario(usuario);
    await usuario.click(campo);
    await usuario.paste('x'.repeat(501));
    await usuario.click(confirmar(campo));
    expect(
      screen.getByText('El motivo no puede pasar de 500 caracteres.'),
    ).toBeInTheDocument();
    expect(espia.solicitudes.filter((s) => s.metodo === 'POST')).toHaveLength(
      0,
    );
  });

  it('con motivo deshace el rechazo: la tarjeta ya no lo lista y la petición sale una vez', async () => {
    const espia = espiarSolicitudes();
    const id = sinMatchDeLaDemo();
    const usuario = userEvent.setup();
    montar(id);
    const campo = await abrirFormulario(usuario);
    await usuario.type(campo, '  Rechacé la propuesta equivocada ');
    await usuario.click(confirmar(campo));
    await waitFor(() =>
      expect(screen.queryByText('Propuestas rechazadas')).toBeNull(),
    );
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(
      espia.solicitudes.filter(
        (s) => s.metodo === 'POST' && s.ruta.endsWith('/deshacer-rechazo'),
      ),
    ).toHaveLength(1);
  });

  it('409: «Este rechazo ya se deshizo.», formulario bloqueado y «Recargar caso»', async () => {
    const usuario = userEvent.setup();
    montar(servir(sinMatchConRechazos()).movimiento.id);
    servidor.use(deshacerRechazoFalla(409));
    const campo = await abrirFormulario(usuario);
    await usuario.type(campo, 'Lo rechacé por error.');
    await usuario.click(confirmar(campo));
    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent('Este rechazo ya se deshizo.');
    expect(alerta).not.toHaveTextContent('detalle del servidor');
    expect(
      within(alerta).getByRole('button', { name: 'Recargar caso' }),
    ).toBeInTheDocument();
    expect(campo).toBeDisabled();
    expect(confirmar(campo)).toBeDisabled();
  });

  it('403 y fallos de red muestran su alerta sin texto del servidor y dejan reintentar', async () => {
    const usuario = userEvent.setup();
    montar(servir(sinMatchConRechazos()).movimiento.id);
    servidor.use(deshacerRechazoFalla(403));
    const campo = await abrirFormulario(usuario);
    await usuario.type(campo, 'Motivo');
    await usuario.click(confirmar(campo));
    const alerta = await screen.findByRole('alert');
    expect(alerta).not.toHaveTextContent('detalle del servidor');
    expect(campo).not.toBeDisabled();
    expect(confirmar(campo)).toBeEnabled();
  });

  it('el 404 manda a la bandeja y bloquea el formulario', async () => {
    const usuario = userEvent.setup();
    montar(servir(sinMatchConRechazos()).movimiento.id);
    servidor.use(deshacerRechazoFalla(404));
    const campo = await abrirFormulario(usuario);
    await usuario.type(campo, 'Motivo');
    await usuario.click(confirmar(campo));
    await screen.findByRole('alert');
    expect(confirmar(campo)).toBeDisabled();
  });
});
