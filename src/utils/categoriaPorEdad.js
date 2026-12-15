// Categoría según el año de nacimiento y la temporada (año en curso), por la
// edad que se cumple en la temporada. Tabla del club (temporada 2026):
//   SUB-9   2017 o después   SUB-11  2015–2016   SUB-13  2013–2014
//   SUB-15  2011–2012        SUB-17  2009–2010   SUB-19  2007–2008
//   SUB-23  2003–2006        ADULTO (U40) 1986–2002
// Cada enero avanza sola (en 2027 SUB-9 es 2018 o después, etc.).
// Sin fecha de nacimiento la categoría se elige a mano.

const TRAMOS = [
  { categoria: 'SUB-9', hasta: 9 },
  { categoria: 'SUB-11', hasta: 11 },
  { categoria: 'SUB-13', hasta: 13 },
  { categoria: 'SUB-15', hasta: 15 },
  { categoria: 'SUB-17', hasta: 17 },
  { categoria: 'SUB-19', hasta: 19 },
  { categoria: 'SUB-23', hasta: 23 },
  { categoria: 'ADULTO', hasta: 40 },
];

export const CATEGORIAS_FORMATIVAS = TRAMOS.map((t) => t.categoria);

export const anioDeNacimiento = (fecha, anioRespaldo) => {
  const texto = String(fecha || '').trim();
  const iso = texto.match(/^(\d{4})-\d{2}-\d{2}/);
  if (iso) return Number(iso[1]);
  const chilena = texto.match(/^\d{1,2}[-/]\d{1,2}[-/](\d{4})$/);
  if (chilena) return Number(chilena[1]);
  const anio = Number(anioRespaldo);
  return Number.isInteger(anio) && anio > 1900 ? anio : null;
};

export const categoriaPorNacimiento = (fecha, { temporada = new Date().getFullYear(), anioRespaldo } = {}) => {
  const anio = anioDeNacimiento(fecha, anioRespaldo);
  if (!anio) return null;
  const edad = temporada - anio;
  if (edad < 3) return null;
  return TRAMOS.find((t) => edad <= t.hasta)?.categoria || null;
};

// Años de nacimiento que abarca una categoría en la temporada (para mostrarlo).
export const rangoAniosCategoria = (categoria, temporada = new Date().getFullYear()) => {
  const tramos = TRAMOS;
  const i = tramos.findIndex((t) => t.categoria === categoria);
  if (i < 0) return '';
  const desde = temporada - tramos[i].hasta;
  if (i === 0) return `${desde} o después`;
  const hasta = temporada - tramos[i - 1].hasta - 1;
  return desde === hasta ? `${desde}` : `${desde}–${hasta}`;
};

// La categoría que corresponde guardar: la automática si hay fecha (o año) de
// nacimiento dentro de los tramos; si no, la elegida a mano.
export const categoriaEfectiva = (jugador = {}, opciones = {}) => (
  categoriaPorNacimiento(jugador.fecha_nacimiento, { ...opciones, anioRespaldo: jugador['año_nacimiento'] })
  || jugador.categoria
  || ''
);
