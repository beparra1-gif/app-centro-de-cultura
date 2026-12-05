import { describe, it, expect } from 'vitest';
import { coloresPredominantes } from './coloresLogo';

const pixeles = (lista) => new Uint8ClampedArray(lista.flatMap(([color, n]) => Array.from({ length: n }, () => color)).flat());

describe('colores que predominan en un logo', () => {
  it('ignora el fondo blanco y lo transparente; devuelve los dos colores más usados y distintos', () => {
    const data = pixeles([
      [[255, 255, 255, 255], 500], // fondo blanco
      [[0, 0, 0, 0], 300], // transparente
      [[200, 30, 30, 255], 200], // rojo
      [[205, 35, 32, 255], 50], // casi el mismo rojo (otra caja; no se repite por parecido)
      [[10, 10, 10, 255], 120], // negro
      [[30, 60, 200, 255], 20], // azul (poco)
    ]);
    expect(coloresPredominantes(data)).toEqual(['#c81e1e', '#0a0a0a']);
  });
  it('logo de un solo color o vacío', () => {
    expect(coloresPredominantes(pixeles([[[0, 80, 160, 255], 10]]))).toEqual(['#0050a0']);
    expect(coloresPredominantes(pixeles([[[255, 255, 255, 255], 10]]))).toEqual([]);
  });
});
