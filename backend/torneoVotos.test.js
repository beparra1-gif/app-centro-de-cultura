import { describe, it, expect } from 'vitest';
const { contarVotos } = require('./torneoVotos');

describe('contarVotos', () => {
  it('elige la más votada por posición, sin repetir jugadora, y el MVP', () => {
    const r = contarVotos([
      { categoria: 'U-13', votos: { base: 1, escolta: 2, alero: 3, ala_pivot: 4, pivot: 5, mvp: 1 } },
      { categoria: 'U-13', votos: { base: 1, escolta: 1, alero: 3, ala_pivot: 6, pivot: 5, mvp: 1 } },
      { categoria: 'U-13', votos: { base: 7, escolta: 1, alero: 8, ala_pivot: 6, pivot: 5, mvp: 5 } },
      { categoria: 'U-15', votos: { base: 9, mvp: 9 } },
    ]);
    const u13 = r['U-13'];
    expect(u13.votantes).toBe(3);
    expect(u13.quinteto.pivot).toEqual({ id: 5, votos: 3 });
    // La 1 tiene 2 votos de base y 2 de escolta: queda en base (posición evaluada antes) y escolta pasa a la siguiente.
    expect(u13.quinteto.base.id).toBe(1);
    expect(u13.quinteto.escolta.id).toBe(2);
    expect(u13.quinteto.ala_pivot).toEqual({ id: 6, votos: 2 });
    expect(u13.mvp).toEqual({ id: 1, votos: 2 });
    expect(r['U-15'].quinteto.base.id).toBe(9);
  });
});
