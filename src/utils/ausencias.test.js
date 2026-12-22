import { describe, it, expect } from 'vitest';
import { ausenciaVigente, estadoAusencia, pendientesLesion, progresoAusencia } from './ausencias';

const vacaciones = { tipo: 'vacaciones', fecha_inicio: '2026-12-20', fecha_fin: '2026-12-31', documentos: [] };
const lesion = { tipo: 'lesion', fecha_inicio: '2026-12-10', fecha_fin: '2026-12-20', confirmada_vuelta: false, documentos: [] };
const conDocs = (a, ...clases) => ({ ...a, documentos: clases.map((clase, i) => ({ id: i + 1, clase })) });

describe('ausenciaVigente', () => {
  it('vacaciones y licencia: solo dentro del período', () => {
    expect(ausenciaVigente(vacaciones, '2026-12-19')).toBe(false);
    expect(ausenciaVigente(vacaciones, '2026-12-20')).toBe(true);
    expect(ausenciaVigente(vacaciones, '2026-12-31')).toBe(true);
    expect(ausenciaVigente(vacaciones, '2027-01-01')).toBe(false);
  });

  it('lesión: sigue vigente después del reposo hasta que confirman el alta', () => {
    expect(ausenciaVigente(lesion, '2026-12-09')).toBe(false);
    expect(ausenciaVigente(lesion, '2027-02-01')).toBe(true);
    expect(ausenciaVigente({ ...lesion, confirmada_vuelta: true }, '2026-12-15')).toBe(false);
  });

  it('las antiguas sin tipo vencen por fecha aunque no se confirmen', () => {
    const antigua = { tipo: null, fecha_inicio: '2026-07-01', fecha_fin: '2026-07-10', confirmada_vuelta: false };
    expect(ausenciaVigente(antigua, '2026-07-05')).toBe(true);
    expect(ausenciaVigente(antigua, '2026-07-11')).toBe(false);
  });
});

describe('estado y pendientes de una lesión', () => {
  it('pide certificado, indicaciones (texto o archivo) y alta, en ese orden', () => {
    expect(pendientesLesion(lesion)).toEqual(['certificado', 'indicaciones', 'alta']);
    expect(pendientesLesion({ ...conDocs(lesion, 'certificado'), indicaciones: 'Sin saltos' })).toEqual(['alta']);
    expect(pendientesLesion(conDocs(lesion, 'certificado', 'indicaciones', 'alta'))).toEqual([]);
    expect(pendientesLesion(vacaciones)).toEqual([]);
  });

  it('muestra lo que toca hacer: certificado, esperar el alta o confirmarla', () => {
    expect(estadoAusencia(lesion, '2026-12-12')).toBe('falta el certificado');
    expect(estadoAusencia(conDocs(lesion, 'certificado'), '2026-12-12')).toBe('día 3 de 11');
    expect(estadoAusencia(conDocs(lesion, 'certificado'), '2026-12-25')).toBe('esperando el alta');
    expect(estadoAusencia(conDocs(lesion, 'certificado', 'alta'), '2026-12-25')).toBe('alta subida, falta confirmarla');
    expect(estadoAusencia(vacaciones, '2026-12-22')).toBe('día 3 de 12');
  });

  it('el progreso no pasa del total', () => {
    expect(progresoAusencia(lesion, '2027-01-30')).toEqual({ total: 11, transcurridos: 11 });
  });
});
