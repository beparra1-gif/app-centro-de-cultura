import { describe, expect, it } from 'vitest';
import { resolverMarcador } from './marcadorCuartos';

const q = (pares) => pares.map(([l, v]) => ({ l: String(l), v: String(v) }));

describe('resolverMarcador', () => {
  it('sin totales usa la suma de los cuartos', () => {
    expect(resolverMarcador({ cuartos: q([[15, 10], [20, 12], [10, 14], [16, 12]]) })).toEqual({
      cuartos: [{ l: 15, v: 10 }, { l: 20, v: 12 }, { l: 10, v: 14 }, { l: 16, v: 12 }], pts_local: 61, pts_visitante: 48,
    });
  });
  it('rechaza totales que no calzan con los cuartos', () => {
    expect(resolverMarcador({ cuartos: q([[10, 5]]), ptsLocal: '11', ptsVisitante: '5' }).error).toMatch(/suman 10 – 5/);
  });
  it('sin cuartos exige ambos totales y los acepta solos', () => {
    expect(resolverMarcador({ ptsLocal: '50' }).error).toMatch(/ambos equipos/);
    expect(resolverMarcador({ cuartos: [{ l: '', v: '' }], ptsLocal: '50', ptsVisitante: '40' })).toEqual({ cuartos: [], pts_local: 50, pts_visitante: 40 });
  });
});
