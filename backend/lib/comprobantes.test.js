import { describe, expect, it } from 'vitest';
import { prepararComprobantes, avisoValidacion, esPagoMigrado, conservarMarcaMigrado } from './comprobantes';

const propio = (n = 1) => `/api/logo-assets/file/comprobante-99700008-0-1b2c3d4e-0000-4000-8000-00000000000${n}.png`;

describe('prepararComprobantes', () => {
  it('acepta un comprobante propio sin adicionales', () => {
    expect(prepararComprobantes({ principal: propio(), exigirPropio: true })).toEqual({ adicionales: [] });
  });

  it('acepta varios comprobantes propios de una misma cuenta', () => {
    expect(prepararComprobantes({ principal: propio(1), adicionales: [propio(2), propio(3)], exigirPropio: true }))
      .toEqual({ adicionales: [propio(2), propio(3)] });
  });

  it('la familia no puede adjuntar enlaces externos ni base64', () => {
    for (const principal of ['https://evil.example/x.png', 'data:application/pdf;base64,AAAA', '/api/logo-assets/file/logo-club.png', '/api/logo-assets/file/comprobante-x/../secreto']) {
      expect(prepararComprobantes({ principal, exigirPropio: true }).error).toBeTruthy();
    }
    expect(prepararComprobantes({ principal: propio(), adicionales: ['https://evil.example/x.png'], exigirPropio: true }).error).toBeTruthy();
  });

  it('Tesorería puede registrar un pago con enlace de planilla, pero los adicionales siempre son propios', () => {
    expect(prepararComprobantes({ principal: 'https://drive.google.com/file/d/abc', exigirPropio: false })).toEqual({ adicionales: [] });
    expect(prepararComprobantes({ principal: propio(), adicionales: ['https://drive.google.com/x'], exigirPropio: false }).error).toBeTruthy();
  });

  it('rechaza listas mal formadas, demasiado largas o sin comprobante principal', () => {
    expect(prepararComprobantes({ principal: propio(), adicionales: propio(2), exigirPropio: true }).error).toBeTruthy();
    expect(prepararComprobantes({ principal: propio(), adicionales: [1, 2, 3, 4, 5, 6].map(propio), exigirPropio: true }).error).toMatch(/hasta 6/);
    expect(prepararComprobantes({ principal: '', adicionales: [propio(2)], exigirPropio: true }).error).toBeTruthy();
  });
});

describe('avisoValidacion', () => {
  const pago = (concepto, mes, monto) => ({ concepto_pago: concepto, meses_correspondientes: mes, monto_total_pagado: monto });

  it('un pago: mismo texto de siempre', () => {
    expect(avisoValidacion([pago('Mensualidad', 'ene-2026', 30000)], 'aprobado')).toEqual({
      titulo: 'Pago aprobado',
      cuerpo: 'Se registró y aprobó tu pago: Mensualidad: ene-2026 · $30.000.',
    });
  });

  it('varios pagos: un solo aviso con el total y los meses sin repetir', () => {
    const aviso = avisoValidacion([
      pago('Mensualidad', 'ene-2026', 12000), pago('Mensualidad', 'ene-2026', 12000), pago('Mensualidad Socio', 'ene-2026', 21495),
    ], 'aprobado');
    expect(aviso.titulo).toBe('Pagos aprobados');
    expect(aviso.cuerpo).toBe('Se registraron y aprobaron 3 pagos por $45.495: Mensualidad: ene-2026 · Mensualidad Socio: ene-2026.');
  });

  it('rechazo de varios pagos y tope de largo', () => {
    const muchos = Array.from({ length: 60 }, (_, i) => pago(`Concepto ${i}`, `mes-${i}`, 1000));
    const aviso = avisoValidacion(muchos, 'rechazado');
    expect(aviso.titulo).toBe('Pagos rechazados');
    expect(aviso.cuerpo.startsWith('Se rechazaron 60 pagos por $60.000: ')).toBe(true);
    expect(aviso.cuerpo.length).toBeLessThanOrEqual(500);
  });
});

describe('esPagoMigrado', () => {
  it('reconoce los registros antiguos por la nota de la migración', () => {
    expect(esPagoMigrado({ notas_tesoreria: 'Migrado desde HOJA | Legacy ID: 12' })).toBe(true);
    expect(esPagoMigrado({ notas_tesoreria: 'Legacy ID: 7' })).toBe(true);
    expect(esPagoMigrado({ notas_tesoreria: 'Transferencia del 3 de marzo' })).toBe(false);
    expect(esPagoMigrado({ notas_tesoreria: null })).toBe(false);
  });
});

describe('conservarMarcaMigrado', () => {
  const migrada = 'Migrado desde HOJA | Legacy ID: 12 | Pagó en efectivo';

  it('si al editar se borra la marca, vuelve adelante y se queda lo que escribió Tesorería', () => {
    expect(conservarMarcaMigrado(migrada, 'Revisado con la planilla')).toBe('Migrado desde HOJA | Legacy ID: 12 | Revisado con la planilla');
    expect(conservarMarcaMigrado(migrada, '')).toBe('Migrado desde HOJA | Legacy ID: 12');
    expect(conservarMarcaMigrado('Legacy ID: 7', undefined)).toBe('Legacy ID: 7');
  });

  it('no toca la nota si conserva la marca o si el pago no es migrado', () => {
    expect(conservarMarcaMigrado(migrada, 'Legacy ID: 12 | nota nueva')).toBe('Legacy ID: 12 | nota nueva');
    expect(conservarMarcaMigrado('Transferencia', 'Otra nota')).toBe('Otra nota');
    expect(conservarMarcaMigrado(undefined, null)).toBe(null);
  });
});
