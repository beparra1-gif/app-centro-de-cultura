// Cuartos del formulario ([{ l, v }] como texto) → marcador final.
// Solo cuentan los cuartos con ambos puntos; si falta un total se usa la
// suma de los cuartos, y si los dos totales están escritos deben calzar.
export function resolverMarcador({ cuartos = [], ptsLocal = '', ptsVisitante = '' }) {
  const cargados = cuartos.filter((q) => q.l !== '' && q.v !== '').map((q) => ({ l: Number(q.l), v: Number(q.v) }));
  const suma = cargados.reduce((acc, q) => ({ l: acc.l + q.l, v: acc.v + q.v }), { l: 0, v: 0 });
  if ((ptsLocal === '' || ptsVisitante === '') && !cargados.length) {
    return { error: 'Ingresa los puntos de ambos equipos.' };
  }
  if (cargados.length && ptsLocal !== '' && ptsVisitante !== '' && (suma.l !== Number(ptsLocal) || suma.v !== Number(ptsVisitante))) {
    return { error: `Los cuartos suman ${suma.l} – ${suma.v}, pero el resultado dice ${ptsLocal} – ${ptsVisitante}. Corrige uno de los dos.` };
  }
  return {
    cuartos: cargados,
    pts_local: ptsLocal === '' ? suma.l : Number(ptsLocal),
    pts_visitante: ptsVisitante === '' ? suma.v : Number(ptsVisitante),
  };
}
