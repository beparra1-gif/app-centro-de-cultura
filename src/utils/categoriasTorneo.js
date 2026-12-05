// Categorías de un torneo a partir de las ramas y categorías elegidas. Con
// una sola rama la etiqueta es la categoría ("SUB-13"); con varias, se
// combinan ("SUB-13 Femenina") porque cada equipo juega en una sola.

export const RAMAS_TORNEO = ['Femenina', 'Masculina', 'Mixta'];

const partir = (texto) => String(texto || '').split(',').map((x) => x.trim()).filter(Boolean);

export const etiquetasCategorias = (ramas = [], bases = []) => (ramas.length > 1
  ? bases.flatMap((b) => ramas.map((r) => `${b} ${r}`))
  : [...bases]);

// Lo guardado (torneos.rama y torneos.categorias) → { ramas, bases } para el formulario.
export const leerCategoriasTorneo = ({ rama = '', categorias = '' } = {}) => {
  const ramas = partir(rama).filter((r) => RAMAS_TORNEO.some((x) => x.toLowerCase() === r.toLowerCase()));
  const bases = [];
  partir(categorias).forEach((etiqueta) => {
    const r = ramas.length > 1 && ramas.find((x) => etiqueta.toLowerCase().endsWith(` ${x.toLowerCase()}`));
    const base = r ? etiqueta.slice(0, -(r.length + 1)).trim() : etiqueta;
    if (!bases.includes(base)) bases.push(base);
  });
  return { ramas: ramas.length ? ramas : ['Mixta'], bases };
};

// Formulario → campos del torneo: rama, categorias, categoria, equipos_esperados y total.
export const camposCategoriasTorneo = ({ ramas = [], bases = [], esperados = {} }) => {
  const etiquetas = etiquetasCategorias(ramas, bases);
  const equipos_esperados = Object.fromEntries(etiquetas.filter((e) => Number(esperados[e]) > 0).map((e) => [e, Number(esperados[e])]));
  const total = Object.values(equipos_esperados).reduce((a, n) => a + n, 0);
  return {
    rama: ramas.join(', '),
    categorias: etiquetas.join(', '),
    categoria: etiquetas.length === 1 ? etiquetas[0] : (etiquetas.length ? 'Varias' : ''),
    equipos_esperados,
    cantidad_equipos: total || null,
  };
};
