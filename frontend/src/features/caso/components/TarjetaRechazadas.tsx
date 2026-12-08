import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/shared/ui/Button';
import { Monto } from '@/shared/ui/Monto';
import { excedeLimite, motivoParaEnvio } from '@/features/caso/motivo';
import { formatearInstante } from '@/features/caso/fecha';
import {
  etiquetaFacturas,
  totalRechazado,
  type CfdiRechazado,
} from '@/features/caso/rechazadas';
import { RECHAZADAS } from '@/features/caso/textos';
import comunes from './bloques.module.css';
import { CampoMotivo } from './CampoMotivo';
import estilos from './TarjetaRechazadas.module.css';

/** Lo que la tarjeta necesita de un rechazo; el del contrato la cumple. */
export interface RechazoMostrado {
  conciliacionId: string;
  motivo: string | null;
  por: string | null;
  /** Instante ISO del rechazo. */
  fecha: string | null;
  cfdis: readonly (CfdiRechazado & { id: string })[];
  /** Lo decide el servidor: admin o quien rechazó, con rol que tenga el permiso. */
  puedeDeshacer: boolean;
}

export interface TarjetaRechazadasProps {
  rechazos: readonly RechazoMostrado[];
  /** El deshacer viaja al servidor. */
  enviando: boolean;
  /** Bloquea el formulario sin estar enviando (409, 404, caso desactualizado). */
  deshabilitado?: boolean;
  /** Alerta del fallo, dentro del formulario y antes de los botones. */
  alerta?: ReactNode;
  /** Motivo ya recortado y no vacío. */
  onDeshacer: (conciliacionId: string, motivo: string) => void;
  /** El formulario se abrió, se cerró o el motivo cambió: limpia el error. */
  onCambio?: () => void;
}

/**
 * Propuestas rechazadas del caso (5.10): facturas, motivo, quién y cuándo.
 * «Deshacer rechazo» aparece solo si el servidor dice que quien mira puede
 * (`puedeDeshacer`); los demás ven el rechazo sin botón. Sin rechazos no se
 * dibuja nada. Valida en el navegador por comodidad (vacío o más de 500); el
 * servidor decide siempre.
 */
export function TarjetaRechazadas({
  rechazos,
  enviando,
  deshabilitado = false,
  alerta,
  onDeshacer,
  onCambio,
}: TarjetaRechazadasProps) {
  const titulo = useId();
  const [abiertoId, setAbiertoId] = useState<string | null>(null);
  if (rechazos.length === 0) return null;
  const abierto = rechazos.find((r) => r.conciliacionId === abiertoId);

  return (
    <section className={comunes.tarjeta} aria-labelledby={titulo}>
      <h3 id={titulo} className={comunes.rotulo}>
        {RECHAZADAS.titulo}
      </h3>
      <ul className={estilos.lista}>
        {rechazos.map((r) => {
          const total = totalRechazado(r.cfdis);
          return (
            <li key={r.conciliacionId} className={estilos.fila}>
              <div className={estilos.cabecera}>
                <span className={estilos.facturas}>
                  {etiquetaFacturas(r.cfdis)}
                </span>
                {total === null ? null : (
                  <span className={estilos.total}>
                    <Monto valor={total.valor} codigoMoneda={total.moneda} />
                  </span>
                )}
              </div>
              {r.motivo === null || r.motivo.trim() === '' ? (
                <span className={`${estilos.motivo} ${estilos.sinMotivo}`}>
                  {RECHAZADAS.sinMotivo}
                </span>
              ) : (
                <span className={estilos.motivo}>{r.motivo}</span>
              )}
              <span className={estilos.autor}>
                {RECHAZADAS.rechazo}{' '}
                <strong>{r.por ?? RECHAZADAS.sinDato}</strong>
                {' · '}
                <span className={estilos.fecha}>
                  {r.fecha === null
                    ? RECHAZADAS.sinDato
                    : formatearInstante(r.fecha)}
                </span>
              </span>
              {r.puedeDeshacer ? (
                <div>
                  <Button
                    variante="secundario"
                    aria-expanded={abiertoId === r.conciliacionId}
                    disabled={enviando}
                    onClick={() => {
                      setAbiertoId(r.conciliacionId);
                      onCambio?.();
                    }}
                  >
                    {RECHAZADAS.accion}
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {abierto === undefined ? null : (
        <FormularioDeshacer
          key={abierto.conciliacionId}
          rechazo={abierto}
          enviando={enviando}
          deshabilitado={deshabilitado}
          alerta={alerta}
          onDeshacer={(motivo) => onDeshacer(abierto.conciliacionId, motivo)}
          onCancelar={() => {
            setAbiertoId(null);
            onCambio?.();
          }}
          onCambio={onCambio}
        />
      )}
      <span className={estilos.nota}>{RECHAZADAS.quienPuede}</span>
    </section>
  );
}

interface FormularioDeshacerProps {
  rechazo: RechazoMostrado;
  enviando: boolean;
  deshabilitado: boolean;
  alerta?: ReactNode;
  onDeshacer: (motivo: string) => void;
  onCancelar: () => void;
  onCambio?: () => void;
}

/** Motivo obligatorio para deshacer un rechazo; su estado vive solo mientras está abierto. */
function FormularioDeshacer({
  rechazo,
  enviando,
  deshabilitado,
  alerta,
  onDeshacer,
  onCancelar,
  onCambio,
}: FormularioDeshacerProps) {
  const [motivo, setMotivo] = useState('');
  const [intentado, setIntentado] = useState(false);
  const titulo = useId();
  const campo = useRef<HTMLTextAreaElement>(null);
  const excede = excedeLimite(motivo);
  const vacio = intentado && motivoParaEnvio(motivo) === undefined;
  const bloqueado = enviando || deshabilitado;

  // Al abrir, el foco va al campo del motivo.
  useEffect(() => {
    campo.current?.focus();
  }, []);

  function deshacer() {
    const texto = motivoParaEnvio(motivo);
    if (texto === undefined || excede) {
      // Nada se envía: el error queda a la vista y el foco vuelve al campo.
      setIntentado(true);
      campo.current?.focus();
      return;
    }
    onDeshacer(texto);
  }

  return (
    <div className={estilos.formulario} role="group" aria-labelledby={titulo}>
      <h4 id={titulo} className={estilos.rotuloFormulario}>
        {RECHAZADAS.tituloFormulario(etiquetaFacturas(rechazo.cfdis))}
      </h4>
      <CampoMotivo
        valor={motivo}
        onCambio={(texto) => {
          setMotivo(texto);
          onCambio?.();
        }}
        invalido={vacio || excede}
        deshabilitado={bloqueado}
        campoRef={campo}
        etiqueta={RECHAZADAS.motivoEtiqueta}
        ejemplo={RECHAZADAS.motivoEjemplo}
        mensajeError={
          excede ? RECHAZADAS.motivoLargo : RECHAZADAS.motivoObligatorio
        }
        anunciarError
      />
      {enviando ? (
        <span role="status" className="solo-lectores">
          {RECHAZADAS.enviando}
        </span>
      ) : null}
      {alerta}
      <div className={estilos.acciones}>
        <Button
          tono="sin_match"
          className={estilos.accion}
          disabled={bloqueado}
          onClick={deshacer}
        >
          {enviando ? RECHAZADAS.deshaciendo : RECHAZADAS.confirmar}
        </Button>
        <Button
          variante="secundario"
          className={estilos.accion}
          disabled={enviando}
          onClick={onCancelar}
        >
          {RECHAZADAS.cancelar}
        </Button>
      </div>
      <span className={estilos.nota}>{RECHAZADAS.nota}</span>
    </div>
  );
}
