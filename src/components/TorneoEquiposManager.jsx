import { useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import LogoPicker from './LogoPicker';
import LogoAvatar from './LogoAvatar';
import { showToast } from '../utils/toast';
import { confirmAction } from '../utils/confirmDialog';
import * as api from '../api/client';

// Reutiliza LogoPicker tal cual (mismo componente que ya usan Citaciones y
// Resultados para elegir rival) — si el nombre ya existe en el directorio de
// clubes, autocompleta el logo; si es nuevo, LogoPicker ya trae su propio
// botón "+ Guardar en el directorio de clubes".
function TorneoEquiposManager({ idTorneo, equipos = [], categorias = [], onEquiposChanged }) {
  const [nombreNuevo, setNombreNuevo] = useState('');
  const [categoriaNueva, setCategoriaNueva] = useState(categorias[0] || '');
  const [logoNuevo, setLogoNuevo] = useState('');
  const [guardando, setGuardando] = useState(false);
  const temporizadores = useRef({});

  // El selector de color dispara cambios mientras se arrastra: se guarda al soltar (pausa corta).
  const cambiarColor = (equipo, campo, valor) => {
    clearTimeout(temporizadores.current[equipo.id_equipo + campo]);
    temporizadores.current[equipo.id_equipo + campo] = setTimeout(async () => {
      try {
        await api.torneosAPI.equipos.update(idTorneo, equipo.id_equipo, { [campo]: valor });
        if (onEquiposChanged) await onEquiposChanged();
      } catch (error) {
        showToast({ message: error.message || 'No se pudo guardar el color.', type: 'error' });
      }
    }, 700);
  };

  const agregarEquipo = async (nombreOverride, logoOverride) => {
    const nombre = (nombreOverride ?? nombreNuevo).trim();
    if (!nombre) {
      showToast({ message: 'Ponle un nombre al equipo.', type: 'error' });
      return;
    }
    setGuardando(true);
    try {
      await api.torneosAPI.equipos.create(idTorneo, { nombre_equipo: nombre, logo_url: (logoOverride ?? logoNuevo) || null, categoria: categoriaNueva, es_del_club: Boolean(logoOverride) });
      showToast({ message: `${nombre} agregado al torneo.`, type: 'success' });
      setNombreNuevo('');
      setLogoNuevo('');
      if (onEquiposChanged) await onEquiposChanged();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo agregar el equipo.', type: 'error' });
    } finally {
      setGuardando(false);
    }
  };

  const eliminarEquipo = async (equipo) => {
    if (!(await confirmAction({ title: 'Quitar equipo', message: `¿Confirmas quitar a ${equipo.nombre_equipo} de este torneo?`, danger: true }))) return;
    try {
      await api.torneosAPI.equipos.remove(idTorneo, equipo.id_equipo);
      showToast({ message: 'Equipo quitado del torneo.', type: 'success' });
      if (onEquiposChanged) await onEquiposChanged();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo quitar el equipo.', type: 'error' });
    }
  };

  return (
    <div>
      <h5 style={{ margin: '0 0 4px', fontSize: '13px' }}>Equipos del torneo</h5>
      <p className="text-caption" style={{ margin: '0 0 10px' }}>Los dos cuadros de color son los colores del club (principal y secundario): se usan en su acceso, su muro y las imágenes para compartir.</p>

      {equipos.length === 0 && (
        <p className="text-muted italic" style={{ fontSize: '12px' }}>Todavía no hay equipos agregados.</p>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '12px' }}>
        {equipos.map((eq) => (
          <div key={eq.id_equipo} style={{ display: 'flex', alignItems: 'center', gap: '10px', border: '1px solid var(--borde-suave)', borderRadius: 'var(--radius-sm)', padding: '6px 10px' }}>
            <LogoAvatar nombre={eq.nombre_equipo} logoUrl={eq.logo_url} tipo="club" size={28} borderRadius="8px" />
            <span style={{ flex: 1, fontSize: '13px', fontWeight: '700' }}>
              {eq.nombre_equipo}
              {eq.categoria && <span className="text-caption"> · {eq.categoria}</span>}
              {eq.es_del_club && <span className="text-caption"> · del club</span>}
            </span>
            {/* Colores del club: pintan su acceso, su muro y las imágenes para compartir (aplican a todas sus categorías). */}
            <input type="color" className="te-color" aria-label={`Color principal de ${eq.nombre_equipo}`} title="Color principal" defaultValue={eq.color_primario || '#0b2a5b'} key={`p-${eq.color_primario}`} onChange={(e) => cambiarColor(eq, 'color_primario', e.target.value)} />
            <input type="color" className="te-color" aria-label={`Color secundario de ${eq.nombre_equipo}`} title="Color secundario" defaultValue={eq.color_secundario || '#1e88e5'} key={`s-${eq.color_secundario}`} onChange={(e) => cambiarColor(eq, 'color_secundario', e.target.value)} />
            <button
              type="button"
              onClick={() => eliminarEquipo(eq)}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#b91c1c', padding: '4px' }}
              aria-label={`Quitar ${eq.nombre_equipo}`}
            >
              <Trash2 size={15} />
            </button>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 220px' }}>
          <LogoPicker
            label="Nuevo equipo"
            nombre={nombreNuevo}
            onNombre={setNombreNuevo}
            logoUrl={logoNuevo}
            onLogoUrl={setLogoNuevo}
            tipo="club"
            placeholder="Nombre del equipo..."
          />
        </div>
        {categorias.length > 0 && (
          <select className="form-input" style={{ width: 'auto', margin: 0 }} aria-label="Categoría del equipo" value={categoriaNueva} onChange={(e) => setCategoriaNueva(e.target.value)}>
            {categorias.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        )}
        <button className="btn-secondary" style={{ width: 'auto', padding: '10px 14px' }} onClick={() => agregarEquipo()} disabled={guardando}>
          <Plus size={14} /> {guardando ? 'Agregando...' : 'Agregar'}
        </button>
      </div>
      <button
        type="button"
        className="btn-secondary"
        style={{ width: 'auto', padding: '8px 12px', marginTop: '8px', fontSize: '11px' }}
        onClick={() => agregarEquipo('Centro de Cultura Física', '/logos/club-logo.png')}
        disabled={guardando}
      >
        + Es nuestro equipo (Centro de Cultura Física)
      </button>
    </div>
  );
}

export default TorneoEquiposManager;
