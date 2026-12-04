import { Fragment, useState } from 'react';
import { FileSpreadsheet, Plus } from 'lucide-react';
import { showToast } from '../utils/toast';
import * as api from '../api/client';
import { hoyLocalISO } from '../utils/fechas';
import { leerPrimeraHojaXlsx } from '../utils/leerXlsx';
import { leerFixtureDesdeFilas } from '../utils/torneoFixture';
import { esUrlYoutube } from '../utils/contenidoMultimedia';

const hoyISO = () => hoyLocalISO();
const linkValido = (url) => !url || esUrlYoutube(url) || /^https?:\/\//i.test(url);

// Carga partidos y resultados directamente desde Torneos, sin pasar por
// Mesa de Control. El fixture completo se puede importar desde la planilla
// del torneo (hoja Fixture), y cada partido pendiente se puede corregir
// (equipos de la final, enlace de YouTube) y cerrar con su marcador.
function TorneoPartidosManager({ idTorneo, torneo, equipos = [], categorias = [], partidosPendientes = [], onPartidosChanged }) {
  const [categoria, setCategoria] = useState(categorias[0] || torneo?.categoria || '');
  const [jornada, setJornada] = useState('');
  const [idEquipoLocal, setIdEquipoLocal] = useState('');
  const [idEquipoVisitante, setIdEquipoVisitante] = useState('');
  const [fecha, setFecha] = useState(hoyISO());
  const [hora, setHora] = useState('10:00');
  const [link, setLink] = useState('');
  const [cargarResultadoAhora, setCargarResultadoAhora] = useState(false);
  const [ptsLocal, setPtsLocal] = useState('');
  const [ptsVisitante, setPtsVisitante] = useState('');
  const [guardando, setGuardando] = useState(false);

  const [importacion, setImportacion] = useState(null);
  const [fechaInicioImport, setFechaInicioImport] = useState(torneo?.fecha_inicio ? String(torneo.fecha_inicio).slice(0, 10) : hoyISO());
  const [reemplazar, setReemplazar] = useState(true);
  const [importando, setImportando] = useState(false);

  const [guardandoId, setGuardandoId] = useState(null);
  const [cambios, setCambios] = useState({});

  const equiposDe = (cat) => equipos.filter((eq) => !categorias.length || !cat || eq.categoria === cat);

  const leerArchivo = async (archivo) => {
    if (!archivo) return;
    try {
      const filas = await leerPrimeraHojaXlsx(await archivo.arrayBuffer());
      setImportacion({ nombre: archivo.name, filas });
    } catch (error) {
      showToast({ message: error.message || 'No se pudo leer el Excel.', type: 'error' });
    }
  };

  let partidosImportar = [];
  let errorImportar = '';
  if (importacion) {
    try { partidosImportar = leerFixtureDesdeFilas(importacion.filas, fechaInicioImport); } catch (error) { errorImportar = error.message; }
  }

  const importar = async () => {
    setImportando(true);
    try {
      const r = await api.torneosAPI.importarFixture(idTorneo, partidosImportar, reemplazar);
      showToast({ message: `Fixture importado: ${r.partidos} partidos.`, type: 'success' });
      setImportacion(null);
      await onPartidosChanged?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo importar el fixture.', type: 'error' });
    } finally {
      setImportando(false);
    }
  };

  const crearPartido = async () => {
    if (!idEquipoLocal || !idEquipoVisitante) {
      showToast({ message: 'Elige equipo local y visitante.', type: 'error' });
      return;
    }
    if (idEquipoLocal === idEquipoVisitante) {
      showToast({ message: 'El equipo local y visitante no pueden ser el mismo.', type: 'error' });
      return;
    }
    if (!linkValido(link.trim())) {
      showToast({ message: 'El enlace de la transmisión debe empezar con https://', type: 'error' });
      return;
    }
    const equipoLocal = equipos.find((eq) => String(eq.id_equipo) === String(idEquipoLocal));
    const equipoVisitante = equipos.find((eq) => String(eq.id_equipo) === String(idEquipoVisitante));
    if (!equipoLocal || !equipoVisitante) return;

    setGuardando(true);
    try {
      await api.partidosLiveAPI.create({
        fecha_hora: `${fecha}T${hora}:00`,
        hora_partido: hora,
        rama: torneo?.rama || 'Mixta',
        categoria: categoria || torneo?.categoria || 'SUB-13',
        jornada: jornada.trim() || null,
        link_transmision_vivo: link.trim() || null,
        cancha_sede: torneo?.ubicacion || null,
        equipo_local: equipoLocal.nombre_equipo,
        equipo_visitante: equipoVisitante.nombre_equipo,
        logo_local_url: equipoLocal.logo_url || null,
        logo_visitante_url: equipoVisitante.logo_url || null,
        id_equipo_local: equipoLocal.id_equipo,
        id_equipo_visitante: equipoVisitante.id_equipo,
        id_torneo: idTorneo,
        torneo_nombre: torneo?.nombre_torneo || null,
        torneo_logo_url: torneo?.logo_url || null,
        estado_juego: cargarResultadoAhora ? 'finalizado' : 'pendiente',
        pts_local: cargarResultadoAhora ? Number(ptsLocal) || 0 : 0,
        pts_visitante: cargarResultadoAhora ? Number(ptsVisitante) || 0 : 0,
        publicado: torneo?.tipo !== 'externo',
      });
      showToast({ message: 'Partido agregado al torneo.', type: 'success' });
      setIdEquipoLocal('');
      setIdEquipoVisitante('');
      setPtsLocal('');
      setPtsVisitante('');
      setLink('');
      setCargarResultadoAhora(false);
      await onPartidosChanged?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo agregar el partido.', type: 'error' });
    } finally {
      setGuardando(false);
    }
  };

  const valorDe = (p, campo) => cambios[p.id_partido]?.[campo] ?? '';
  const cambiar = (p, campo, valor) => setCambios((prev) => ({ ...prev, [p.id_partido]: { ...prev[p.id_partido], [campo]: valor } }));

  const guardarPendiente = async (p) => {
    const c = { ...(cambios[p.id_partido] || {}) };
    // Puntos por cuarto (opcional): si se cargan y falta el total, el total es la suma.
    const cuartos = (c.cuartos || []).filter((q) => q && (q.l !== '' || q.v !== '')).length
      ? (c.cuartos || []).slice(0, 4).map((q) => ({ l: Number(q?.l) || 0, v: Number(q?.v) || 0 }))
      : null;
    if (cuartos && (c.pts_local ?? '') === '' && (c.pts_visitante ?? '') === '') {
      c.pts_local = String(cuartos.reduce((a, q) => a + q.l, 0));
      c.pts_visitante = String(cuartos.reduce((a, q) => a + q.v, 0));
    }
    const conMarcador = c.pts_local !== undefined && c.pts_local !== '' && c.pts_visitante !== undefined && c.pts_visitante !== '';
    if (c.link !== undefined && !linkValido(c.link.trim())) {
      showToast({ message: 'El enlace de la transmisión debe empezar con https://', type: 'error' });
      return;
    }
    const eqL = c.id_local ? equipos.find((e) => String(e.id_equipo) === c.id_local) : null;
    const eqV = c.id_visita ? equipos.find((e) => String(e.id_equipo) === c.id_visita) : null;
    setGuardandoId(p.id_partido);
    try {
      await api.partidosLiveAPI.updateScore(p.id_partido, {
        ...(eqL ? { equipo_local: eqL.nombre_equipo, logo_local_url: eqL.logo_url || undefined, id_equipo_local: eqL.id_equipo } : {}),
        ...(eqV ? { equipo_visitante: eqV.nombre_equipo, logo_visitante_url: eqV.logo_url || undefined, id_equipo_visitante: eqV.id_equipo } : {}),
        ...(c.link !== undefined ? { link_transmision_vivo: c.link.trim() } : {}),
        ...(conMarcador ? { pts_local: Number(c.pts_local) || 0, pts_visitante: Number(c.pts_visitante) || 0, estado_juego: 'finalizado' } : {}),
        ...(cuartos ? { cuartos } : {}),
      });
      showToast({ message: conMarcador ? 'Resultado cargado.' : 'Partido actualizado.', type: 'success' });
      setCambios((prev) => { const sig = { ...prev }; delete sig[p.id_partido]; return sig; });
      await onPartidosChanged?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo guardar el partido.', type: 'error' });
    } finally {
      setGuardandoId(null);
    }
  };

  const esEliminacionDirecta = torneo?.tipo_formato === 'eliminacion_directa';

  return (
    <div>
      {!esEliminacionDirecta && (
        <>
          <h5 style={{ margin: '0 0 6px', fontSize: '13px' }}>Importar fixture desde Excel</h5>
          <p className="text-caption" style={{ margin: '0 0 8px' }}>
            Usa la planilla del torneo: la primera hoja con columnas Categoría, Fase, Equipo A, Pts A, Pts B, Equipo B y filas “DÍA 1, DÍA 2…”.
            Opcionales: Fecha, Cancha y Transmisión (enlace de YouTube). Los equipos que no existan se crean solos.
          </p>
          <label className="btn-secondary" style={{ width: 'auto', display: 'inline-flex', cursor: 'pointer' }}>
            <FileSpreadsheet size={14} /> {importacion ? importacion.nombre : 'Elegir planilla (.xlsx)'}
            <input type="file" accept=".xlsx" hidden onChange={(e) => { leerArchivo(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {importacion && (
            <div className="card" style={{ marginTop: '8px', borderRadius: 'var(--radius-md)' }}>
              <div className="form-group" style={{ marginBottom: '8px' }}>
                <label>Fecha del DÍA 1</label>
                <input type="date" className="form-input" value={fechaInicioImport} onChange={(e) => setFechaInicioImport(e.target.value)} />
              </div>
              {errorImportar ? <p style={{ color: 'var(--rojo-alerta)', fontSize: '13px' }}>{errorImportar}</p> : (
                <>
                  <p style={{ fontSize: '13px', margin: '0 0 6px' }}>
                    {partidosImportar.length} partidos en {new Set(partidosImportar.map((p) => p.fecha)).size} días,
                    categorías: {[...new Set(partidosImportar.map((p) => p.categoria))].join(', ') || '—'}.
                  </p>
                  <div style={{ maxHeight: '160px', overflowY: 'auto', fontSize: '12px', border: '1px solid var(--borde)', borderRadius: 'var(--radius-sm)', padding: '6px' }}>
                    {partidosImportar.map((p, i) => (
                      <div key={i}>{p.fecha} {p.hora_partido} · {p.categoria} · {p.jornada}: {p.equipo_local} vs {p.equipo_visitante}</div>
                    ))}
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', margin: '8px 0', fontSize: '12px', fontWeight: 700 }}>
                    <input type="checkbox" checked={reemplazar} onChange={(e) => setReemplazar(e.target.checked)} />
                    Reemplazar los partidos aún no jugados de este torneo
                  </label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button type="button" className="btn-electric" style={{ width: 'auto' }} disabled={importando || partidosImportar.length === 0} onClick={importar}>
                      {importando ? 'Importando...' : `Importar ${partidosImportar.length} partidos`}
                    </button>
                    <button type="button" className="btn-secondary" style={{ width: 'auto' }} onClick={() => setImportacion(null)}>Cancelar</button>
                  </div>
                </>
              )}
            </div>
          )}

          <h5 style={{ margin: '18px 0 10px', fontSize: '13px' }}>Agregar partido</h5>
          {equipos.length < 2 ? (
            <p className="text-muted italic" style={{ fontSize: '12px' }}>Agrega al menos 2 equipos para poder crear partidos.</p>
          ) : (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
                {categorias.length > 0 && (
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Categoría</label>
                    <select className="form-input" value={categoria} onChange={(e) => { setCategoria(e.target.value); setIdEquipoLocal(''); setIdEquipoVisitante(''); }}>
                      {categorias.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                )}
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label>Jornada / fase</label>
                  <input className="form-input" value={jornada} onChange={(e) => setJornada(e.target.value)} placeholder="Ej: Fecha 1, Final" />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label>Equipo local</label>
                  <select className="form-input" value={idEquipoLocal} onChange={(e) => setIdEquipoLocal(e.target.value)}>
                    <option value="">Elegir...</option>
                    {equiposDe(categoria).map((eq) => <option key={eq.id_equipo} value={eq.id_equipo}>{eq.nombre_equipo}</option>)}
                  </select>
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label>Equipo visitante</label>
                  <select className="form-input" value={idEquipoVisitante} onChange={(e) => setIdEquipoVisitante(e.target.value)}>
                    <option value="">Elegir...</option>
                    {equiposDe(categoria).map((eq) => <option key={eq.id_equipo} value={eq.id_equipo}>{eq.nombre_equipo}</option>)}
                  </select>
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label>Fecha</label>
                  <input type="date" className="form-input" value={fecha} onChange={(e) => setFecha(e.target.value)} />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label>Hora</label>
                  <input type="time" className="form-input" value={hora} onChange={(e) => setHora(e.target.value)} />
                </div>
                <div className="form-group" style={{ marginBottom: 0, gridColumn: '1 / -1' }}>
                  <label>Transmisión en YouTube (opcional, se puede agregar después)</label>
                  <input className="form-input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://youtube.com/live/..." />
                </div>
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '10px', fontSize: '12px', fontWeight: '700' }}>
                <input type="checkbox" checked={cargarResultadoAhora} onChange={(e) => setCargarResultadoAhora(e.target.checked)} />
                Cargar resultado ahora
              </label>

              {cargarResultadoAhora && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '8px', marginTop: '8px' }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Puntos local</label>
                    <input type="number" min="0" className="form-input" value={ptsLocal} onChange={(e) => setPtsLocal(e.target.value)} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Puntos visitante</label>
                    <input type="number" min="0" className="form-input" value={ptsVisitante} onChange={(e) => setPtsVisitante(e.target.value)} />
                  </div>
                </div>
              )}

              <button className="btn-secondary mt-10" style={{ width: 'auto', padding: '10px 14px' }} onClick={crearPartido} disabled={guardando}>
                <Plus size={14} /> {guardando ? 'Guardando...' : 'Agregar partido'}
              </button>
            </>
          )}
        </>
      )}

      {partidosPendientes.length > 0 && (
        <>
          <h5 style={{ margin: '18px 0 4px', fontSize: '13px' }}>Partidos por jugar</h5>
          <p className="text-caption" style={{ margin: '0 0 8px' }}>Agrega el enlace de YouTube cuando esté disponible, define los equipos de las finales y carga el marcador al terminar.</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {partidosPendientes.map((p) => {
              const opciones = equiposDe(p.categoria);
              return (
                <div key={p.id_partido} style={{ border: '1px dashed var(--borde)', borderRadius: 'var(--radius-sm)', padding: '8px 10px' }}>
                  <div style={{ fontSize: '12px', fontWeight: '700', marginBottom: '6px' }}>
                    {p.fecha_hora ? String(p.fecha_hora).slice(0, 10).split('-').reverse().join('-') : 'Sin fecha'} {p.hora_partido || ''}
                    {p.categoria ? ` · ${p.categoria}` : ''}{p.jornada ? ` · ${p.jornada}` : ''}: {p.equipo_local} vs {p.equipo_visitante}
                  </div>
                  {!p.ronda_bracket && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '6px', marginBottom: '6px' }}>
                      <select className="form-input" style={{ margin: 0 }} aria-label="Cambiar equipo local" value={valorDe(p, 'id_local')} onChange={(e) => cambiar(p, 'id_local', e.target.value)}>
                        <option value="">Local: {p.equipo_local}</option>
                        {opciones.map((eq) => <option key={eq.id_equipo} value={String(eq.id_equipo)}>{eq.nombre_equipo}</option>)}
                      </select>
                      <select className="form-input" style={{ margin: 0 }} aria-label="Cambiar equipo visitante" value={valorDe(p, 'id_visita')} onChange={(e) => cambiar(p, 'id_visita', e.target.value)}>
                        <option value="">Visita: {p.equipo_visitante}</option>
                        {opciones.map((eq) => <option key={eq.id_equipo} value={String(eq.id_equipo)}>{eq.nombre_equipo}</option>)}
                      </select>
                    </div>
                  )}
                  <input
                    className="form-input" style={{ margin: '0 0 6px' }} aria-label="Enlace de YouTube"
                    placeholder="Enlace de YouTube de la transmisión"
                    value={cambios[p.id_partido]?.link ?? p.link_transmision_vivo ?? ''}
                    onChange={(e) => cambiar(p, 'link', e.target.value)}
                  />
                  <details className="tp-cuartos">
                    <summary>Puntos por cuarto (opcional, salen en la imagen del resultado)</summary>
                    <div className="tp-cuartos-grilla">
                      <span />{[1, 2, 3, 4].map((n) => <span key={n}>Q{n}</span>)}
                      {[['l', 'Local'], ['v', 'Visita']].map(([k, t]) => (
                        <Fragment key={k}>
                          <span>{t}</span>
                          {[0, 1, 2, 3].map((i) => (
                            <input key={i} type="number" min="0" inputMode="numeric" className="form-input" aria-label={`${t} cuarto ${i + 1}`}
                              value={cambios[p.id_partido]?.cuartos?.[i]?.[k] ?? ''}
                              onChange={(e) => {
                                const actuales = [0, 1, 2, 3].map((j) => ({ l: '', v: '', ...(cambios[p.id_partido]?.cuartos?.[j] || {}) }));
                                actuales[i] = { ...actuales[i], [k]: e.target.value };
                                cambiar(p, 'cuartos', actuales);
                              }} />
                          ))}
                        </Fragment>
                      ))}
                    </div>
                  </details>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <input type="number" min="0" className="form-input" placeholder="Local" aria-label="Puntos local" style={{ maxWidth: '90px', margin: 0 }} value={valorDe(p, 'pts_local')} onChange={(e) => cambiar(p, 'pts_local', e.target.value)} />
                    <span>-</span>
                    <input type="number" min="0" className="form-input" placeholder="Visita" aria-label="Puntos visitante" style={{ maxWidth: '90px', margin: 0 }} value={valorDe(p, 'pts_visitante')} onChange={(e) => cambiar(p, 'pts_visitante', e.target.value)} />
                    <button
                      className="btn-secondary"
                      style={{ width: 'auto', padding: '8px 12px', fontSize: '12px' }}
                      onClick={() => guardarPendiente(p)}
                      disabled={guardandoId === p.id_partido || !cambios[p.id_partido]}
                    >
                      {guardandoId === p.id_partido ? 'Guardando...' : 'Guardar'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

export default TorneoPartidosManager;
