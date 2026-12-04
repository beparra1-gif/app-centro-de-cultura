// Quinteto ideal + MVP por categoría, votado por el staff de cada equipo
// (sin votar a jugadoras de su propio equipo). Cada voto suma 1 a la
// jugadora en esa posición; gana la más votada por posición y una jugadora
// no puede quedar en dos posiciones (se toma su posición más votada).
const POSICIONES = ['base', 'escolta', 'alero', 'ala_pivot', 'pivot'];
const CAMPOS_VOTO = [...POSICIONES, 'mvp'];

// votos: [{ categoria, votos: { base: idParticipante, ..., mvp } }]
function contarVotos(votos = []) {
  const porCategoria = {};
  for (const v of votos) {
    const cat = (porCategoria[v.categoria] ||= { votantes: 0, conteo: {} });
    cat.votantes += 1;
    for (const campo of CAMPOS_VOTO) {
      const id = v.votos?.[campo];
      if (!id) continue;
      const porCampo = (cat.conteo[campo] ||= {});
      porCampo[id] = (porCampo[id] || 0) + 1;
    }
  }
  const resultado = {};
  for (const [categoria, { votantes, conteo }] of Object.entries(porCategoria)) {
    const ranking = (campo) => Object.entries(conteo[campo] || {})
      .map(([id, n]) => ({ id: Number(id), votos: n }))
      .sort((a, b) => b.votos - a.votos || a.id - b.id);
    // Las posiciones con el voto más fuerte eligen primero.
    const orden = [...POSICIONES].sort((a, b) => (ranking(b)[0]?.votos || 0) - (ranking(a)[0]?.votos || 0));
    const usados = new Set();
    const quinteto = {};
    for (const pos of orden) {
      const elegido = ranking(pos).find((r) => !usados.has(r.id));
      if (elegido) { quinteto[pos] = elegido; usados.add(elegido.id); }
    }
    resultado[categoria] = {
      votantes,
      quinteto,
      mvp: ranking('mvp')[0] || null,
      detalle: Object.fromEntries(CAMPOS_VOTO.map((c) => [c, ranking(c)])),
    };
  }
  return resultado;
}

module.exports = { POSICIONES, CAMPOS_VOTO, contarVotos };
