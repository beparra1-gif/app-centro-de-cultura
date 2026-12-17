import { useState } from 'react';
import { HeartPulse, Phone } from 'lucide-react';
import { tieneAlergias } from '../utils/alertasStaff';

// Datos de salud y contacto de emergencia a mano (Pasar Lista, Citaciones).
// jugador = fila de jugadores (alergias, prevision, tipo_sangre, *_emergencia).
export default function FichaMedicaRapida({ jugador }) {
  const [abierta, setAbierta] = useState(false);
  if (!jugador) return null;
  const alergias = tieneAlergias(jugador.alergias);
  const tel = String(jugador.num_emergencia || '').replace(/[^\d+]/g, '');
  const filas = [
    ['Alergias', jugador.alergias || 'Sin registro'],
    ['Previsión', jugador.prevision || 'Sin registro'],
    ['Tipo de sangre', jugador.tipo_sangre || 'Sin registro'],
    ['Emergencia', [jugador.nombre_emergencia, jugador.parentesco_emergencia && `(${jugador.parentesco_emergencia})`].filter(Boolean).join(' ') || 'Sin registro'],
  ];
  return (
    <div style={{ fontSize: '13px' }} onMouseDown={(e) => e.stopPropagation()} onTouchStart={(e) => e.stopPropagation()}>
      <button
        type="button"
        aria-expanded={abierta}
        onClick={() => setAbierta((v) => !v)}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: '5px', minHeight: '32px', padding: '4px 10px',
          borderRadius: 'var(--radius-pill)', cursor: 'pointer', fontSize: '12px', fontWeight: '800',
          border: `1px solid ${alergias ? 'var(--rojo-alerta)' : 'var(--borde-suave)'}`,
          background: alergias ? 'rgba(255,59,48,0.08)' : 'transparent',
          color: alergias ? 'var(--rojo-alerta)' : 'var(--texto-secundario)',
        }}
      >
        <HeartPulse size={14} /> {alergias ? 'Salud · alergias' : 'Salud'}
      </button>
      {abierta && (
        <dl style={{ margin: '8px 0 0', display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 10px' }}>
          {filas.map(([k, v]) => (
            <div key={k} style={{ display: 'contents' }}>
              <dt style={{ fontWeight: '800', color: 'var(--texto-secundario)' }}>{k}</dt>
              <dd style={{ margin: 0, color: 'var(--texto-principal)' }}>{v}</dd>
            </div>
          ))}
          {tel && (
            <dd style={{ gridColumn: '1 / -1', margin: '4px 0 0' }}>
              <a href={`tel:${tel}`} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontWeight: '800', color: 'var(--azul-electrico)' }}>
                <Phone size={14} /> Llamar a emergencia
              </a>
            </dd>
          )}
        </dl>
      )}
    </div>
  );
}
