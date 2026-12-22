import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarOff, Download, MessageCircle } from 'lucide-react';
import * as api from '../api/client';
import InformeDeudaPanel from './InformeDeudaPanel';
import { SolicitudBajaStaff, SolicitudJugadorStaff } from './SolicitudesJugador';
import { useJugadoresDeCategoriasAsignadas } from '../utils/categoriasStaff';
import { normalizarRutTesoreria as normalizarRutParaComparar } from '../utils/tesoreriaCuentas';
import { soloActivos } from '../utils/estadoActivo';
import { alertasDeportista } from '../utils/alertasStaff';
import { telefonoParaWhatsApp } from '../utils/codigoActivacion';
import { descargarExcel } from '../utils/exportarDeportistas';
import { nombreCorto } from '../utils/texto';
import { estadoAusencia, fechaCorta, tieneDocumento } from '../utils/ausencias';
import { hoyLocalISO } from '../utils/fechas';

const fechaCl = (f) => (f ? String(f).slice(0, 10).split('-').reverse().join('-') : '');
const linkWhatsapp = (tel, deportista, entrenador) => {
  const numero = telefonoParaWhatsApp(tel);
  if (!numero) return '';
  const texto = `Hola, le escribe ${entrenador || 'el entrenador'} del Club Centro de Cultura Física, por ${deportista}.`;
  return `https://wa.me/${numero}?text=${encodeURIComponent(texto)}`;
};

// Arriba del listado: WhatsApp al apoderado del deportista elegido, alertas
// (faltas seguidas, ficha incompleta, cumpleaños) y descarga de la nómina.
function SeguimientoStaff({ filas, pupiloActivo, entrenador, onAbrirFicha }) {
  const [seguimiento, setSeguimiento] = useState(null);
  useEffect(() => {
    api.asistenciaAPI.seguimientoStaff().then((d) => setSeguimiento(Array.isArray(d) ? d : [])).catch(() => setSeguimiento([]));
  }, []);
  const porRut = useMemo(() => new Map((seguimiento || []).map((x) => [normalizarRutParaComparar(x.rut_jugador), x])), [seguimiento]);
  const conAlertas = useMemo(() => filas
    .map((j) => ({ j, alertas: alertasDeportista(j, porRut.get(normalizarRutParaComparar(j.rut_jugador))?.faltas_seguidas || 0) }))
    .filter((x) => x.alertas.length), [filas, porRut]);
  const telDe = (rut) => porRut.get(normalizarRutParaComparar(rut))?.telefono_apoderado;
  const waActivo = pupiloActivo ? linkWhatsapp(telDe(pupiloActivo.rut), pupiloActivo.nombre, entrenador) : '';

  const descargarNomina = () => descargarExcel('nomina_deportistas.xlsx', {
    columnas: [['categoria', 'Categoría', 12], ['rama', 'Rama', 12], ['apellidos', 'Apellidos', 24], ['nombres', 'Nombres', 22],
      ['rut', 'RUT', 13], ['nacimiento', 'Nacimiento', 12], ['emergencia', 'Contacto emergencia', 28], ['telEmergencia', 'Teléfono emergencia', 16],
      ['alergias', 'Alergias', 24], ['prevision', 'Previsión', 14], ['sangre', 'Tipo de sangre', 12]],
    filas: [...filas]
      .sort((a, b) => String(a.categoria || '').localeCompare(String(b.categoria || ''), 'es') || String(a.apellido_paterno || '').localeCompare(String(b.apellido_paterno || ''), 'es'))
      .map((j) => ({
        categoria: j.categoria || '', rama: j.rama || '', apellidos: [j.apellido_paterno, j.apellido_materno].filter(Boolean).join(' '),
        nombres: j.nombres || '', rut: j.rut_jugador || '', nacimiento: fechaCl(j.fecha_nacimiento),
        emergencia: [j.nombre_emergencia, j.parentesco_emergencia && `(${j.parentesco_emergencia})`].filter(Boolean).join(' '),
        telEmergencia: j.num_emergencia || '', alergias: j.alergias || '', prevision: j.prevision || '', sangre: j.tipo_sangre || '',
      })),
  }, 'Nómina');

  return (
    <div className="card mb-15" style={{ borderRadius: 'var(--radius-md)', padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" className="btn-secondary" style={{ width: 'auto', padding: '8px 12px' }} onClick={descargarNomina}>
          <Download size={14} /> Descargar nómina (Excel)
        </button>
        {pupiloActivo && (waActivo ? (
          <a className="btn-secondary" style={{ width: 'auto', padding: '8px 12px', display: 'inline-flex', alignItems: 'center', gap: '6px' }} href={waActivo} target="_blank" rel="noreferrer">
            <MessageCircle size={14} /> WhatsApp al apoderado de {String(pupiloActivo.nombre || '').split(' ')[0]}
          </a>
        ) : seguimiento && (
          <span style={{ fontSize: '13px', color: 'var(--texto-secundario)' }}>Sin teléfono del apoderado registrado.</span>
        ))}
      </div>
      {conAlertas.length > 0 && (
        <details>
          <summary style={{ cursor: 'pointer', fontWeight: '800', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <AlertTriangle size={15} color="#B45309" /> Para revisar ({conAlertas.length})
          </summary>
          <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0' }}>
            {conAlertas.map(({ j, alertas }) => {
              const wa = linkWhatsapp(telDe(j.rut_jugador), nombreCorto(j), entrenador);
              return (
                <li key={j.rut_jugador} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', padding: '8px 0', borderTop: '1px solid var(--borde-suave)', flexWrap: 'wrap' }}>
                  <div>
                    <strong style={{ fontSize: '14px' }}>{nombreCorto(j)}</strong> <span style={{ fontSize: '12px', color: 'var(--texto-secundario)' }}>{j.categoria}</span>
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '4px' }}>
                      {alertas.map((a) => (
                        <span key={a.tipo} style={{ fontSize: '12px', fontWeight: '800', padding: '2px 8px', borderRadius: 'var(--radius-pill)', background: a.tipo === 'faltas' ? 'rgba(255,59,48,0.1)' : a.tipo === 'cumple' ? 'rgba(52,199,89,0.12)' : 'rgba(255,149,0,0.14)', color: a.tipo === 'faltas' ? 'var(--rojo-alerta)' : a.tipo === 'cumple' ? '#1F7A3A' : '#8A4B00' }}>{a.texto}</span>
                      ))}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button type="button" className="btn-secondary" style={{ width: 'auto', padding: '6px 10px', fontSize: '13px' }} onClick={() => onAbrirFicha(j.rut_jugador)}>Ver ficha</button>
                    {wa && <a className="btn-secondary" style={{ width: 'auto', padding: '6px 10px', fontSize: '13px' }} href={wa} target="_blank" rel="noreferrer" aria-label={`WhatsApp al apoderado de ${nombreCorto(j)}`}><MessageCircle size={14} /></a>}
                  </div>
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </div>
  );
}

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

// Ausencias vigentes de las categorías del staff; para informar una nueva, o
// revisar los documentos y confirmar el alta de una lesión, se abre la ficha.
function AusenciasStaff({ jugadores, onAbrirFicha }) {
  const [ausencias, setAusencias] = useState(null);
  const [rutElegido, setRutElegido] = useState('');
  useEffect(() => {
    api.ausenciasAPI.getActivas().then((d) => setAusencias(Array.isArray(d) ? d : [])).catch(() => setAusencias([]));
  }, []);
  const rutsPropios = useMemo(() => new Set(jugadores.map((j) => normalizarRutParaComparar(j.rut))), [jugadores]);
  const hoy = hoyLocalISO();
  // Primero lo que espera una acción del staff: el alta subida por confirmar.
  const urgencia = (a) => (a.tipo === 'lesion' && tieneDocumento(a, 'alta') ? 0 : a.tipo === 'lesion' ? 1 : 2);
  const propias = (ausencias || [])
    .filter((a) => rutsPropios.has(normalizarRutParaComparar(a.rut_jugador)))
    .sort((a, b) => urgencia(a) - urgencia(b));

  return (
    <div className="card" style={{ borderRadius: 'var(--radius-lg)' }}>
      <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: '8px' }}><CalendarOff size={18} /> Ausencias</h3>
      <p style={{ fontSize: '14px', color: 'var(--texto-secundario)' }}>
        Mientras dure la ausencia el deportista no se puede citar y aparece marcado en Pasar Lista. Una lesión sigue así hasta que revises y confirmes el alta deportiva.
      </p>
      <div className="form-group">
        <label htmlFor="ausencia-deportista">Informar ausencia de</label>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <select id="ausencia-deportista" className="form-input" style={{ flex: '1 1 220px' }} value={rutElegido} onChange={(e) => setRutElegido(e.target.value)}>
            <option value="">Elige deportista…</option>
            {jugadores.map((j) => <option key={j.rut} value={j.rut}>{j.nombre} · {j.categoria || 'Sin categoría'}</option>)}
          </select>
          <button type="button" className="btn-electric" disabled={!rutElegido} onClick={() => onAbrirFicha(rutElegido)}>Abrir ficha para informar</button>
        </div>
      </div>
      <h4 style={{ marginBottom: '8px' }}>Vigentes ({propias.length})</h4>
      {ausencias === null && <p className="tc-vacio">Cargando…</p>}
      {ausencias !== null && !propias.length && <p className="tc-vacio">No hay ausencias vigentes en tus categorías.</p>}
      {propias.map((a) => {
        const altaPorRevisar = a.tipo === 'lesion' && tieneDocumento(a, 'alta');
        const estado = estadoAusencia(a, hoy);
        return (
          <div key={a.id} data-testid="ausencia-staff" className="aus-fila-staff">
            <div style={{ minWidth: 0 }}>
              <strong style={{ display: 'block', fontSize: '14px' }}>{[a.nombres, a.apellido_paterno].filter(Boolean).join(' ')}</strong>
              <span style={{ fontSize: '13px', color: 'var(--texto-secundario)' }}>{a.categoria} · {a.motivo}</span>
              {estado && <span className={`aus-estado-staff ${a.tipo === 'lesion' ? 'lesion' : ''}`}>{a.tipo === 'lesion' ? estado : `${estado} · hasta ${fechaCorta(a.fecha_fin)}`}</span>}
            </div>
            <button type="button" className={altaPorRevisar ? 'btn-electric' : 'btn-secondary'} onClick={() => onAbrirFicha(a.rut_jugador)}>
              {altaPorRevisar ? 'Revisar alta' : 'Ver ficha'}
            </button>
          </div>
        );
      })}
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
export default function GestionDeportistasStaff({ usuarioAutenticado, pupilos, jugadoresActivos, pupiloActivo, onSeleccionarPupilo, fichas, vistaInicial }) {
  const [vista, setVista] = useState(vistaInicial || 'fichas');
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
      {vista === 'fichas' && (
        <>
          <SeguimientoStaff
            filas={soloActivos(filasJugadores)}
            pupiloActivo={pupiloActivo}
            entrenador={[usuarioAutenticado?.nombres, usuarioAutenticado?.apellido_paterno].filter(Boolean).join(' ')}
            onAbrirFicha={abrirFicha}
          />
          {fichas}
        </>
      )}
      {vista === 'nuevo' && <SolicitudJugadorStaff />}
      {vista === 'baja' && <SolicitudBajaStaff jugadores={soloActivos(filasJugadores)} />}
      {vista === 'ausencias' && <AusenciasStaff jugadores={jugadores} onAbrirFicha={abrirFicha} />}
      {vista === 'pagos' && <InformePagosStaff />}
    </div>
  );
}
