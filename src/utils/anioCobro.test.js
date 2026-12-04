import { describe, it, expect } from 'vitest';
import { aniosConCobro, anioCobroActual, limiteMesDeudaDe, primerMesMensualidad, resumenMatricula, setValoresMatricula } from './anioCobro';
import { anioMasAntiguo, matriculasDeLineas, mesesANumeros } from './deudaFamilia';
import { tarifaPorDeportista } from './beca';

const marzo2027 = new Date(2027, 2, 10);

describe('año de cobro', () => {
  it('2026 es el primer año; en 2027 se cobran 2026 y 2027', () => {
    expect(anioCobroActual(new Date(2025, 5, 1))).toBe(2026);
    expect(aniosConCobro(marzo2027)).toEqual([2026, 2027]);
  });
  it('un año pasado vence completo; el año en curso hasta el mes anterior', () => {
    expect(limiteMesDeudaDe(2026, marzo2027)).toBe(12);
    expect(limiteMesDeudaDe(2027, marzo2027)).toBe(2);
  });
  it('desde 2027 enero es solo matrícula', () => {
    expect([primerMesMensualidad(2026), primerMesMensualidad(2027)]).toEqual([1, 2]);
  });
  it('las tarifas aceptan meses de cualquier año (AAAA-MM)', () => {
    expect(tarifaPorDeportista(1, false, '2027-03')).toBe(tarifaPorDeportista(1, false, 12));
  });
});

describe('matrícula', () => {
  const pagos = [
    { concepto_pago: 'Matrícula', rut_jugador: '11.111.111-1', meses_correspondientes: 'ene-2027', monto_total_pagado: 10000, estado_pago: 'aprobado' },
    { concepto_pago: 'Mensualidad', rut_jugador: '11.111.111-1', meses_correspondientes: 'ene-2027', monto_total_pagado: 30000, estado_pago: 'aprobado' },
  ];
  it('sin valor definido no se cobra', () => {
    setValoresMatricula({});
    expect(resumenMatricula({ pagos, rutJugador: '11111111-1', anio: 2027, hoy: marzo2027 })).toBeNull();
  });
  it('suma solo pagos de matrícula de ese año y vence al terminar enero', () => {
    setValoresMatricula({ 2027: 40000 });
    const r = resumenMatricula({ pagos, rutJugador: '11111111-1', anio: 2027, hoy: marzo2027 });
    expect(r).toMatchObject({ abonado: 10000, faltante: 30000, completo: false, vencida: true });
    expect(resumenMatricula({ pagos, rutJugador: '11111111-1', anio: 2027, hoy: new Date(2027, 0, 15) }).vencida).toBe(false);
    expect(resumenMatricula({ pagos, rutJugador: '11111111-1', anio: 2026, hoy: marzo2027 })).toBeNull();
    expect(resumenMatricula({ pagos, rutJugador: '11111111-1', anio: 2027, anioIngreso: 2028, hoy: marzo2027 })).toBeNull();
  });
});

describe('etiquetas de meses adeudados', () => {
  // ANIO_COBRO es el año real al correr el test: las etiquetas sin año son de ese año.
  const anio = anioCobroActual();
  const lineas = [{ tipo: 'pupilo', rut: '1-9', meses: ['Nov 2025', 'Dic 2025', 'Feb', `Matrícula ${anio}`] }];
  it('separa meses por año y detecta la matrícula', () => {
    expect(mesesANumeros(lineas[0].meses, 2025)).toEqual([11, 12]);
    expect(mesesANumeros(lineas[0].meses)).toEqual([2]);
    expect(anioMasAntiguo(lineas)).toBe(2025);
    expect(matriculasDeLineas(lineas)).toEqual(['1-9']);
  });
});
