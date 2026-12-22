import { describe, it, expect } from 'vitest';
const { prepararAusencia, documentosPermitidos } = require('./ausencias');

const base = { fecha_inicio: '2026-12-20', fecha_fin: '2027-01-05' };

describe('prepararAusencia', () => {
  it('exige elegir el tipo (un cliente antiguo manda solo motivo)', () => {
    expect(prepararAusencia({ ...base, motivo: 'Viaje' }).error).toMatch(/tipo de ausencia/);
  });

  it('vacaciones: período obligatorio y motivo legible con el comentario', () => {
    expect(prepararAusencia({ tipo: 'vacaciones', fecha_inicio: '2026-12-20' }).error).toMatch(/período/);
    const { datos } = prepararAusencia({ ...base, tipo: 'vacaciones', comentario: '  Viaje al sur  ' });
    expect(datos).toMatchObject({ tipo: 'vacaciones', motivo: 'Vacaciones: Viaje al sur', tipo_licencia: null, indicaciones: null });
  });

  it('rechaza fechas inválidas o al revés', () => {
    expect(prepararAusencia({ tipo: 'vacaciones', fecha_inicio: '2026-13-40', fecha_fin: '2027-01-05' }).error).toMatch(/período/);
    expect(prepararAusencia({ tipo: 'vacaciones', fecha_inicio: '2027-01-05', fecha_fin: '2026-12-20' }).error).toMatch(/anterior/);
  });

  it('licencia: el tipo de licencia es obligatorio y de la lista', () => {
    expect(prepararAusencia({ ...base, tipo: 'licencia' }).error).toMatch(/tipo de licencia/);
    expect(prepararAusencia({ ...base, tipo: 'licencia', tipo_licencia: 'Inventada' }).error).toMatch(/tipo de licencia/);
    const { datos } = prepararAusencia({ ...base, tipo: 'licencia', tipo_licencia: 'Enfermedad común' });
    expect(datos).toMatchObject({ tipo: 'licencia', tipo_licencia: 'Enfermedad común', motivo: 'Licencia médica (Enfermedad común)' });
  });

  it('lesión: guarda las indicaciones; en otros tipos se ignoran', () => {
    const lesion = prepararAusencia({ ...base, tipo: 'lesion', indicaciones: 'Sin saltos 3 semanas' }).datos;
    expect(lesion).toMatchObject({ tipo: 'lesion', motivo: 'Lesión deportiva', indicaciones: 'Sin saltos 3 semanas' });
    expect(prepararAusencia({ ...base, tipo: 'lesion' }).datos.indicaciones).toBeNull();
    expect(prepararAusencia({ ...base, tipo: 'vacaciones', indicaciones: 'x' }).datos.indicaciones).toBeNull();
  });
});

describe('documentosPermitidos', () => {
  it('lesión lleva certificado, indicaciones y alta; licencia su licencia; vacaciones nada', () => {
    expect(documentosPermitidos('lesion')).toEqual(['certificado', 'indicaciones', 'alta']);
    expect(documentosPermitidos('licencia')).toEqual(['licencia']);
    expect(documentosPermitidos('vacaciones')).toEqual([]);
    expect(documentosPermitidos(null)).toEqual([]);
  });
});
