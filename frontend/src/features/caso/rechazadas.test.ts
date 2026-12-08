import { describe, expect, it } from 'vitest';
import { etiquetaFacturas, totalRechazado } from './rechazadas';

const cfdi = (folio: string, total: string, moneda = 'MXN') => ({
  uuidFiscal: 'A1B2C3D4-0000-4000-8000-000000000001',
  serie: 'B',
  folio,
  total,
  moneda,
});

describe('etiquetaFacturas', () => {
  it('una factura: su serie-folio', () => {
    expect(etiquetaFacturas([cfdi('0322', '1.00')])).toBe('B-0322');
  });
  it('un grupo: las etiquetas unidas, en el orden del servidor', () => {
    expect(etiquetaFacturas([cfdi('0322', '1.00'), cfdi('0323', '1.00')])).toBe(
      'B-0322 + B-0323',
    );
  });
});

describe('totalRechazado', () => {
  it('suma exacta en decimal: nunca flotante', () => {
    // 0.1 + 0.2 en flotante da 0.30000000000000004.
    expect(totalRechazado([cfdi('1', '0.1000'), cfdi('2', '0.2000')])).toEqual({
      valor: '0.3',
      moneda: 'MXN',
    });
    expect(
      totalRechazado([cfdi('1', '9280.0000'), cfdi('2', '9280.4000')]),
    ).toEqual({ valor: '18560.4', moneda: 'MXN' });
  });
  it('sin facturas no hay monto', () => {
    expect(totalRechazado([])).toBeNull();
  });
  it('un total inválido o monedas mezcladas no se suman', () => {
    expect(totalRechazado([cfdi('1', 'abc')])).toBeNull();
    expect(
      totalRechazado([cfdi('1', '1.00'), cfdi('2', '1.00', 'USD')]),
    ).toBeNull();
  });
});
