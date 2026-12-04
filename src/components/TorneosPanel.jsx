import { useEffect, useState } from 'react';
import { Pencil, Plus, Trash2, Trophy, Upload } from 'lucide-react';
import { showToast } from '../utils/toast';
import { confirmAction } from '../utils/confirmDialog';
import * as api from '../api/client';
import TorneoEquiposManager from './TorneoEquiposManager';
import TorneoPartidosManager from './TorneoPartidosManager';
import TorneoBracket from './TorneoBracket';
import TorneoMuro from './TorneoMuro';
import TorneoInscripciones from './TorneoInscripciones';
import TorneoFotosManager from './TorneoFotosManager';
import TorneoParticipantesManager from './TorneoParticipantesManager';
import TorneoAvisosQR from './TorneoAvisosQR';
import { subirImagenTorneo } from '../utils/torneoFixture';
import { absolutizarLogoUrl } from '../utils/logoResolver';

const categoriasDeTorneo = (t) => String(t?.categorias || '').split(',').map((c) => c.trim()).filter(Boolean);

const PESTANAS_GESTION = [
  ['muro', 'Muro'],
  ['equipos', 'Equipos'],
  ['participantes', 'Deportistas y staff'],
  ['fixture', 'Fixture y resultados'],
  ['inscripciones', 'Costos e inscripciones'],
  ['fotos', 'Fotos'],
  ['avisos', 'Avisos y QR'],
];

const TORNEO_FORM_VACIO = {
  nombre_torneo: '',
  rama: 'Mixta',
  categoria: 'SUB-13',
  fecha_inicio: '',
  fecha_fin: '',
  ubicacion: '',
  organizador: '',
  cantidad_equipos: '',
  tipo: 'interno',
  tipo_formato: 'liga',
  publicar_resultado_en_muro: true,
  logo_url: '',
  categorias: '',
  mostrar_en_portada: false,
};

function TorneosPanel({ puedeGestionar = false }) {
  const [torneos, setTorneos] = useState([]);
  const [cargandoTorneos, setCargandoTorneos] = useState(false);
  const [torneoSeleccionadoId, setTorneoSeleccionadoId] = useState(null);
  const [tabla, setTabla] = useState(null);
  const [cargandoTabla, setCargandoTabla] = useState(false);
  const [equiposTorneo, setEquiposTorneo] = useState([]);
  const [mostrarFormCrear, setMostrarFormCrear] = useState(false);
  const [formTorneo, setFormTorneo] = useState(TORNEO_FORM_VACIO);
  const [creandoTorneo, setCreandoTorneo] = useState(false);
  const [torneoEditandoId, setTorneoEditandoId] = useState(null);
  const [borrandoTorneoId, setBorrandoTorneoId] = useState(null);
  const [generandoCuadroId, setGenerandoCuadroId] = useState(null);
  const [mostrarFinalizarId, setMostrarFinalizarId] = useState(null);
  const [ganadorFinalizar, setGanadorFinalizar] = useState('');
  const [finalizandoTorneo, setFinalizandoTorneo] = useState(false);
  const [pestanaGestion, setPestanaGestion] = useState('muro');
  const [muroVersion, setMuroVersion] = useState(0);
  const [subiendoLogo, setSubiendoLogo] = useState(false);
  const [fotosTorneo, setFotosTorneo] = useState([]);

  const cargarTorneos = async () => {
    setCargandoTorneos(true);
    try {
      const datos = await api.torneosAPI.getAll();
      setTorneos(Array.isArray(datos) ? datos : []);
    } catch (error) {
      showToast({ message: error.message || 'No se pudo cargar la lista de torneos.', type: 'error' });
      setTorneos([]);
    } finally {
      setCargandoTorneos(false);
    }
  };

  useEffect(() => {
    (async () => { await cargarTorneos(); })();
  }, []);

  const cargarTablaYEquipos = async (idTorneo) => {
    setCargandoTabla(true);
    try {
      // Equipos aparte del muro: con sesión de gestión traen los datos de pago.
      const [muro, datosEquipos] = await Promise.all([
        api.torneosAPI.muro(idTorneo),
        api.torneosAPI.equipos.getAll(idTorneo),
      ]);
      const partidos = muro?.partidos || [];
      setTabla({
        partidos: partidos.filter((p) => p.estado_juego === 'finalizado'),
        partidosPendientes: partidos.filter((p) => p.estado_juego !== 'finalizado'),
        posiciones: Object.values(muro?.posiciones || {})[0] || [],
      });
      setFotosTorneo(muro?.fotos || []);
      setEquiposTorneo(Array.isArray(datosEquipos) ? datosEquipos : []);
      setMuroVersion((v) => v + 1);
    } catch (error) {
      showToast({ message: error.message || 'No se pudo cargar la tabla de posiciones.', type: 'error' });
      setTabla(null);
      setEquiposTorneo([]);
    } finally {
      setCargandoTabla(false);
    }
  };

  const seleccionarTorneo = async (idTorneo) => {
    if (torneoSeleccionadoId === idTorneo) {
      setTorneoSeleccionadoId(null);
      setTabla(null);
      setEquiposTorneo([]);
      return;
    }
    setTorneoSeleccionadoId(idTorneo);
    await cargarTablaYEquipos(idTorneo);
  };

  const abrirEditarTorneo = (t) => {
    setFormTorneo({
      nombre_torneo: t.nombre_torneo || '',
      rama: t.rama || 'Mixta',
      categoria: t.categoria || '',
      fecha_inicio: t.fecha_inicio ? String(t.fecha_inicio).slice(0, 10) : '',
      fecha_fin: t.fecha_fin ? String(t.fecha_fin).slice(0, 10) : '',
      ubicacion: t.ubicacion || '',
      organizador: t.organizador || '',
      cantidad_equipos: t.cantidad_equipos ?? '',
      tipo: t.tipo || 'interno',
      tipo_formato: t.tipo_formato || 'liga',
      publicar_resultado_en_muro: t.publicar_resultado_en_muro !== false,
      logo_url: t.logo_url || '',
      categorias: t.categorias || '',
      mostrar_en_portada: Boolean(t.mostrar_en_portada),
    });
    setTorneoEditandoId(t.id_torneo);
    setMostrarFormCrear(true);
  };

  const cerrarFormTorneo = () => {
    setMostrarFormCrear(false);
    setTorneoEditandoId(null);
    setFormTorneo(TORNEO_FORM_VACIO);
  };

  const guardarTorneo = async () => {
    if (!formTorneo.nombre_torneo.trim()) {
      showToast({ message: 'Ponle un nombre al torneo.', type: 'error' });
      return;
    }
    if (formTorneo.tipo === 'externo' && !formTorneo.organizador.trim()) {
      showToast({ message: 'Indica el club u organización que organiza el torneo externo.', type: 'error' });
      return;
    }
    setCreandoTorneo(true);
    try {
      const payload = {
        ...formTorneo,
        cantidad_equipos: formTorneo.cantidad_equipos ? Number(formTorneo.cantidad_equipos) : null,
        fecha_inicio: formTorneo.fecha_inicio || null,
        fecha_fin: formTorneo.fecha_fin || null,
      };
      if (torneoEditandoId) {
        await api.torneosAPI.update(torneoEditandoId, payload);
        showToast({ message: 'Torneo actualizado correctamente.', type: 'success' });
      } else {
        await api.torneosAPI.create(payload);
        showToast({ message: 'Torneo creado correctamente.', type: 'success' });
      }
      cerrarFormTorneo();
      await cargarTorneos();
    } catch (error) {
      showToast({ message: `No se pudo guardar el torneo: ${error.message}`, type: 'error' });
    } finally {
      setCreandoTorneo(false);
    }
  };

  const borrarTorneo = async (t) => {
    const confirmado = await confirmAction({
      title: 'Borrar torneo',
      message: `Esto borra también sus equipos y partidos cargados. ¿Confirmas borrar "${t.nombre_torneo}"?`,
      danger: true,
    });
    if (!confirmado) return;
    setBorrandoTorneoId(t.id_torneo);
    try {
      await api.torneosAPI.delete(t.id_torneo);
      showToast({ message: 'Torneo borrado.', type: 'success' });
      if (torneoSeleccionadoId === t.id_torneo) {
        setTorneoSeleccionadoId(null);
        setTabla(null);
        setEquiposTorneo([]);
      }
      await cargarTorneos();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo borrar el torneo.', type: 'error' });
    } finally {
      setBorrandoTorneoId(null);
    }
  };

  const generarCuadro = async (idTorneo) => {
    setGenerandoCuadroId(idTorneo);
    try {
      await api.torneosAPI.generarCuadro(idTorneo);
      showToast({ message: 'Cuadro generado.', type: 'success' });
      await cargarTablaYEquipos(idTorneo);
      await cargarTorneos();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo generar el cuadro.', type: 'error' });
    } finally {
      setGenerandoCuadroId(null);
    }
  };

  const abrirFinalizarTorneo = (idTorneo, ganadorSugerido) => {
    setMostrarFinalizarId(idTorneo);
    setGanadorFinalizar(ganadorSugerido || '');
  };

  const finalizarTorneo = async (idTorneo) => {
    if (!ganadorFinalizar.trim()) {
      showToast({ message: 'Indica quién ganó el torneo.', type: 'error' });
      return;
    }
    setFinalizandoTorneo(true);
    try {
      await api.torneosAPI.update(idTorneo, { estado: 'finalizado', ganador: ganadorFinalizar.trim() });
      showToast({ message: 'Torneo finalizado.', type: 'success' });
      setMostrarFinalizarId(null);
      await cargarTorneos();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo finalizar el torneo.', type: 'error' });
    } finally {
      setFinalizandoTorneo(false);
    }
  };

  return (
    <div className="mt-20 fade-in">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', marginBottom: '14px' }}>
        <h3 className="section-title" style={{ margin: 0 }}>Torneos</h3>
        {puedeGestionar && (
          <button type="button" className="btn-electric" style={{ width: 'auto', padding: '10px 16px' }} onClick={() => (mostrarFormCrear ? cerrarFormTorneo() : setMostrarFormCrear(true))}>
            <Plus size={16} /> {mostrarFormCrear ? 'Cancelar' : 'Crear torneo'}
          </button>
        )}
      </div>

      {mostrarFormCrear && puedeGestionar && (
        <div className="card mb-15" style={{ borderRadius: 'var(--radius-lg)' }}>
          <h4 className="form-subtitle">{torneoEditandoId ? 'Editar torneo' : 'Nuevo torneo'}</h4>
          <div className="segment-control mb-15" style={{ gap: '6px' }}>
            <button type="button" className={`segment-btn ${formTorneo.tipo === 'interno' ? 'active' : ''}`} onClick={() => setFormTorneo((p) => ({ ...p, tipo: 'interno' }))}>
              Interno (armado por el club)
            </button>
            <button type="button" className={`segment-btn ${formTorneo.tipo === 'externo' ? 'active' : ''}`} onClick={() => setFormTorneo((p) => ({ ...p, tipo: 'externo' }))}>
              Externo
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Nombre *</label>
              <input className="form-input" value={formTorneo.nombre_torneo} onChange={(e) => setFormTorneo((p) => ({ ...p, nombre_torneo: e.target.value }))} placeholder="Ej: Copa Verano 2026" />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Rama</label>
              <select className="form-input" value={formTorneo.rama} onChange={(e) => setFormTorneo((p) => ({ ...p, rama: e.target.value }))}>
                <option>Mixta</option>
                <option>Femenina</option>
                <option>Masculina</option>
              </select>
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Categoría</label>
              <input className="form-input" value={formTorneo.categoria} onChange={(e) => setFormTorneo((p) => ({ ...p, categoria: e.target.value }))} placeholder="Ej: SUB-15" />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Fecha inicio</label>
              <input type="date" className="form-input" value={formTorneo.fecha_inicio} onChange={(e) => setFormTorneo((p) => ({ ...p, fecha_inicio: e.target.value }))} />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Fecha fin</label>
              <input type="date" className="form-input" value={formTorneo.fecha_fin} onChange={(e) => setFormTorneo((p) => ({ ...p, fecha_fin: e.target.value }))} />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Ubicación</label>
              <input className="form-input" value={formTorneo.ubicacion} onChange={(e) => setFormTorneo((p) => ({ ...p, ubicacion: e.target.value }))} placeholder="Ej: Gimnasio CCF" />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>{formTorneo.tipo === 'externo' ? 'Club/organización organizadora *' : 'Organizador'}</label>
              <input className="form-input" value={formTorneo.organizador} onChange={(e) => setFormTorneo((p) => ({ ...p, organizador: e.target.value }))} placeholder={formTorneo.tipo === 'externo' ? 'Ej: Liga Regional de Básquetbol' : 'Centro de Cultura Física'} />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Cantidad de equipos</label>
              <input type="number" min="2" className="form-input" value={formTorneo.cantidad_equipos} onChange={(e) => setFormTorneo((p) => ({ ...p, cantidad_equipos: e.target.value }))} />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Formato</label>
              <div className="segment-control" style={{ gap: '6px' }}>
                <button type="button" className={`segment-btn ${formTorneo.tipo_formato === 'liga' ? 'active' : ''}`} onClick={() => setFormTorneo((p) => ({ ...p, tipo_formato: 'liga' }))}>
                  Liga
                </button>
                <button type="button" className={`segment-btn ${formTorneo.tipo_formato === 'eliminacion_directa' ? 'active' : ''}`} onClick={() => setFormTorneo((p) => ({ ...p, tipo_formato: 'eliminacion_directa' }))}>
                  Eliminación directa
                </button>
              </div>
            </div>
          </div>
          <div className="form-group" style={{ margin: '10px 0 0' }}>
            <label>Categorías del torneo (separadas por coma)</label>
            <input className="form-input" value={formTorneo.categorias} onChange={(e) => setFormTorneo((p) => ({ ...p, categorias: e.target.value }))} placeholder="Ej: U-13, U-15, U-18 (vacío = una sola categoría)" />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '10px', flexWrap: 'wrap' }}>
            {formTorneo.logo_url && <img src={absolutizarLogoUrl(formTorneo.logo_url)} alt="Logo del torneo" style={{ width: 48, height: 48, objectFit: 'contain', borderRadius: 8 }} />}
            <label className="btn-secondary" style={{ width: 'auto', cursor: 'pointer' }}>
              <Upload size={14} /> {subiendoLogo ? 'Subiendo...' : (formTorneo.logo_url ? 'Cambiar logo' : 'Subir logo del torneo (opcional)')}
              <input
                type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={subiendoLogo}
                onChange={async (e) => {
                  const archivo = e.target.files?.[0];
                  e.target.value = '';
                  if (!archivo) return;
                  setSubiendoLogo(true);
                  try {
                    const url = await subirImagenTorneo(archivo, torneoEditandoId);
                    setFormTorneo((p) => ({ ...p, logo_url: url }));
                  } catch (error) {
                    showToast({ message: error.message || 'No se pudo subir el logo.', type: 'error' });
                  } finally {
                    setSubiendoLogo(false);
                  }
                }}
              />
            </label>
            {formTorneo.logo_url && (
              <button type="button" className="btn-volver-texto" onClick={() => setFormTorneo((p) => ({ ...p, logo_url: '' }))}>Quitar logo</button>
            )}
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '10px', fontSize: '12px', fontWeight: '700' }}>
            <input type="checkbox" checked={formTorneo.mostrar_en_portada} onChange={(e) => setFormTorneo((p) => ({ ...p, mostrar_en_portada: e.target.checked }))} />
            Mostrar en la portada: habilita el botón de acceso al torneo para jugadores, staff y visitas
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '10px', fontSize: '12px', fontWeight: '700' }}>
            <input type="checkbox" checked={formTorneo.publicar_resultado_en_muro} onChange={(e) => setFormTorneo((p) => ({ ...p, publicar_resultado_en_muro: e.target.checked }))} />
            Publicar resultado final en el Muro (quién sale campeón)
          </label>
          <button className="btn-electric mt-15" onClick={guardarTorneo} disabled={creandoTorneo}>
            {creandoTorneo ? 'Guardando...' : (torneoEditandoId ? 'Guardar cambios' : 'Guardar torneo')}
          </button>
        </div>
      )}

      {cargandoTorneos && <p className="text-muted">Cargando torneos...</p>}
      {!cargandoTorneos && torneos.length === 0 && (
        <p className="text-muted text-center italic">Todavía no hay torneos creados.</p>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {torneos.map((t) => {
          const abierto = torneoSeleccionadoId === t.id_torneo;
          return (
            <div key={t.id_torneo} className="card" style={{ borderRadius: 'var(--radius-lg)', padding: 0, overflow: 'hidden' }}>
              <div style={{ width: '100%', boxSizing: 'border-box', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', padding: '14px 16px', background: abierto ? 'rgba(0,122,255,0.06)' : 'transparent' }}>
                <button
                  type="button"
                  onClick={() => seleccionarTorneo(t.id_torneo)}
                  style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: '10px', padding: 0, background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left' }}
                >
                  <Trophy size={18} color="var(--azul-electrico)" strokeWidth={1.5} />
                  <span>
                    <strong style={{ display: 'block', fontSize: '14px' }}>{t.nombre_torneo}</strong>
                    <span style={{ fontSize: '11px', color: 'var(--texto-secundario)', fontWeight: '700' }}>
                      {t.rama || 'General'} · {t.categoria || 'General'} · {t.estado || 'activo'} · {t.tipo === 'externo' ? `Externo (${t.organizador || 'sin organizador'})` : 'Interno'}
                    </span>
                  </span>
                </button>
                {puedeGestionar && (
                  <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={() => abrirEditarTorneo(t)}
                      title="Editar torneo"
                      style={{ padding: '7px 10px', background: 'var(--azul-electrico)', color: 'white', border: 'none', borderRadius: 'var(--radius-sm)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={() => borrarTorneo(t)}
                      disabled={borrandoTorneoId === t.id_torneo}
                      title="Borrar torneo"
                      style={{ padding: '7px 10px', background: 'rgba(239,68,68,0.1)', color: '#b91c1c', border: '1px solid rgba(239,68,68,0.35)', borderRadius: 'var(--radius-sm)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                )}
              </div>

              {abierto && (
                <div style={{ padding: '4px 16px 16px 16px' }}>
                  {cargandoTabla && <p className="text-muted">Cargando tabla de posiciones...</p>}

                  {!cargandoTabla && puedeGestionar && (
                    <div className="tm-pestanas mb-15" role="tablist" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))' }}>
                      {PESTANAS_GESTION.map(([id, label]) => (
                        <button key={id} type="button" role="tab" aria-selected={pestanaGestion === id} className={`tm-pestana ${pestanaGestion === id ? 'active' : ''}`} onClick={() => setPestanaGestion(id)}>
                          {label}
                        </button>
                      ))}
                    </div>
                  )}

                  {!cargandoTabla && puedeGestionar && pestanaGestion !== 'muro' && (
                    <div className="card mb-15" style={{ borderRadius: 'var(--radius-md)', background: 'rgba(0,122,255,0.04)' }}>
                      {pestanaGestion === 'equipos' && (
                        <TorneoEquiposManager
                          key={t.id_torneo}
                          idTorneo={t.id_torneo}
                          equipos={equiposTorneo}
                          categorias={categoriasDeTorneo(t)}
                          onEquiposChanged={() => cargarTablaYEquipos(t.id_torneo)}
                        />
                      )}
                      {pestanaGestion === 'inscripciones' && (
                        <TorneoInscripciones
                          key={t.id_torneo}
                          torneo={t}
                          equipos={equiposTorneo}
                          partidos={[...(tabla?.partidos || []), ...(tabla?.partidosPendientes || [])]}
                          onCambio={async () => { await cargarTablaYEquipos(t.id_torneo); await cargarTorneos(); }}
                        />
                      )}
                      {pestanaGestion === 'avisos' && <TorneoAvisosQR key={t.id_torneo} torneo={t} />}
                      {pestanaGestion === 'participantes' && (
                        <TorneoParticipantesManager key={t.id_torneo} torneo={t} onCambio={cargarTorneos} />
                      )}
                      {pestanaGestion === 'fotos' && (
                        <TorneoFotosManager
                          key={t.id_torneo}
                          idTorneo={t.id_torneo}
                          fotos={fotosTorneo}
                          jornadas={[...new Set([...(tabla?.partidos || []), ...(tabla?.partidosPendientes || [])].map((p) => p.jornada).filter(Boolean))]}
                          onCambio={() => cargarTablaYEquipos(t.id_torneo)}
                        />
                      )}
                      {pestanaGestion === 'fixture' && (
                      <div>
                        <TorneoPartidosManager
                          key={t.id_torneo}
                          idTorneo={t.id_torneo}
                          torneo={t}
                          equipos={equiposTorneo}
                          categorias={categoriasDeTorneo(t)}
                          partidosPendientes={tabla?.partidosPendientes || []}
                          onPartidosChanged={() => cargarTablaYEquipos(t.id_torneo)}
                        />
                      </div>
                      )}
                      {pestanaGestion === 'fixture' && (
                        <>
                      {t.tipo_formato === 'eliminacion_directa' && !t.bracket_generado && (
                        <div style={{ marginTop: '16px', paddingTop: '16px', borderTop: '1px dashed var(--borde-suave)' }}>
                          <button
                            className="btn-secondary"
                            style={{ width: 'auto', padding: '10px 14px' }}
                            onClick={() => generarCuadro(t.id_torneo)}
                            disabled={generandoCuadroId === t.id_torneo || equiposTorneo.length < 2}
                          >
                            {generandoCuadroId === t.id_torneo ? 'Generando...' : 'Generar cuadro'}
                          </button>
                          <p className="text-muted" style={{ fontSize: '11px', margin: '6px 0 0' }}>
                            Arma el cuadro con los {equiposTorneo.length} equipos ya agregados — si no es potencia de 2, algunos avanzan directo a la siguiente ronda (pase libre).
                          </p>
                        </div>
                      )}

                      {t.tipo_formato === 'liga' && t.estado !== 'finalizado' && tabla?.posiciones?.length > 0 && (
                        <div style={{ marginTop: '16px', paddingTop: '16px', borderTop: '1px dashed var(--borde-suave)' }}>
                          {mostrarFinalizarId !== t.id_torneo ? (
                            <button className="btn-secondary" style={{ width: 'auto', padding: '10px 14px' }} onClick={() => abrirFinalizarTorneo(t.id_torneo, tabla.posiciones[0]?.nombre)}>
                              Finalizar torneo
                            </button>
                          ) : (
                            <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                              <div className="form-group" style={{ marginBottom: 0 }}>
                                <label style={{ fontSize: '11px' }}>Campeón</label>
                                <input className="form-input" value={ganadorFinalizar} onChange={(e) => setGanadorFinalizar(e.target.value)} />
                              </div>
                              <button className="btn-electric" style={{ width: 'auto', padding: '10px 14px' }} onClick={() => finalizarTorneo(t.id_torneo)} disabled={finalizandoTorneo}>
                                {finalizandoTorneo ? 'Guardando...' : 'Confirmar'}
                              </button>
                              <button className="btn-secondary" style={{ width: 'auto', padding: '10px 14px' }} onClick={() => setMostrarFinalizarId(null)}>
                                Cancelar
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                        </>
                      )}
                    </div>
                  )}

                  {t.tipo_formato === 'eliminacion_directa' ? (
                    <TorneoBracket
                      partidos={[
                        ...(tabla?.partidos || []).map((p) => ({ ...p, estado_juego: 'finalizado' })),
                        ...(tabla?.partidosPendientes || []),
                      ]}
                    />
                  ) : (
                    (!puedeGestionar || pestanaGestion === 'muro') && <TorneoMuro key={`${t.id_torneo}-${muroVersion}`} idTorneo={t.id_torneo} />
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default TorneosPanel;
