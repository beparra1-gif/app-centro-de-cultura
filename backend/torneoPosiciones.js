// Tabla de posiciones por categoría, sistema FIBA (el mismo de la planilla
// del torneo): victoria 2 pts, derrota 1 pt. Orden: puntos, diferencia,
// puntos a favor. Los partidos de definición (final, 3er lugar, semis) no
// suman a la fase de grupos.
const PTS_VICTORIA = 2;
const PTS_DERROTA = 1;
const esDefinicion = (jornada) => /final|lugar|semi/i.test(String(jornada || ''));
const clave = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

function calcularPosiciones(partidos = []) {
  const porCategoria = {};
  for (const p of partidos) {
    if (p.estado_juego !== 'finalizado' || esDefinicion(p.jornada)) continue;
    const cat = String(p.categoria || 'General').trim() || 'General';
    const tabla = (porCategoria[cat] ||= new Map());
    const ptsL = Number(p.pts_local) || 0;
    const ptsV = Number(p.pts_visitante) || 0;
    const sumar = (nombre, logo, pf, pc) => {
      const k = clave(nombre);
      if (!k) return;
      const f = tabla.get(k) || { nombre: String(nombre).trim(), logoUrl: logo || '', pj: 0, pg: 0, pp: 0, pf: 0, pc: 0 };
      f.pj += 1; f.pf += pf; f.pc += pc;
      if (pf > pc) f.pg += 1; else if (pf < pc) f.pp += 1;
      if (!f.logoUrl && logo) f.logoUrl = logo;
      tabla.set(k, f);
    };
    sumar(p.equipo_local, p.logo_local_url, ptsL, ptsV);
    sumar(p.equipo_visitante, p.logo_visitante_url, ptsV, ptsL);
  }
  const resultado = {};
  for (const [cat, tabla] of Object.entries(porCategoria)) {
    resultado[cat] = [...tabla.values()]
      .map((f) => ({ ...f, dif: f.pf - f.pc, pts: f.pg * PTS_VICTORIA + f.pp * PTS_DERROTA }))
      .sort((a, b) => b.pts - a.pts || b.dif - a.dif || b.pf - a.pf)
      .map((f, i) => ({ ...f, posicion: i + 1 }));
  }
  return resultado;
}

// Puntos por cuarto: los cargados a mano mandan; si no, se suman los PUNTO
// de la mesa en vivo (eventos_json) por periodo. [{ l, v }] o null.
function cuartosDelPartido(cargados, eventos) {
  if (Array.isArray(cargados) && cargados.length) return cargados;
  if (!Array.isArray(eventos)) return null;
  const cuartos = [];
  for (const e of eventos) {
    if (e?.tipo !== 'PUNTO') continue;
    const q = Math.max(1, Math.min(8, Number(e.periodo) || 1));
    while (cuartos.length < q) cuartos.push({ l: 0, v: 0 });
    cuartos[q - 1][e.equipo === 'visita' ? 'v' : 'l'] += Number(e.valor) || 0;
  }
  return cuartos.length ? cuartos : null;
}

// Aciertos de "¿quién gana?" por votante, en partidos ya jugados (sin empates).
function rankingPronosticos(votos = []) {
  const porVotante = new Map();
  for (const v of votos) {
    const l = Number(v.pts_local); const vi = Number(v.pts_visitante);
    if (l === vi) continue;
    const r = porVotante.get(v.votante) || { votante: v.votante, aciertos: 0, jugados: 0 };
    r.jugados += 1;
    if ((l > vi ? 'local' : 'visita') === v.lado) r.aciertos += 1;
    porVotante.set(v.votante, r);
  }
  return [...porVotante.values()].sort((a, b) => b.aciertos - a.aciertos || a.jugados - b.jugados);
}

// Máximas anotadoras por categoría desde los puntos de la mesa en vivo.
// filas: [{ id_partido, categoria, equipo_local, equipo_visitante, lado, jugador, pts }]
function maximasAnotadoras(filas = [], top = 5) {
  const porCat = {};
  for (const f of filas) {
    if (!f.jugador) continue;
    const cat = String(f.categoria || 'General').trim() || 'General';
    const equipo = f.lado === 'visita' ? f.equipo_visitante : f.equipo_local;
    const k = `${clave(equipo)}|${clave(f.jugador)}`;
    const mapa = (porCat[cat] ||= new Map());
    const r = mapa.get(k) || { jugador: String(f.jugador).trim(), equipo, pts: 0, partidos: new Set() };
    r.pts += Number(f.pts) || 0;
    r.partidos.add(f.id_partido);
    mapa.set(k, r);
  }
  return Object.fromEntries(Object.entries(porCat).map(([cat, mapa]) => [cat, [...mapa.values()]
    .map((r) => ({ jugador: r.jugador, equipo: r.equipo, pts: r.pts, pj: r.partidos.size, promedio: Math.round((r.pts / r.partidos.size) * 10) / 10 }))
    .filter((r) => r.pts > 0)
    .sort((a, b) => b.pts - a.pts || b.promedio - a.promedio)
    .slice(0, top)]));
}

module.exports = { calcularPosiciones, esDefinicion, cuartosDelPartido, rankingPronosticos, maximasAnotadoras };
