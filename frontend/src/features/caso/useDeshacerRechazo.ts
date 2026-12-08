import { api } from '@/shared/api';
import {
  respuestaDeshacerRechazo,
  type RespuestaDeshacerRechazo,
} from '@/shared/api/contratos';
import { useMutacionDescarte } from './useDescartarMovimiento';

export interface PeticionDeshacerRechazo {
  /** Id de la decisión rechazada que se reabre. */
  conciliacionId: string;
  /** Texto ya validado; se recorta antes de enviarlo. */
  motivo: string;
}

/**
 * Deshace un rechazo con su motivo (obligatorio): la propuesta se reabre y el
 * motor puede volver a evaluarla. Mismas guardas que reabrir (un vuelo, época,
 * sin actualización optimista); al terminar se vuelven a pedir el caso, su
 * historial y la bandeja.
 */
export function useDeshacerRechazo() {
  const { lanzar, ...mutacion } = useMutacionDescarte<
    PeticionDeshacerRechazo,
    RespuestaDeshacerRechazo
  >(({ conciliacionId, motivo }) =>
    api.fetch(
      `/conciliaciones/${encodeURIComponent(conciliacionId)}/deshacer-rechazo`,
      {
        method: 'POST',
        body: { motivo: motivo.trim() },
        schema: respuestaDeshacerRechazo,
      },
    ),
  );
  return { ...mutacion, deshacerRechazo: lanzar };
}
