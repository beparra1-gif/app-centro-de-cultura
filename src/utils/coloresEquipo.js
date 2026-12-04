// Colores de un club en el torneo (torneo_equipos.color_primario/secundario)
// y el color de texto legible encima de ellos.
const POR_DEFECTO = ['#0b2a5b', '#1e88e5'];

const esHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ''));

// Luminancia relativa WCAG de un #rrggbb.
export const luminancia = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export const textoSobre = (hex) => (esHex(hex) && luminancia(hex) > 0.4 ? '#111827' : '#ffffff');

// equipo: fila de torneo_equipos o participación ({ color_primario, color_secundario, nombre_equipo, logo_url }).
export function temaDeEquipo(equipo) {
  if (!equipo) return null;
  const c1 = esHex(equipo.color_primario) ? equipo.color_primario : POR_DEFECTO[0];
  const c2 = esHex(equipo.color_secundario) ? equipo.color_secundario : (esHex(equipo.color_primario) ? c1 : POR_DEFECTO[1]);
  return { c1, c2, texto: textoSobre(c1), nombre: equipo.nombre_equipo || '', logo: equipo.logo_url || '' };
}

// Variables CSS para pintar un bloque con los colores del club.
export const estiloTema = (tema) => (tema ? {
  '--eq1': tema.c1, '--eq2': tema.c2, '--eq-texto': tema.texto,
} : undefined);
