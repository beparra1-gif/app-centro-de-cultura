// Colores que predominan en un logo, para sugerir los colores de cada equipo
// del torneo. Se ignoran transparencias y casi-blancos (fondo típico de un
// logo); los colores se agrupan en "cajas" de 32 tonos por canal.

const hex = (n) => n.toString(16).padStart(2, '0');
const aHex = ([r, g, b]) => `#${hex(r)}${hex(g)}${hex(b)}`;
const distancia = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// pixeles: Uint8ClampedArray RGBA (como ImageData.data). Devuelve hasta 2 colores '#rrggbb'.
export const coloresPredominantes = (pixeles) => {
  const cajas = new Map();
  for (let i = 0; i < pixeles.length; i += 4) {
    const [r, g, b, a] = [pixeles[i], pixeles[i + 1], pixeles[i + 2], pixeles[i + 3]];
    if (a < 128 || (r > 235 && g > 235 && b > 235)) continue;
    const clave = `${r >> 5},${g >> 5},${b >> 5}`;
    const caja = cajas.get(clave) || { n: 0, r: 0, g: 0, b: 0 };
    caja.n += 1; caja.r += r; caja.g += g; caja.b += b;
    cajas.set(clave, caja);
  }
  const ordenados = [...cajas.values()]
    .sort((x, y) => y.n - x.n)
    .map((c) => [Math.round(c.r / c.n), Math.round(c.g / c.n), Math.round(c.b / c.n)]);
  const elegidos = [];
  for (const color of ordenados) {
    // El segundo color debe distinguirse del primero (no dos tonos del mismo azul).
    if (elegidos.every((e) => distancia(e, color) > 90)) elegidos.push(color);
    if (elegidos.length === 2) break;
  }
  return elegidos.map(aHex);
};

// Lee el logo en un canvas chico. null si no se pudo (sin logo, o el servidor no permite leerlo).
export const sugerirColoresDeLogo = (url) => new Promise((resolve) => {
  if (!url || typeof document === 'undefined') { resolve(null); return; }
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 64;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, 64, 64);
      const colores = coloresPredominantes(ctx.getImageData(0, 0, 64, 64).data);
      resolve(colores.length ? colores : null);
    } catch {
      resolve(null);
    }
  };
  img.onerror = () => resolve(null);
  // Parámetro aparte: la copia en caché sin permiso CORS bloquearía la lectura.
  img.src = `${url}${url.includes('?') ? '&' : '?'}colores=1`;
});
