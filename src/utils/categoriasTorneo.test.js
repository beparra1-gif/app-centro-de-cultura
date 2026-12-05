import { describe, it, expect } from 'vitest';
import { camposCategoriasTorneo, etiquetasCategorias, leerCategoriasTorneo } from './categoriasTorneo';

describe('categorías del torneo', () => {
  it('una rama: la etiqueta es la categoría; varias ramas: se combinan', () => {
    expect(etiquetasCategorias(['Femenina'], ['SUB-13', 'SUB-15'])).toEqual(['SUB-13', 'SUB-15']);
    expect(etiquetasCategorias(['Femenina', 'Masculina'], ['SUB-13'])).toEqual(['SUB-13 Femenina', 'SUB-13 Masculina']);
  });
  it('equipos esperados por categoría y total', () => {
    const c = camposCategoriasTorneo({ ramas: ['Femenina'], bases: ['SUB-13', 'SUB-15', 'U-18'], esperados: { 'SUB-13': '4', 'SUB-15': 4, 'SUB-17': 9 } });
    expect(c).toEqual({ rama: 'Femenina', categorias: 'SUB-13, SUB-15, U-18', categoria: 'Varias', equipos_esperados: { 'SUB-13': 4, 'SUB-15': 4 }, cantidad_equipos: 8 });
  });
  it('lee lo guardado de vuelta (también torneos antiguos con texto libre)', () => {
    expect(leerCategoriasTorneo({ rama: 'Femenina, Masculina', categorias: 'SUB-13 Femenina, SUB-13 Masculina, SUB-15 Femenina' }))
      .toEqual({ ramas: ['Femenina', 'Masculina'], bases: ['SUB-13', 'SUB-15'] });
    expect(leerCategoriasTorneo({ rama: 'Femenina', categorias: 'U-13, U-15, U-18' })).toEqual({ ramas: ['Femenina'], bases: ['U-13', 'U-15', 'U-18'] });
    expect(leerCategoriasTorneo({ rama: 'Mixta', categorias: '' })).toEqual({ ramas: ['Mixta'], bases: [] });
  });
});
