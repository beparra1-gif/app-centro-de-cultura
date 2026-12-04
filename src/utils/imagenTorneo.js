// Imágenes para compartir del torneo (formato vertical 1080x1350, el de
// Instagram/WhatsApp): resultado de un partido con logos, marcador final y
// puntos por cuarto, y tabla de posiciones de una categoría.
import { absolutizarLogoUrl } from './logoResolver';
import { temaDeEquipo } from './coloresEquipo';

const W = 1080;
const H = 1350;
const fuente = () => (typeof document !== 'undefined' && getComputedStyle(document.body).fontFamily) || 'Arial, sans-serif';

const cargarImagen = (url) => new Promise((resolve) => {
  if (!url) { resolve(null); return; }
  const img = new Image();
  img.crossOrigin = 'anonymous';
  const t = setTimeout(() => resolve(null), 6000);
  img.onload = () => { clearTimeout(t); resolve(img); };
  img.onerror = () => { clearTimeout(t); resolve(null); };
  img.src = absolutizarLogoUrl(url);
});

const iniciales = (nombre) => String(nombre || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase();

const rect = (ctx, x, y, w, h, r) => {
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h);
};

// Logo dentro de un círculo blanco; sin logo (o si no carga) van las iniciales en el color del club.
function dibujarLogo(ctx, img, nombre, tema, cx, cy, d) {
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = 30;
  ctx.beginPath();
  ctx.arc(cx, cy, d / 2, 0, Math.PI * 2);
  ctx.fillStyle = img ? '#ffffff' : tema.c1;
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, d / 2, 0, Math.PI * 2);
  ctx.lineWidth = d * 0.045;
  ctx.strokeStyle = tema.c2;
  ctx.stroke();
  ctx.clip();
  if (img) {
    const lado = d * 0.74;
    const k = Math.min(lado / img.width, lado / img.height);
    ctx.drawImage(img, cx - (img.width * k) / 2, cy - (img.height * k) / 2, img.width * k, img.height * k);
  } else {
    ctx.fillStyle = tema.texto;
    ctx.font = `900 ${Math.round(d * 0.36)}px ${fuente()}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(iniciales(nombre), cx, cy);
  }
  ctx.restore();
}

// Texto en hasta `lineas` líneas dentro de `ancho`.
function textoEnLineas(ctx, texto, x, y, ancho, alto, lineas = 2) {
  const palabras = String(texto || '').split(/\s+/);
  const salida = [];
  let actual = '';
  for (const p of palabras) {
    const prueba = actual ? `${actual} ${p}` : p;
    if (ctx.measureText(prueba).width > ancho && actual) { salida.push(actual); actual = p; } else actual = prueba;
  }
  if (actual) salida.push(actual);
  const finales = salida.slice(0, lineas);
  if (salida.length > lineas) finales[lineas - 1] = `${finales[lineas - 1]}…`;
  finales.forEach((l, i) => ctx.fillText(l, x, y + i * alto));
}

function fondo(ctx, izq, der) {
  ctx.fillStyle = '#081225';
  ctx.fillRect(0, 0, W, H);
  // Mitad de cada club, cortada en diagonal como las gráficas de las ligas.
  ctx.save();
  ctx.globalAlpha = 0.9;
  ctx.fillStyle = izq.c1;
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(W * 0.58, 0); ctx.lineTo(W * 0.42, H); ctx.lineTo(0, H); ctx.closePath(); ctx.fill();
  ctx.fillStyle = der.c1;
  ctx.beginPath(); ctx.moveTo(W * 0.58, 0); ctx.lineTo(W, 0); ctx.lineTo(W, H); ctx.lineTo(W * 0.42, H); ctx.closePath(); ctx.fill();
  ctx.restore();
  // Franja fina del color secundario en el corte.
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 6;
  ctx.beginPath(); ctx.moveTo(W * 0.58, 0); ctx.lineTo(W * 0.42, H); ctx.stroke();
  ctx.restore();
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, 'rgba(5,10,25,0.55)');
  g.addColorStop(0.45, 'rgba(5,10,25,0.25)');
  g.addColorStop(1, 'rgba(5,10,25,0.92)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

async function cabecera(ctx, torneo, subtitulo) {
  const logo = await cargarImagen(torneo?.logo_url);
  const f = fuente();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  // Sin logo del torneo se baja el título para que el diseño no quede cargado arriba.
  let y = 130;
  if (logo) {
    const k = 86 / Math.max(logo.width, logo.height);
    ctx.drawImage(logo, W / 2 - (logo.width * k) / 2, 34, logo.width * k, logo.height * k);
    y = 160;
  }
  ctx.fillStyle = '#ffffff';
  ctx.font = `900 40px ${f}`;
  textoEnLineas(ctx, String(torneo?.nombre_torneo || 'Torneo').toUpperCase(), W / 2, y, 900, 44, 1);
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.font = `700 28px ${f}`;
  ctx.fillText(subtitulo, W / 2, y + 44);
  return y + 44;
}

function pie(ctx) {
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.font = `700 24px ${fuente()}`;
  ctx.textAlign = 'center';
  ctx.fillText('Centro de Cultura Física · Viña del Mar', W / 2, H - 36);
}

const aBlob = (canvas) => new Promise((resolve, reject) => {
  canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('No se pudo generar la imagen.'))), 'image/png');
});

const nuevoCanvas = () => {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  return canvas;
};

// partido: fila del muro (equipo_local/visitante, pts, logos, categoria, jornada, cuartos [{l,v}]).
// temas: { local, visita } de temaDeEquipo (colores de cada club).
export async function generarImagenResultado({ torneo, partido, temas = {} }) {
  const canvas = nuevoCanvas();
  const ctx = canvas.getContext('2d');
  const f = fuente();
  const tl = temas.local || temaDeEquipo({ nombre_equipo: partido.equipo_local });
  const tv = temas.visita || temaDeEquipo({ nombre_equipo: partido.equipo_visitante });
  fondo(ctx, tl, tv);
  const sub = [partido.categoria, partido.jornada].filter(Boolean).join(' · ');
  const yCab = await cabecera(ctx, torneo, sub);

  // Píldora "RESULTADO FINAL"
  ctx.font = `900 30px ${f}`;
  const etiqueta = partido.estado_juego === 'finalizado' ? 'RESULTADO FINAL' : 'EN VIVO';
  const anchoP = ctx.measureText(etiqueta).width + 64;
  ctx.fillStyle = '#ffffff';
  rect(ctx, W / 2 - anchoP / 2, yCab + 34, anchoP, 56, 28); ctx.fill();
  ctx.fillStyle = '#081225';
  ctx.textAlign = 'center';
  ctx.fillText(etiqueta, W / 2, yCab + 73);

  const [imgL, imgV] = await Promise.all([cargarImagen(partido.logo_local_url), cargarImagen(partido.logo_visitante_url)]);
  const yLogo = yCab + 290;
  dibujarLogo(ctx, imgL, partido.equipo_local, tl, 270, yLogo, 270);
  dibujarLogo(ctx, imgV, partido.equipo_visitante, tv, W - 270, yLogo, 270);

  ctx.fillStyle = '#ffffff';
  ctx.font = `900 38px ${f}`;
  textoEnLineas(ctx, partido.equipo_local, 270, yLogo + 200, 420, 44);
  textoEnLineas(ctx, partido.equipo_visitante, W - 270, yLogo + 200, 420, 44);

  const l = Number(partido.pts_local) || 0;
  const v = Number(partido.pts_visitante) || 0;
  const yMarcador = yLogo + 430;
  ctx.font = `900 190px ${f}`;
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 24;
  ctx.globalAlpha = l >= v ? 1 : 0.55;
  ctx.fillText(String(l), 270, yMarcador);
  ctx.globalAlpha = v >= l ? 1 : 0.55;
  ctx.fillText(String(v), W - 270, yMarcador);
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
  ctx.font = `900 90px ${f}`;
  ctx.fillText('–', W / 2, yMarcador - 50);

  // Puntos por cuarto
  const cuartos = Array.isArray(partido.cuartos) ? partido.cuartos : [];
  if (cuartos.length) {
    const yT = yMarcador + 60;
    const cols = cuartos.map((_, i) => (i < 4 ? `Q${i + 1}` : `OT${i > 4 ? i - 3 : ''}`)).concat('T');
    const anchoNombre = 300;
    const anchoCol = Math.min(110, (W - 120 - anchoNombre) / cols.length);
    const x0 = (W - (anchoNombre + anchoCol * cols.length)) / 2;
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    rect(ctx, x0 - 24, yT, anchoNombre + anchoCol * cols.length + 48, 196, 24); ctx.fill();
    ctx.font = `800 26px ${f}`;
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    cols.forEach((c, i) => ctx.fillText(c, x0 + anchoNombre + anchoCol * i + anchoCol / 2, yT + 46));
    const filas = [[partido.equipo_local, tl, 'l', l], [partido.equipo_visitante, tv, 'v', v]];
    filas.forEach(([nombre, tema, k, total], fi) => {
      const y = yT + 104 + fi * 62;
      ctx.fillStyle = tema.c1;
      rect(ctx, x0, y - 30, 14, 38, 4); ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.font = `800 30px ${f}`;
      textoEnLineas(ctx, nombre, x0 + 28, y, anchoNombre - 40, 30, 1);
      ctx.textAlign = 'center';
      cuartos.forEach((q, i) => ctx.fillText(String(q[k] ?? 0), x0 + anchoNombre + anchoCol * i + anchoCol / 2, y));
      ctx.font = `900 32px ${f}`;
      ctx.fillText(String(total), x0 + anchoNombre + anchoCol * cuartos.length + anchoCol / 2, y);
    });
  }
  pie(ctx);
  return aBlob(canvas);
}

// filas: las de calcularPosiciones (posicion, nombre, logoUrl, pj, pg, pp, dif, pts).
export async function generarImagenTabla({ torneo, categoria, filas, temaPorNombre = () => null }) {
  const canvas = nuevoCanvas();
  const ctx = canvas.getContext('2d');
  const f = fuente();
  const lider = temaPorNombre(filas[0]?.nombre) || temaDeEquipo({});
  fondo(ctx, lider, { ...lider, c1: '#0b2a5b' });
  const yCab = await cabecera(ctx, torneo, `Tabla de posiciones · ${categoria}`);
  const logos = await Promise.all(filas.map((r) => cargarImagen(r.logoUrl)));
  const altoFila = Math.min(150, (H - yCab - 220) / Math.max(filas.length, 1));
  // Pocas filas: el bloque queda centrado en vez de pegado arriba.
  const y0 = Math.max(yCab + 70, (H - altoFila * filas.length) / 2 - 20);
  const cols = [['PJ', 'pj'], ['PG', 'pg'], ['PP', 'pp'], ['DIF', 'dif'], ['PTS', 'pts']];
  const xCols = [600, 680, 760, 850, 960];
  ctx.font = `800 26px ${f}`;
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.textAlign = 'center';
  cols.forEach(([t], i) => ctx.fillText(t, xCols[i], y0));
  filas.forEach((r, i) => {
    const y = y0 + 24 + i * altoFila;
    const tema = temaPorNombre(r.nombre) || temaDeEquipo({ nombre_equipo: r.nombre });
    ctx.fillStyle = i === 0 ? 'rgba(255,255,255,0.2)' : 'rgba(255,255,255,0.09)';
    rect(ctx, 50, y, W - 100, altoFila - 14, 20); ctx.fill();
    ctx.fillStyle = tema.c1;
    rect(ctx, 50, y, 14, altoFila - 14, 7); ctx.fill();
    const cy = y + (altoFila - 14) / 2;
    ctx.fillStyle = '#ffffff';
    ctx.font = `900 44px ${f}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(r.posicion), 110, cy);
    dibujarLogo(ctx, logos[i], r.nombre, tema, 200, cy, Math.min(80, altoFila - 30));
    ctx.textAlign = 'left';
    ctx.font = `800 32px ${f}`;
    textoEnLineas(ctx, r.nombre, 256, cy, 300, 32, 1);
    ctx.textAlign = 'center';
    cols.forEach(([, k], ci) => {
      ctx.font = k === 'pts' ? `900 40px ${f}` : `700 30px ${f}`;
      ctx.fillText(k === 'dif' && r.dif > 0 ? `+${r.dif}` : String(r[k]), xCols[ci], cy);
    });
    ctx.textBaseline = 'alphabetic';
  });
  pie(ctx);
  return aBlob(canvas);
}

// Comparte con el menú del teléfono (WhatsApp, Instagram...) o descarga si no se puede.
export async function compartirImagen(blob, nombreArchivo, texto = '') {
  const archivo = new File([blob], nombreArchivo, { type: 'image/png' });
  if (navigator.canShare?.({ files: [archivo] })) {
    try {
      await navigator.share({ files: [archivo], text: texto });
      return 'compartido';
    } catch (e) {
      if (e?.name === 'AbortError') return 'cancelado';
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombreArchivo;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return 'descargado';
}
