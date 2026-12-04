import { describe, it, expect } from 'vitest';
const { calcularPosiciones } = require('./torneoPosiciones');

const p = (cat, jornada, l, pl, pv, v, estado = 'finalizado') => ({
  categoria: cat, jornada, equipo_local: l, equipo_visitante: v, pts_local: pl, pts_visitante: pv, estado_juego: estado,
});

describe('calcularPosiciones', () => {
  it('separa por categoría, suma 2/1 y deja fuera finales y pendientes', () => {
    const t = calcularPosiciones([
      p('U-13', 'Fecha 1', 'A', 50, 40, 'B'),
      p('U-13', 'Fecha 2', 'A', 30, 45, 'C'),
      p('U-13', 'Fecha 2', 'B', 60, 20, 'C'),
      p('U-13', 'Final', 'A', 10, 90, 'B'),
      p('U-13', 'Fecha 3', 'A', 0, 0, 'D', 'pendiente'),
      p('U-15', 'Fecha 1', 'A', 70, 69, 'B'),
    ]);
    expect(Object.keys(t).sort()).toEqual(['U-13', 'U-15']);
    // B: 1G 1P = 3 pts, dif +30; A: 1G 1P = 3 pts, dif -5; C: 1G 1P = 3, dif -25
    expect(t['U-13'].map((f) => f.nombre)).toEqual(['B', 'A', 'C']);
    expect(t['U-13'][0]).toMatchObject({ pj: 2, pg: 1, pp: 1, pts: 3, posicion: 1 });
    expect(t['U-15'][0]).toMatchObject({ nombre: 'A', pts: 2 });
    expect(t['U-15'][1]).toMatchObject({ nombre: 'B', pts: 1 });
  });
});

describe('cuartosDelPartido y rankingPronosticos', () => {
  const { cuartosDelPartido, rankingPronosticos } = require('./torneoPosiciones');
  it('usa los cuartos cargados o los suma desde la mesa', () => {
    expect(cuartosDelPartido([{ l: 10, v: 8 }], [])).toEqual([{ l: 10, v: 8 }]);
    expect(cuartosDelPartido(null, [
      { tipo: 'PUNTO', periodo: 1, equipo: 'local', valor: 2 },
      { tipo: 'FALTA', periodo: 1, equipo: 'visita' },
      { tipo: 'PUNTO', periodo: 2, equipo: 'visita', valor: 3 },
    ])).toEqual([{ l: 2, v: 0 }, { l: 0, v: 3 }]);
    expect(cuartosDelPartido(null, null)).toBeNull();
  });
  it('ordena por aciertos', () => {
    const r = rankingPronosticos([
      { votante: 'rut:1', lado: 'local', pts_local: 50, pts_visitante: 40 },
      { votante: 'rut:2', lado: 'local', pts_local: 50, pts_visitante: 40 },
      { votante: 'rut:3', lado: 'local', pts_local: 40, pts_visitante: 40 },
      { votante: 'rut:2', lado: 'visita', pts_local: 30, pts_visitante: 40 },
      { votante: 'rut:1', lado: 'local', pts_local: 30, pts_visitante: 40 },
    ]);
    // El empate no cuenta: rut:3 no aparece.
    expect(r.map((x) => [x.votante, x.aciertos, x.jugados])).toEqual([['rut:2', 2, 2], ['rut:1', 1, 2]]);
  });
});

describe('maximasAnotadoras', () => {
  const { maximasAnotadoras } = require('./torneoPosiciones');
  it('suma por jugadora y equipo, cuenta partidos y ordena', () => {
    const base = { categoria: 'U-13', equipo_local: 'Alfa', equipo_visitante: 'Beta' };
    const r = maximasAnotadoras([
      { ...base, id_partido: 1, lado: 'local', jugador: '#7 Ana', pts: 10 },
      { ...base, id_partido: 1, lado: 'local', jugador: '#7 Ana', pts: 4 },
      { ...base, id_partido: 2, lado: 'local', jugador: '#7 Ana', pts: 6 },
      { ...base, id_partido: 1, lado: 'visita', jugador: '#4 Bea', pts: 12 },
      { ...base, id_partido: 1, lado: 'visita', jugador: null, pts: 9 },
    ]);
    expect(r['U-13']).toEqual([
      { jugador: '#7 Ana', equipo: 'Alfa', pts: 20, pj: 2, promedio: 10 },
      { jugador: '#4 Bea', equipo: 'Beta', pts: 12, pj: 1, promedio: 12 },
    ]);
  });
});
