import { useState } from 'react';
import { Trash2, Upload } from 'lucide-react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import { absolutizarLogoUrl } from '../utils/logoResolver';
import { esUrlImagen } from '../utils/contenidoMultimedia';
import { subirImagenTorneo } from '../utils/torneoFixture';

// Fotos por jornada: lo recomendado es un enlace al álbum completo (Google
// Drive / Google Fotos) para descargar en alta resolución, y subir acá solo
// algunas destacadas (máx. 5 MB c/u).
export default function TorneoFotosManager({ idTorneo, fotos = [], jornadas = [], onCambio }) {
  const [jornada, setJornada] = useState(jornadas[0] || '');
  const [enlace, setEnlace] = useState('');
  const [titulo, setTitulo] = useState('');
  const [subiendo, setSubiendo] = useState(false);

  const agregar = async (url, tituloFoto) => {
    await api.torneosAPI.fotos.create(idTorneo, { jornada, url, titulo: tituloFoto });
  };

  const subirArchivos = async (archivos) => {
    if (!archivos?.length) return;
    setSubiendo(true);
    try {
      for (const archivo of archivos) {
        await agregar(await subirImagenTorneo(archivo, idTorneo), '');
      }
      showToast({ message: `${archivos.length} foto(s) agregada(s).`, type: 'success' });
      await onCambio?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo subir la foto.', type: 'error' });
    } finally {
      setSubiendo(false);
    }
  };

  const agregarEnlace = async () => {
    if (!/^https?:\/\//i.test(enlace.trim())) {
      showToast({ message: 'Pega el enlace completo del álbum (https://...).', type: 'error' });
      return;
    }
    try {
      await agregar(enlace.trim(), titulo.trim() || `Álbum ${jornada}`.trim());
      setEnlace('');
      setTitulo('');
      await onCambio?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo guardar el enlace.', type: 'error' });
    }
  };

  const quitar = async (foto) => {
    try {
      await api.torneosAPI.fotos.remove(idTorneo, foto.id);
      await onCambio?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo quitar.', type: 'error' });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div className="form-group" style={{ marginBottom: 0 }}>
        <label>Jornada</label>
        <input className="form-input" list={`jornadas-${idTorneo}`} value={jornada} onChange={(e) => setJornada(e.target.value)} placeholder="Ej: Fecha 1" />
        <datalist id={`jornadas-${idTorneo}`}>{jornadas.map((j) => <option key={j} value={j} />)}</datalist>
      </div>
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
        <input className="form-input" style={{ flex: '2 1 220px', margin: 0 }} value={enlace} onChange={(e) => setEnlace(e.target.value)} placeholder="Enlace del álbum (Google Drive / Fotos)" />
        <input className="form-input" style={{ flex: '1 1 140px', margin: 0 }} value={titulo} onChange={(e) => setTitulo(e.target.value)} placeholder="Título (opcional)" />
        <button type="button" className="btn-secondary" style={{ width: 'auto' }} onClick={agregarEnlace}>Agregar álbum</button>
      </div>
      <label className="btn-secondary" style={{ width: 'auto', alignSelf: 'flex-start', cursor: subiendo ? 'wait' : 'pointer' }}>
        <Upload size={14} /> {subiendo ? 'Subiendo...' : 'Subir fotos destacadas'}
        <input type="file" accept="image/png,image/jpeg,image/webp" multiple hidden disabled={subiendo} onChange={(e) => { subirArchivos([...e.target.files]); e.target.value = ''; }} />
      </label>
      {fotos.length > 0 && (
        <div className="tm-fotos">
          {fotos.map((f) => (
            <div key={f.id} style={{ position: 'relative' }}>
              {esUrlImagen(absolutizarLogoUrl(f.url))
                ? <img src={absolutizarLogoUrl(f.url)} alt="" style={{ width: '100%', aspectRatio: '4/3', objectFit: 'cover', borderRadius: 'var(--radius-md)' }} />
                : <a href={f.url} target="_blank" rel="noreferrer" className="tm-album" style={{ minHeight: '60px' }}>{f.titulo || 'Álbum'}</a>}
              <span className="text-caption">{f.jornada || 'General'}</span>
              <button type="button" onClick={() => quitar(f)} aria-label="Quitar foto" style={{ position: 'absolute', top: 4, right: 4, background: 'rgba(255,255,255,0.9)', border: 'none', borderRadius: '999px', padding: '6px', cursor: 'pointer', color: '#b91c1c' }}>
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
