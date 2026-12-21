const extensionesLogo = ['svg', 'png', 'webp', 'jpg', 'jpeg'];
const prefijosLogo = ['club', 'torneo', 'campeonato', 'competencia'];

const obtenerOrigenApi = () => {
  try {
    const envUrl = String(import.meta.env.VITE_API_URL || '').trim();
    if (!envUrl) return '';
    const apiUrl = new URL(envUrl, window.location.origin);
    return apiUrl.origin;
  } catch {
    return '';
  }
};

export const absolutizarLogoUrl = (url = '') => {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (/^(data:|blob:|https?:)/i.test(raw)) return raw;
  if (!raw.startsWith('/')) return raw;

  const origenApi = obtenerOrigenApi();
  if (!origenApi) return raw;
  return `${origenApi}${raw}`;
};

export const normalizarSlugLogo = (texto = '') => {
  return String(texto)
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
};

// \u00danica fuente de verdad de "esto es nuestro club" \u2014 antes hab\u00eda tres copias
// de esta misma lista (LogoPicker.jsx, construirLogoCandidates de aqu\u00ed
// mismo, y un regex m\u00e1s estricto en App.jsx que no reconoc\u00eda "CCF"), lo que
// hac\u00eda que el filtro de "Muro > Resultados" descartara partidos que el
// resto de la app s\u00ed reconoc\u00eda como propios.
const ALIAS_NUESTRO_CLUB = ['centro-de-cultura-fisica', 'club-centro-de-cultura-fisica', 'ccf', 'club-cultura-fisica'];
export const esNuestroClub = (nombre = '') => {
  const slug = normalizarSlugLogo(nombre);
  return ALIAS_NUESTRO_CLUB.some((alias) => slug === alias || slug.includes(alias));
};

export const obtenerInicialesLogo = (texto = '') => {
  const palabras = String(texto)
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3);

  if (palabras.length === 0) return 'CCF';

  return palabras
    .map((palabra) => palabra[0])
    .join('')
    .toUpperCase();
};

// disponibles: Set con los nombres de archivo subidos (GET /api/logo-assets/list).
// Con él solo se piden archivos que existen; sin él se prueban todos, como antes.
export const construirLogoCandidates = ({ nombre = '', logoUrl = '', slug = '', tipo = '', disponibles } = {}) => {
  const candidatos = [];
  const urlDirecta = absolutizarLogoUrl(logoUrl);
  const slugBase = normalizarSlugLogo(slug || nombre);
  const tipoBase = normalizarSlugLogo(tipo);
  const origenApi = obtenerOrigenApi();
  const agregarCandidato = (url) => {
    if (!url) return;
    candidatos.push(url);
    if (origenApi && url.startsWith('/')) {
      candidatos.push(`${origenApi}${url}`);
    }
  };

  if (urlDirecta) {
    candidatos.push(urlDirecta);
  }

  if (esNuestroClub(nombre)) {
    agregarCandidato('/logos/club-logo.png');
    agregarCandidato('/api/logo-assets/file/club-logo.png');
  }

  const agregarAdivinado = (archivo) => {
    if (disponibles) {
      if (disponibles.has(archivo)) agregarCandidato(`/api/logo-assets/file/${archivo}`);
      return;
    }
    agregarCandidato(`/logos/${archivo}`);
    agregarCandidato(`/api/logo-assets/file/${archivo}`);
  };

  if (slugBase) {
    extensionesLogo.forEach((extension) => agregarAdivinado(`${slugBase}.${extension}`));
    const prefijos = tipoBase ? [tipoBase, ...prefijosLogo.filter((prefijo) => prefijo !== tipoBase)] : prefijosLogo;
    prefijos.forEach((prefijo) => {
      extensionesLogo.forEach((extension) => agregarAdivinado(`${prefijo}-${slugBase}.${extension}`));
    });
  }

  return [...new Set(candidatos)];
};

export const normalizarNombreLogo = (texto = '') => {
  return String(texto || '').trim();
};