import { describe, it, expect } from 'vitest';
import { categoriaPorNacimiento, asignarCategoriaPorEdad, migrarAsignacionesStaff } from './categoriaPorEdad.js';

describe('categoriaPorNacimiento (backend, temporada 2026)', () => {
  it.each([
    ['2018-01-01', 'SUB-9'], ['2016-12-31', 'SUB-11'], ['2013-06-06', 'SUB-13'],
    ['2011-03-03', 'SUB-15'], ['2009-09-09', 'SUB-17'], ['2007-01-01', 'SUB-19'], ['2006-09-09', 'SUB-23'], ['2002-01-01', 'ADULTO'],
    ['1985-01-01', null], ['', null],
  ])('%s → %s', (fecha, esperado) => {
    expect(categoriaPorNacimiento(fecha, 2026)).toBe(esperado);
  });

  it.each([
    ['2018-05-05', 'SUB-9'], ['2016-01-01', 'SUB-11'], ['2014-01-01', 'SUB-13'], ['2013-12-31', 'SUB-15'],
    ['2010-01-01', 'SUB-17'], ['2008-01-01', 'SUB-19'], ['2004-01-01', 'SUB-23'], ['2003-01-01', 'ADULTO'],
    ['1987-01-01', 'ADULTO'], ['1986-12-31', null],
  ])('temporada 2027: %s → %s', (fecha, esperado) => {
    expect(categoriaPorNacimiento(fecha, 2027)).toBe(esperado);
  });

  it('migra asignaciones de staff con la categoría antigua', () => {
    expect(migrarAsignacionesStaff(['FEMENINA|SUB-17 / SUB-18', 'MASCULINA|SUB-13', 'sub-17 / sub-18']))
      .toEqual(['FEMENINA|SUB-17', 'FEMENINA|SUB-19', 'FEMENINA|SUB-23', 'MASCULINA|SUB-13', 'SUB-17', 'SUB-19', 'SUB-23']);
  });

  it('el middleware fija la categoría solo si hay fecha válida', () => {
    const conFecha = { body: { fecha_nacimiento: '2014-02-02', categoria: 'SUB-15' } };
    asignarCategoriaPorEdad(conFecha, null, () => {});
    expect(conFecha.body.categoria).toBe(categoriaPorNacimiento('2014-02-02'));
    const sinFecha = { body: { categoria: 'SUB-15' } };
    asignarCategoriaPorEdad(sinFecha, null, () => {});
    expect(sinFecha.body.categoria).toBe('SUB-15');
  });
});
