import { absolutizarLogoUrl, normalizarSlugLogo } from './logoResolver';

// Lista de clubes con logo: extras fijos, luego el directorio (tabla clubes)
// y por último los logos sueltos subidos a /logos. Sin repetir nombres.
// La usan LogoPicker (autocompletar) y la ventana de equipos del torneo.
export const armarOpcionesClubes = ({ clubes = [], logos = [], extra = [] } = {}) => {
  const byNombre = new Map();
  for (const item of extra) {
    const nombreExtra = String(item.nombre || '').trim();
    const key = normalizarSlugLogo(nombreExtra);
    if (key) byNombre.set(key, { nombre: nombreExtra, logoUrl: absolutizarLogoUrl(item.logoUrl || '') });
  }
  // nombre_club puede venir null en un club creado al vuelo: String(...) evita la clave "null".
  for (const c of clubes) {
    const nombreClub = String(c.nombre_club || '').trim();
    const key = normalizarSlugLogo(nombreClub);
    if (key && !byNombre.has(key)) {
      byNombre.set(key, { nombre: nombreClub, logoUrl: absolutizarLogoUrl(c.logo_url || ''), idClub: c.id_club, colorHex: c.color_hex || '' });
    }
  }
  for (const logo of logos) {
    const nombreRaw = String(logo.nombre || '').replace(/-/g, ' ').trim();
    const nombreSinPrefijo = nombreRaw.replace(/^(club|torneo|campeonato|competencia)\s+/i, '').trim();
    for (const variante of [nombreRaw, nombreSinPrefijo].filter(Boolean)) {
      const key = normalizarSlugLogo(variante);
      if (!key) continue;
      const existente = byNombre.get(key);
      if (!existente || !existente.logoUrl) byNombre.set(key, { nombre: variante, logoUrl: absolutizarLogoUrl(logo.url) });
    }
  }
  return [...byNombre.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
};
