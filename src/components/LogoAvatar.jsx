import { useEffect, useMemo, useState } from 'react';
import * as api from '../api/client';
import { construirLogoCandidates, obtenerInicialesLogo, normalizarNombreLogo } from '../utils/logoResolver';

// Mientras llega la lista de logos subidos solo se usa la URL directa (y el
// logo del club); si la lista falla se prueba a ciegas, como antes.
const SIN_LOGOS = new Set();
let ultimoCatalogo = null; // evita mostrar las iniciales un instante en cada montaje
function useCatalogoLogos() {
  const [catalogo, setCatalogo] = useState(ultimoCatalogo);
  useEffect(() => {
    let vigente = true;
    api.assetsAPI.catalogoLogos()
      .then((lista) => { ultimoCatalogo = lista; if (vigente) setCatalogo(lista); })
      .catch(() => { if (vigente) setCatalogo(false); });
    return () => { vigente = false; };
  }, []);
  if (catalogo === false) return undefined;
  return catalogo || SIN_LOGOS;
}

function LogoAvatar({
  nombre = '',
  logoUrl = '',
  slug = '',
  tipo = '',
  size = 40,
  className = '',
  borderRadius = '14px',
  fallbackText = '',
  title = '',
  style = {},
  objectFit = 'cover',
}) {
  const disponibles = useCatalogoLogos();
  const candidatos = useMemo(
    () => construirLogoCandidates({ nombre, logoUrl, slug, tipo, disponibles }),
    [nombre, logoUrl, slug, tipo, disponibles]
  );
  // El intento se reinicia cuando cambian los candidatos (llegó la lista u
  // otro nombre); antes seguía con el índice del logo anterior.
  const firma = candidatos.join('|');
  const [intento, setIntento] = useState({ firma, indice: 0, fallback: false });
  const { indice, fallback: usarFallback } = intento.firma === firma ? intento : { indice: 0, fallback: false };

  const logoActual = candidatos[indice] || '';
  const etiqueta = fallbackText || obtenerInicialesLogo(nombre);

  if (!logoActual || usarFallback) {
    return (
      <div
        className={className}
        title={title || normalizarNombreLogo(nombre)}
        style={{
          width: size,
          height: size,
          borderRadius,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          background: 'linear-gradient(135deg, rgba(0,122,255,0.12), rgba(52,199,89,0.12))',
          border: '1px solid rgba(0,0,0,0.08)',
          color: 'var(--azul-electrico)',
          fontWeight: '900',
          fontSize: Math.max(10, Math.round(size * 0.32)),
          flexShrink: 0,
          ...style,
        }}
      >
        {etiqueta}
      </div>
    );
  }

  return (
    <div
      className={className}
      title={title || normalizarNombreLogo(nombre)}
      style={{
        width: size,
        height: size,
        borderRadius,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        background: 'rgba(255,255,255,0.9)',
        border: '1px solid rgba(0,0,0,0.08)',
        flexShrink: 0,
        ...style,
      }}
    >
      <img
        src={logoActual}
        alt={title || normalizarNombreLogo(nombre)}
        onError={() => setIntento(
          indice < candidatos.length - 1
            ? { firma, indice: indice + 1, fallback: false }
            : { firma, indice, fallback: true }
        )}
        style={{ width: '100%', height: '100%', objectFit }}
      />
    </div>
  );
}

export default LogoAvatar;