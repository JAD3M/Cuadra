import Decimal from 'decimal.js';
import { parsearMonto } from '@/shared/dinero';
import {
  etiquetaCfdi,
  type CfdiEtiquetable,
} from '@/features/bandeja/etiquetaCfdi';

/** Lo mínimo de una factura que la tarjeta de rechazos necesita. */
export interface CfdiRechazado extends CfdiEtiquetable {
  total: string;
  moneda: string;
}

/** «A-1044» o «B-0322 + B-0323»: una etiqueta por factura, en el orden del servidor. */
export function etiquetaFacturas(cfdis: readonly CfdiEtiquetable[]): string {
  return cfdis.map((cfdi) => etiquetaCfdi(cfdi)).join(' + ');
}

/**
 * Suma exacta (decimal, nunca flotante) de los totales de la propuesta
 * rechazada. Sin facturas, o con un total que no es un decimal válido, no hay
 * monto que mostrar: `null`. Una propuesta mezcla monedas solo si el servidor
 * lo permitió; en ese caso tampoco se suma.
 */
export function totalRechazado(
  cfdis: readonly CfdiRechazado[],
): { valor: string; moneda: string } | null {
  const primera = cfdis[0];
  if (primera === undefined) return null;
  if (cfdis.some((cfdi) => cfdi.moneda !== primera.moneda)) return null;
  let suma = new Decimal(0);
  for (const cfdi of cfdis) {
    const monto = parsearMonto(cfdi.total);
    if (monto === null) return null;
    suma = suma.plus(monto);
  }
  return { valor: suma.toFixed(), moneda: primera.moneda };
}
