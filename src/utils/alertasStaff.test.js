import { describe, expect, it } from 'vitest';
import { alertasDeportista, diasParaCumple, tieneAlergias } from './alertasStaff';

const hoy = new Date(2026, 11, 17); // 17-12-2026

describe('alertasStaff', () => {
  it('cuenta días al cumpleaños, pasando al año siguiente', () => {
    expect(diasParaCumple('2013-12-17', hoy)).toBe(0);
    expect(diasParaCumple('2013-12-20', hoy)).toBe(3);
    expect(diasParaCumple('2013-01-02', hoy)).toBe(16);
    expect(diasParaCumple('', hoy)).toBeNull();
  });

  it('reconoce "ninguna" como sin alergias', () => {
    expect(tieneAlergias('NINGUNA')).toBe(false);
    expect(tieneAlergias('no')).toBe(false);
    expect(tieneAlergias('')).toBe(false);
    expect(tieneAlergias('Penicilina')).toBe(true);
  });

  it('junta faltas, ficha incompleta y cumpleaños', () => {
    const completa = { rut_apoderado: '1-9', num_emergencia: '912345678', fecha_nacimiento: '2013-06-01' };
    expect(alertasDeportista(completa, 2, hoy)).toEqual([]);
    expect(alertasDeportista({ fecha_nacimiento: '2013-12-18' }, 3, hoy).map((a) => a.texto)).toEqual([
      '3 faltas seguidas', 'Falta apoderado, contacto de emergencia', 'Cumple en 1 día',
    ]);
  });
});
