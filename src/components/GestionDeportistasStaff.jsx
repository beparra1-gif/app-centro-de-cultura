import { useEffect, useMemo, useState } from 'react';
import { CalendarOff } from 'lucide-react';
import * as api from '../api/client';
import InformeDeudaPanel from './InformeDeudaPanel';
import { SolicitudBajaStaff, SolicitudJugadorStaff } from './SolicitudesJugador';
import { useJugadoresDeCategoriasAsignadas } from '../utils/categoriasStaff';
import { normalizarRutTesoreria as normalizarRutParaComparar } from '../utils/tesoreriaCuentas';
import { soloActivos } from '../utils/estadoActivo';

// Informe de pagos del staff: solo estados por mes de sus categorías, sin montos
// (el servidor nunca le envía dinero; lo publica Tesorería).
function InformePagosStaff() {
  const [datos, setDatos] = useState(null);
  useEffect(() => {
    api.informePagosAPI.getEstados()
      .then((d) => setDatos({ ...d, filas: (d.filas || []).map((f) => ({ ...f, id: f.rut, montoDeuda: 0 })) }))
      .catch((e) => setDatos({ error: e.message, filas: [] }));
  }, []);
  if (!datos) return <p className="tc-vacio">Cargando informe…</p>;
  if (datos.error) return <p className="tc-vacio">No se pudo cargar el informe: {datos.error}</p>;
  if (!datos.filas.length) return <p className="tc-vacio">Aún no hay informe de pagos publicado por Tesorería.</p>;
  return <InformeDeudaPanel filasPrecalculadas={datos.filas} sinMontos actualizado={datos.actualizado} />;
}

// Ausencias vigentes de las categorías del staff; para avisar una nueva se abre la ficha.
function AusenciasStaff({ jugadores, onAbrirFicha }) {
  const [ausencias, setAusencias] = useState(null);
  const [rutElegido, setRutElegido] = useState('');
  useEffect(() => {
    api.ausenciasAPI.getActivas().then((d) => setAusencias(Array.isArray(d) ? d : [])).catch(() => setAusencias([]));
  }, []);
  const rutsPropios = useMemo(() => new Set(jugadores.map((j) => normalizarRutParaComparar(j.rut))), [jugadores]);
  const propias = (ausencias || []).filter((a) => rutsPropios.has(normalizarRutParaComparar(a.rut_jugador)));

  return (
    <div className="card" style={{ borderRadius: 'var(--radius-lg)' }}>
      <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: '8px' }}><CalendarOff size={18} /> Ausencias prolongadas</h3>
      <p style={{ fontSize: '14px', color: 'var(--texto-secundario)' }}>
        Mientras dure la ausencia el deportista no se puede citar y aparece marcado en Pasar Lista.
      </p>
      <div className="form-group">
        <label htmlFor="ausencia-deportista">Avisar ausencia de</label>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <select id="ausencia-deportista" className="form-input" style={{ flex: '1 1 220px' }} value={rutElegido} onChange={(e) => setRutElegido(e.target.value)}>
            <option value="">Elige deportista…</option>
            {jugadores.map((j) => <option key={j.rut} value={j.rut}>{j.nombre} · {j.categoria || 'Sin categoría'}</option>)}
          </select>
          <button type="button" className="btn-primary" disabled={!rutElegido} onClick={() => onAbrirFicha(rutElegido)}>Abrir ficha para avisar</button>
        </div>
      </div>
      <h4 style={{ marginBottom: '8px' }}>Vigentes ({propias.length})</h4>
      {ausencias === null && <p className="tc-vacio">Cargando…</p>}
      {ausencias !== null && !propias.length && <p className="tc-vacio">No hay ausencias vigentes en tus categorías.</p>}
      {propias.map((a) => (
        <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', padding: '10px 0', borderTop: '1px solid var(--borde-suave)', flexWrap: 'wrap' }}>
          <div>
            <strong style={{ display: 'block', fontSize: '14px' }}>{[a.nombres, a.apellido_paterno].filter(Boolean).join(' ')}</strong>
            <span style={{ fontSize: '13px', color: 'var(--texto-secundario)' }}>
              {a.categoria} · {a.motivo} · hasta {String(a.fecha_fin).slice(0, 10).split('-').reverse().join('-')}
            </span>
          </div>
          <button type="button" className="btn-secondary" onClick={() => onAbrirFicha(a.rut_jugador)}>Ver ficha</button>
        </div>
      ))}
    </div>
  );
}

const PESTANAS = [
  ['fichas', 'Fichas'],
  ['nuevo', 'Nuevo deportista'],
  ['baja', 'Solicitar baja'],
  ['ausencias', 'Ausencias'],
  ['pagos', 'Pagos'],
];

// Menú "Deportistas" del staff: listado/fichas con filtros, altas, bajas,
// ausencias e informe de pagos sin montos, todo en un solo lugar.
export default function GestionDeportistasStaff({ usuarioAutenticado, pupilos, jugadoresActivos, onSeleccionarPupilo, fichas }) {
  const [vista, setVista] = useState('fichas');
  const jugadores = useJugadoresDeCategoriasAsignadas(usuarioAutenticado, pupilos);
  const filasJugadores = useJugadoresDeCategoriasAsignadas(usuarioAutenticado, jugadoresActivos);
  const abrirFicha = (rut) => {
    const j = jugadores.find((p) => normalizarRutParaComparar(p.rut) === normalizarRutParaComparar(rut));
    if (j) onSeleccionarPupilo(j);
    setVista('fichas');
  };

  return (
    <div className="fade-in">
      <div className="segment-control mb-20" role="tablist" aria-label="Gestión de deportistas">
        {PESTANAS.map(([id, etiqueta]) => (
          <button key={id} type="button" role="tab" aria-selected={vista === id} className={`segment-btn ${vista === id ? 'active' : ''}`} onClick={() => setVista(id)}>{etiqueta}</button>
        ))}
      </div>
      {vista === 'fichas' && fichas}
      {vista === 'nuevo' && <SolicitudJugadorStaff />}
      {vista === 'baja' && <SolicitudBajaStaff jugadores={soloActivos(filasJugadores)} />}
      {vista === 'ausencias' && <AusenciasStaff jugadores={jugadores} onAbrirFicha={abrirFicha} />}
      {vista === 'pagos' && <InformePagosStaff />}
    </div>
  );
}
