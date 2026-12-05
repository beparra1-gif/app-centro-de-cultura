import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ImagePlus, Plus, Search, X } from 'lucide-react';
import * as api from '../api/client';
import LogoAvatar from './LogoAvatar';
import { showToast } from '../utils/toast';
import { armarOpcionesClubes } from '../utils/directorioClubes';
import { esNuestroClub, normalizarSlugLogo } from '../utils/logoResolver';
import { sugerirColoresDeLogo } from '../utils/coloresLogo';
import { subirImagenTorneo } from '../utils/torneoFixture';

const NUESTRO_CLUB = { nombre: 'Centro de Cultura Física', logoUrl: '/logos/club-logo.png' };

// Ventana "Agregar equipos" del torneo: todos los clubes con logo (directorio
// + logos subidos), o un club nuevo con su logo que queda en el directorio.
// Al elegir un club se marcan las categorías en que participa y se sugieren
// sus colores a partir del logo.
export default function ClubesTorneoModal({ idTorneo, categorias = [], esperados = {}, equipos = [], onCerrar, onAgregado }) {
  const [opciones, setOpciones] = useState(null);
  const [busqueda, setBusqueda] = useState('');
  const [elegido, setElegido] = useState(null); // { nombre, logoUrl, idClub }
  const [nuevo, setNuevo] = useState(null); // { nombre, logoUrl } mientras se crea un club
  const [cats, setCats] = useState(new Set());
  const [colores, setColores] = useState(['#0b2a5b', '#1e88e5']);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    Promise.allSettled([api.clubesAPI.getAll(), api.assetsAPI.listLogos()]).then(([c, l]) => {
      setOpciones(armarOpcionesClubes({
        clubes: c.status === 'fulfilled' && Array.isArray(c.value) ? c.value : [],
        logos: l.status === 'fulfilled' ? l.value?.logos || [] : [],
        extra: [NUESTRO_CLUB],
      }));
    });
  }, []);

  const porCategoria = useMemo(() => equipos.reduce((m, e) => m.set(e.categoria, (m.get(e.categoria) || 0) + 1), new Map()), [equipos]);
  const yaInscrito = (nombre, cat) => equipos.some((e) => normalizarSlugLogo(e.nombre_equipo) === normalizarSlugLogo(nombre) && (e.categoria || '') === cat);

  const q = normalizarSlugLogo(busqueda);
  const visibles = (opciones || []).filter((o) => !q || normalizarSlugLogo(o.nombre).includes(q));

  const elegir = async (club) => {
    setElegido(club);
    setCats(new Set(categorias.filter((c) => !yaInscrito(club.nombre, c))));
    setColores(['#0b2a5b', '#1e88e5']);
    const sugeridos = await sugerirColoresDeLogo(club.logoUrl);
    if (sugeridos) setColores([sugeridos[0], sugeridos[1] || sugeridos[0]]);
  };

  const subirLogoNuevo = async (archivo) => {
    if (!archivo) return;
    setOcupado(true);
    try {
      const url = await subirImagenTorneo(archivo, idTorneo);
      setNuevo((n) => ({ ...n, logoUrl: url }));
    } catch (error) {
      showToast({ message: error.message || 'No se pudo subir el logo.', type: 'error' });
    } finally {
      setOcupado(false);
    }
  };

  const guardarClubNuevo = async () => {
    const nombre = nuevo.nombre.trim();
    if (nombre.length < 2) { showToast({ message: 'Escribe el nombre del club.', type: 'error' }); return; }
    if ((opciones || []).some((o) => normalizarSlugLogo(o.nombre) === normalizarSlugLogo(nombre))) {
      showToast({ message: `"${nombre}" ya está en la lista: búscalo y elígelo.`, type: 'error' });
      return;
    }
    setOcupado(true);
    try {
      const club = await api.clubesAPI.create({ nombre_club: nombre, logo_url: nuevo.logoUrl || null });
      const opcion = { nombre, logoUrl: nuevo.logoUrl || '', idClub: club?.id_club };
      setOpciones((prev) => [...(prev || []), opcion].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')));
      setNuevo(null);
      showToast({ message: `"${nombre}" guardado en el directorio de clubes.`, type: 'success' });
      await elegir(opcion);
    } catch (error) {
      showToast({ message: error.message || 'No se pudo guardar el club.', type: 'error' });
    } finally {
      setOcupado(false);
    }
  };

  const agregar = async () => {
    const destino = categorias.length ? [...cats] : [''];
    if (!destino.length) { showToast({ message: 'Marca al menos una categoría.', type: 'error' }); return; }
    setOcupado(true);
    try {
      for (const categoria of destino) {
        await api.torneosAPI.equipos.create(idTorneo, {
          nombre_equipo: elegido.nombre,
          logo_url: elegido.logoUrl || null,
          id_club: elegido.idClub || null,
          categoria,
          es_del_club: esNuestroClub(elegido.nombre),
          color_primario: colores[0],
          color_secundario: colores[1],
        });
      }
      showToast({ message: `${elegido.nombre} agregado${destino[0] ? ` en ${destino.join(', ')}` : ''}.`, type: 'success' });
      setElegido(null);
      setBusqueda('');
      await onAgregado?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo agregar el equipo.', type: 'error' });
    } finally {
      setOcupado(false);
    }
  };

  const titulo = elegido ? elegido.nombre : nuevo ? 'Nuevo club' : 'Agregar equipos';
  return createPortal(
    <div className="fp-fondo" onClick={onCerrar} role="presentation">
      <div className="fp-ventana" role="dialog" aria-modal="true" aria-labelledby="ct-titulo" onClick={(e) => e.stopPropagation()}>
        <header className="fp-cabecera">
          {(elegido || nuevo) && (
            <button type="button" className="fp-cerrar" onClick={() => { setElegido(null); setNuevo(null); }} aria-label="Volver a la lista de clubes"><ChevronLeft size={20} /></button>
          )}
          <div className="fp-cabecera-texto">
            <h3 id="ct-titulo">{titulo}</h3>
            {categorias.length > 0 && (
              <p>{categorias.map((c) => `${c}: ${porCategoria.get(c) || 0}${esperados[c] ? ` de ${esperados[c]}` : ''}`).join(' · ')}</p>
            )}
          </div>
          <button type="button" className="fp-cerrar" onClick={onCerrar} aria-label="Cerrar"><X size={20} /></button>
        </header>
        <div className="fp-cuerpo">
          {!elegido && !nuevo && (
            <>
              <div className="ct-buscar">
                <Search size={16} aria-hidden="true" />
                <input type="search" className="form-input" placeholder="Buscar club..." aria-label="Buscar club" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} />
              </div>
              <button type="button" className="btn-secondary ct-nuevo" onClick={() => setNuevo({ nombre: busqueda, logoUrl: '' })}>
                <Plus size={16} /> Nuevo club con su logo
              </button>
              {!opciones && <p className="text-muted">Cargando clubes…</p>}
              <div className="ct-grilla" role="list" aria-label="Clubes">
                {visibles.map((o) => {
                  const en = categorias.filter((c) => yaInscrito(o.nombre, c));
                  return (
                    <button key={o.nombre} type="button" role="listitem" className="ct-club" onClick={() => elegir(o)}>
                      <LogoAvatar nombre={o.nombre} logoUrl={o.logoUrl} tipo="club" size={52} borderRadius="12px" objectFit="contain" style={{ border: 'none', background: 'transparent' }} />
                      <span>{o.nombre}</span>
                      {en.length > 0 && <small>Ya en {en.join(', ')}</small>}
                    </button>
                  );
                })}
                {opciones && visibles.length === 0 && <p className="text-muted">No hay clubes con ese nombre. Créalo con “Nuevo club”.</p>}
              </div>
            </>
          )}

          {nuevo && (
            <div className="ct-form">
              <div className="form-group">
                <label htmlFor="ct-nombre">Nombre del club</label>
                <input id="ct-nombre" className="form-input" value={nuevo.nombre} onChange={(e) => setNuevo((n) => ({ ...n, nombre: e.target.value }))} placeholder="Ej: Club Deportivo Las Condes" />
              </div>
              <div className="ct-logo-nuevo">
                <LogoAvatar nombre={nuevo.nombre || 'Club'} logoUrl={nuevo.logoUrl} tipo="club" size={72} borderRadius="16px" objectFit="contain" />
                <label className="btn-secondary tc-btn" style={{ cursor: 'pointer' }}>
                  <ImagePlus size={16} /> {nuevo.logoUrl ? 'Cambiar logo' : 'Subir logo'}
                  <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden aria-label="Logo del club" onChange={(e) => { subirLogoNuevo(e.target.files?.[0]); e.target.value = ''; }} />
                </label>
              </div>
              <button type="button" className="btn-electric" onClick={guardarClubNuevo} disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar club'}</button>
            </div>
          )}

          {elegido && (
            <div className="ct-form">
              <div className="ct-elegido">
                <LogoAvatar nombre={elegido.nombre} logoUrl={elegido.logoUrl} tipo="club" size={72} borderRadius="16px" objectFit="contain" style={{ border: 'none', background: 'transparent' }} />
                <strong>{elegido.nombre}</strong>
              </div>
              {categorias.length > 0 && (
                <fieldset className="ct-categorias">
                  <legend>¿En qué categorías participa?</legend>
                  {categorias.map((c) => {
                    const ya = yaInscrito(elegido.nombre, c);
                    return (
                      <label key={c}>
                        <input type="checkbox" disabled={ya} checked={ya || cats.has(c)} onChange={() => setCats((s) => { const n = new Set(s); if (n.has(c)) n.delete(c); else n.add(c); return n; })} />
                        {c} <small>{ya ? 'ya inscrito' : `${porCategoria.get(c) || 0}${esperados[c] ? ` de ${esperados[c]}` : ''} equipos`}</small>
                      </label>
                    );
                  })}
                </fieldset>
              )}
              <fieldset className="ct-colores">
                <legend>Colores del equipo (sugeridos desde el logo)</legend>
                <label><input type="color" value={colores[0]} onChange={(e) => setColores([e.target.value, colores[1]])} aria-label="Color principal" /> Principal</label>
                <label><input type="color" value={colores[1]} onChange={(e) => setColores([colores[0], e.target.value])} aria-label="Color secundario" /> Secundario</label>
              </fieldset>
              <button type="button" className="btn-electric" onClick={agregar} disabled={ocupado}>
                {ocupado ? 'Agregando…' : categorias.length ? `Agregar en ${cats.size} ${cats.size === 1 ? 'categoría' : 'categorías'}` : 'Agregar al torneo'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
