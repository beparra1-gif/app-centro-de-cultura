import { useEffect, useState } from 'react';
import { ImagePlus, Plus, Trash2 } from 'lucide-react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import { absolutizarLogoUrl } from '../utils/logoResolver';

const REDES = [['instagram', 'Instagram'], ['facebook', 'Facebook'], ['tiktok', 'TikTok'], ['youtube', 'YouTube'], ['web', 'Sitio web']];

const subirFoto = async (archivo) => {
  const formData = new FormData();
  formData.append('nombre', `conocenos-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  formData.append('tipo', 'conocenos');
  formData.append('archivo', archivo);
  return (await api.assetsAPI.uploadLogo(formData))?.url || '';
};

// Editor de la página pública "Conócenos" (solo super admin). Lo que quede
// vacío no aparece en la página.
export default function ConocenosEditor() {
  const [d, setD] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [subiendo, setSubiendo] = useState(false);

  useEffect(() => {
    api.conocenosAPI.get().then(setD).catch((e) => showToast({ message: e.message, type: 'error' }));
  }, []);

  if (!d) return <p className="text-muted">Cargando...</p>;
  const campo = (k) => (e) => setD({ ...d, [k]: e.target.value });
  const lista = (k, i, sub) => (e) => setD({ ...d, [k]: d[k].map((x, j) => (j === i ? { ...x, [sub]: e.target.value } : x)) });
  const quitar = (k, i) => setD({ ...d, [k]: d[k].filter((_, j) => j !== i) });

  const agregarFotos = async (archivos) => {
    setSubiendo(true);
    try {
      const nuevas = [];
      for (const a of archivos) nuevas.push({ url: await subirFoto(a), titulo: '' });
      setD((x) => ({ ...x, fotos: [...x.fotos, ...nuevas.filter((f) => f.url)] }));
    } catch (e) {
      showToast({ message: e.message || 'No se pudo subir la foto.', type: 'error' });
    } finally {
      setSubiendo(false);
    }
  };

  const guardar = async () => {
    setGuardando(true);
    try {
      setD(await api.conocenosAPI.update(d));
      showToast({ message: 'Página Conócenos actualizada.', type: 'success' });
    } catch (e) {
      showToast({ message: e.message, type: 'error' });
    } finally {
      setGuardando(false);
    }
  };

  return (
    <div className="card conocenos-editor">
      <h3 style={{ marginTop: 0 }}>Página Conócenos</h3>
      <p className="text-caption">Es la página pública del club. Lo que dejes vacío no se muestra.</p>

      <label>Descripción corta<textarea className="form-input" rows={2} value={d.descripcion} onChange={campo('descripcion')} /></label>
      <label>Historia del club<textarea className="form-input" rows={6} value={d.historia} onChange={campo('historia')} placeholder="Desde 1921..." /></label>

      <h4>Contacto</h4>
      <label>WhatsApp<input className="form-input" value={d.whatsapp} onChange={campo('whatsapp')} placeholder="+56 9 ..." /></label>
      <label>Correo<input className="form-input" type="email" value={d.correo} onChange={campo('correo')} /></label>
      <label>Dirección (se muestra con mapa)<input className="form-input" value={d.direccion} onChange={campo('direccion')} /></label>

      <h4>Directorio</h4>
      {d.directorio.map((x, i) => (
        <div key={i} className="conocenos-editor-fila">
          <input className="form-input" aria-label="Cargo" placeholder="Cargo" value={x.cargo} onChange={lista('directorio', i, 'cargo')} />
          <input className="form-input" aria-label="Nombre" placeholder="Nombre" value={x.nombre} onChange={lista('directorio', i, 'nombre')} />
          <button type="button" className="btn-secondary" aria-label="Quitar" onClick={() => quitar('directorio', i)}><Trash2 size={16} /></button>
        </div>
      ))}
      <button type="button" className="btn-secondary" onClick={() => setD({ ...d, directorio: [...d.directorio, { cargo: '', nombre: '' }] })}><Plus size={16} /> Agregar cargo</button>

      <h4>Redes sociales</h4>
      {REDES.map(([k, t]) => (
        <label key={k}>{t}<input className="form-input" type="url" placeholder="https://..." value={d.redes?.[k] || ''} onChange={(e) => setD({ ...d, redes: { ...d.redes, [k]: e.target.value } })} /></label>
      ))}

      <h4>Fotos</h4>
      <div className="conocenos-editor-fotos">
        {d.fotos.map((f, i) => (
          <div key={f.url} className="conocenos-editor-foto">
            <img src={absolutizarLogoUrl(f.url)} alt="" />
            <input className="form-input" placeholder="Título (opcional)" aria-label="Título de la foto" value={f.titulo} onChange={lista('fotos', i, 'titulo')} />
            <button type="button" className="btn-secondary" aria-label="Quitar foto" onClick={() => quitar('fotos', i)}><Trash2 size={16} /></button>
          </div>
        ))}
      </div>
      <label className="btn-secondary" style={{ display: 'inline-flex', gap: '6px', alignItems: 'center', cursor: 'pointer', width: 'auto' }}>
        <ImagePlus size={16} /> {subiendo ? 'Subiendo...' : 'Agregar fotos'}
        <input type="file" accept="image/png,image/jpeg,image/webp" multiple hidden disabled={subiendo} onChange={(e) => { agregarFotos([...e.target.files]); e.target.value = ''; }} />
      </label>

      <h4>Otras secciones</h4>
      <p className="text-caption">Por ejemplo: Ramas y categorías, Horarios de entrenamiento, Logros, Cómo inscribirse.</p>
      {d.secciones.map((x, i) => (
        <div key={i} className="conocenos-editor-seccion">
          <input className="form-input" placeholder="Título" aria-label="Título de la sección" value={x.titulo} onChange={lista('secciones', i, 'titulo')} />
          <textarea className="form-input" rows={4} placeholder="Texto" aria-label="Texto de la sección" value={x.texto} onChange={lista('secciones', i, 'texto')} />
          <button type="button" className="btn-secondary" onClick={() => quitar('secciones', i)}><Trash2 size={16} /> Quitar sección</button>
        </div>
      ))}
      <button type="button" className="btn-secondary" onClick={() => setD({ ...d, secciones: [...d.secciones, { titulo: '', texto: '' }] })}><Plus size={16} /> Agregar sección</button>

      <button type="button" className="btn-electric mt-20" onClick={guardar} disabled={guardando || subiendo}>{guardando ? 'Guardando...' : 'Guardar página'}</button>
    </div>
  );
}
