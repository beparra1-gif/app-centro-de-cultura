import { useRef, useState } from 'react';
import { Palette, Plus, Trash2 } from 'lucide-react';
import LogoAvatar from './LogoAvatar';
import ClubesTorneoModal from './ClubesTorneoModal';
import { sugerirColoresDeLogo } from '../utils/coloresLogo';
import { absolutizarLogoUrl } from '../utils/logoResolver';
import { showToast } from '../utils/toast';
import { confirmAction } from '../utils/confirmDialog';
import * as api from '../api/client';

// Equipos del torneo: "Agregar equipos" abre la ventana con todos los
// clubes (o uno nuevo con su logo) y las categorías en que participa. Arriba,
// cuántos equipos hay por categoría contra los esperados.
function TorneoEquiposManager({ idTorneo, equipos = [], categorias = [], esperados = {}, onEquiposChanged }) {
  const [ventanaAbierta, setVentanaAbierta] = useState(false);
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

  const sugerirColores = async (equipo) => {
    const colores = await sugerirColoresDeLogo(absolutizarLogoUrl(equipo.logo_url || ''));
    if (!colores) { showToast({ message: 'No pude leer los colores de ese logo.', type: 'error' }); return; }
    try {
      await api.torneosAPI.equipos.update(idTorneo, equipo.id_equipo, { color_primario: colores[0], color_secundario: colores[1] || colores[0] });
      showToast({ message: `Colores de ${equipo.nombre_equipo} tomados del logo.`, type: 'success' });
      if (onEquiposChanged) await onEquiposChanged();
    } catch (error) {
      showToast({ message: error.message || 'No se pudieron guardar los colores.', type: 'error' });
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
      <p className="text-caption" style={{ margin: '0 0 10px' }}>Los dos cuadros de color son los colores del club (principal y secundario): se usan en su acceso, su muro y las imágenes para compartir. La paleta los toma del logo.</p>
      {categorias.length > 0 && (
        <div className="te-cupos" aria-label="Equipos por categoría">
          {categorias.map((c) => {
            const n = equipos.filter((e) => e.categoria === c).length;
            const meta = Number(esperados[c]) || 0;
            return <span key={c} className={meta && n >= meta ? 'completo' : ''}><strong>{c}</strong> {n}{meta ? ` de ${meta}` : ''} equipos</span>;
          })}
        </div>
      )}
      <button type="button" className="btn-electric te-agregar" onClick={() => setVentanaAbierta(true)}>
        <Plus size={16} /> Agregar equipos
      </button>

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
            <button type="button" onClick={() => sugerirColores(eq)} disabled={!eq.logo_url} title="Tomar colores del logo" aria-label={`Tomar colores del logo de ${eq.nombre_equipo}`} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--azul-electrico)', padding: '4px' }}>
              <Palette size={15} />
            </button>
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

      {ventanaAbierta && (
        <ClubesTorneoModal
          idTorneo={idTorneo}
          categorias={categorias}
          esperados={esperados}
          equipos={equipos}
          onCerrar={() => setVentanaAbierta(false)}
          onAgregado={onEquiposChanged}
        />
      )}
    </div>
  );
}

export default TorneoEquiposManager;
