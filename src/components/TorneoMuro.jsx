import { useEffect, useMemo, useState } from 'react';
import { Award, CalendarDays, Camera, Download, ExternalLink, ListOrdered, Megaphone, PlayCircle, Share2, Star, Target, Trophy, Users } from 'lucide-react';
import * as api from '../api/client';
import LogoAvatar from './LogoAvatar';
import { absolutizarLogoUrl } from '../utils/logoResolver';
import { esUrlImagen } from '../utils/contenidoMultimedia';
import { MiEquipoTorneo, VotarQuintetoTorneo } from './TorneoParticipante';
import { CAMPOS_QUINTETO } from '../utils/torneoFixture';
import { estiloTema, temaDeEquipo } from '../utils/coloresEquipo';
import { compartirImagen, generarImagenResultado, generarImagenTabla } from '../utils/imagenTorneo';
import { showToast } from '../utils/toast';

const archivoDe = (texto) => `${String(texto).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.png`;
const etiquetaCuarto = (i) => (i < 4 ? `Q${i + 1}` : `OT${i > 4 ? i - 3 : ''}`);

// El público vota "¿quién gana?" con un id anónimo de este dispositivo.
const idDispositivo = () => {
  try {
    let id = localStorage.getItem('ccf.torneo.dispositivo');
    if (!id) { id = crypto.randomUUID(); localStorage.setItem('ccf.torneo.dispositivo', id); }
    return id;
  } catch { return ''; }
};
const leerMisPronosticos = () => {
  try { return JSON.parse(localStorage.getItem('ccf.torneo.pronosticos') || '{}'); } catch { return {}; }
};

const PESTANAS = [
  { id: 'fixture', label: 'Fixture', Icono: CalendarDays },
  { id: 'resultados', label: 'Resultados', Icono: Trophy },
  { id: 'posiciones', label: 'Posiciones', Icono: ListOrdered },
  { id: 'fotos', label: 'Fotos', Icono: Camera },
  { id: 'equipo', label: 'Mi equipo', Icono: Users, sesion: true },
  { id: 'votar', label: 'Quinteto', Icono: Award, staff: true },
  { id: 'prode', label: 'Prode', Icono: Target, sesion: true },
];

// Fechas y horas del torneo son "de calendario" (sin zona): se lee la parte
// AAAA-MM-DD / HH:MM del texto, sin pasar por la zona horaria del navegador.
const fechaLarga = (iso) => {
  const dia = String(iso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return 'Sin fecha';
  return new Date(`${dia}T12:00:00`).toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' });
};
const horaDe = (p) => p.hora_partido || String(p.fecha_hora || '').slice(11, 16);

// Agrupa conservando el orden de llegada (los partidos ya vienen por fecha).
const agrupar = (lista, clave) => lista.reduce((acc, item) => {
  const k = clave(item);
  const grupo = acc.find((g) => g.clave === k);
  if (grupo) grupo.items.push(item); else acc.push({ clave: k, items: [item] });
  return acc;
}, []);

// Tarjeta estilo marcador de liga: una fila por equipo con su color, el
// ganador destacado, puntos por cuarto, pronóstico y botones de video/compartir.
// "Jugadora del partido": quien entró con su RUT vota a una jugadora de los dos equipos.
function VotoMvpPartido({ idTorneo, sesion, idPartido, onVotado }) {
  const [abierto, setAbierto] = useState(false);
  const [datos, setDatos] = useState(null);
  const [eleccion, setEleccion] = useState('');
  const abrir = async () => {
    setAbierto(true);
    try {
      const d = await api.torneosAPI.conSesion(sesion.token).mvpPartido(idTorneo, idPartido);
      setDatos(d);
      setEleccion(d.mi_voto ? String(d.mi_voto) : '');
    } catch (e) {
      showToast({ message: e.message, type: 'error' });
      setAbierto(false);
    }
  };
  const votar = async () => {
    try {
      await api.torneosAPI.conSesion(sesion.token).votarMvpPartido(idTorneo, idPartido, Number(eleccion));
      showToast({ message: '¡Voto guardado! Puedes cambiarlo cuando quieras.', type: 'success' });
      setAbierto(false);
      onVotado?.();
    } catch (e) {
      showToast({ message: e.message, type: 'error' });
    }
  };
  if (!abierto) return <button type="button" className="tm-boton-compartir" onClick={abrir}><Star size={16} /> Votar jugadora del partido</button>;
  if (!datos) return <p className="tm-pronostico-titulo">Cargando jugadoras...</p>;
  if (datos.candidatas.length === 0) return <p className="tm-pronostico-titulo">Aún no hay planillas cargadas para estos equipos.</p>;
  return (
    <div className="tm-mvp-voto">
      <select className="form-input" aria-label="Jugadora del partido" value={eleccion} onChange={(e) => setEleccion(e.target.value)}>
        <option value="">Elige a la mejor del partido...</option>
        {datos.candidatas.map((c) => <option key={c.id} value={c.id}>{c.numero ? `#${c.numero} ` : ''}{c.nombre} · {c.nombre_equipo}</option>)}
      </select>
      <button type="button" className="tm-boton-compartir" disabled={!eleccion} onClick={votar}><Star size={16} /> Votar</button>
    </div>
  );
}

function TarjetaPartidoTorneo({ p, temas, pronostico, miVoto, onPronosticar, onCompartir, mvp, votoMvp }) {
  const jugado = p.estado_juego === 'finalizado';
  const enVivo = p.estado_juego === 'en_curso';
  const conMarcador = jugado || enVivo;
  const l = Number(p.pts_local); const v = Number(p.pts_visitante);
  const filas = [
    { lado: 'local', nombre: p.equipo_local, logo: p.logo_local_url, pts: p.pts_local, gana: jugado && l > v, pierde: jugado && l < v, tema: temas.local },
    { lado: 'visita', nombre: p.equipo_visitante, logo: p.logo_visitante_url, pts: p.pts_visitante, gana: jugado && v > l, pierde: jugado && v < l, tema: temas.visita },
  ];
  const cuartos = conMarcador && Array.isArray(p.cuartos) ? p.cuartos : [];
  const abierto = onPronosticar && (p.estado_juego || 'pendiente') === 'pendiente';
  const total = (pronostico?.local || 0) + (pronostico?.visita || 0);
  const pctLocal = total ? Math.round(((pronostico?.local || 0) / total) * 100) : 50;
  return (
    <article className={`tm-juego ${enVivo ? 'en-vivo' : ''}`}>
      <header className="tm-juego-top">
        <span>{[p.categoria, p.jornada].filter(Boolean).join(' · ')}</span>
        <span className={`tm-juego-estado ${jugado ? 'final' : enVivo ? 'vivo' : ''}`}>
          {jugado ? 'FINAL' : enVivo ? '● EN VIVO' : horaDe(p) || 'Por jugar'}
        </span>
      </header>
      {filas.map((f) => (
        <div key={f.lado} className={`tm-juego-fila ${f.gana ? 'gana' : ''} ${f.pierde ? 'pierde' : ''}`} style={estiloTema(f.tema)}>
          <span className="tm-juego-color" aria-hidden="true" />
          <LogoAvatar nombre={f.nombre} logoUrl={f.logo} tipo="club" size={38} borderRadius="10px" />
          <span className="tm-juego-nombre">{f.nombre}</span>
          {conMarcador && <strong className="tm-juego-pts">{f.pts ?? 0}</strong>}
          {f.gana && <span className="tm-juego-ganador" aria-label="Ganador">◀</span>}
        </div>
      ))}
      {cuartos.length > 0 && (
        <table className="tm-juego-cuartos">
          <thead><tr><th aria-label="Equipo" />{cuartos.map((_, i) => <th key={i}>{etiquetaCuarto(i)}</th>)}</tr></thead>
          <tbody>
            {filas.map((f) => (
              <tr key={f.lado}>
                <th scope="row">{f.nombre}</th>
                {cuartos.map((q, i) => <td key={i}>{q[f.lado === 'local' ? 'l' : 'v']}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {abierto && (
        <div className="tm-pronostico">
          <span className="tm-pronostico-titulo">¿Quién gana?{total ? ` · ${total} voto${total === 1 ? '' : 's'}` : ''}</span>
          <div className="tm-pronostico-botones">
            {filas.map((f) => (
              <button key={f.lado} type="button" aria-pressed={miVoto === f.lado} className={`tm-pronostico-btn ${miVoto === f.lado ? 'elegido' : ''}`} style={estiloTema(f.tema)} onClick={() => onPronosticar(p.id_partido, f.lado)}>
                {f.nombre}
              </button>
            ))}
          </div>
          {total > 0 && (
            <div className="tm-pronostico-barra" aria-label={`${pctLocal}% ${p.equipo_local}, ${100 - pctLocal}% ${p.equipo_visitante}`}>
              {pctLocal > 0 && <span style={{ width: `${pctLocal}%`, background: temas.local?.c1, color: temas.local?.texto }}>{pctLocal}%</span>}
              {pctLocal < 100 && <span style={{ background: temas.visita?.c1, color: temas.visita?.texto }}>{100 - pctLocal}%</span>}
            </div>
          )}
        </div>
      )}
      {jugado && mvp && (
        <p className="tm-mvp-partido"><Star size={15} /> Jugadora del partido: <strong>{mvp.numero ? `#${mvp.numero} ` : ''}{mvp.nombre}</strong> · {mvp.nombre_equipo} ({mvp.votos} voto{mvp.votos === 1 ? '' : 's'})</p>
      )}
      {jugado && votoMvp}
      {(p.link_transmision_vivo || (jugado && onCompartir)) && (
        <div className="tm-juego-acciones">
          {p.link_transmision_vivo && (
            // Enlace normal de YouTube: en el celular abre directo la app de YouTube.
            <a className="tm-boton-vivo" href={p.link_transmision_vivo} target="_blank" rel="noreferrer">
              <PlayCircle size={16} /> {jugado ? 'Ver partido' : 'Transmisión'}
            </a>
          )}
          {jugado && onCompartir && (
            <button type="button" className="tm-boton-compartir" onClick={() => onCompartir(p)}>
              <Share2 size={16} /> Compartir resultado
            </button>
          )}
        </div>
      )}
    </article>
  );
}

// Ranking del Prode: aciertos en "¿Quién gana?" de quienes entraron con su RUT.
function RankingProde({ idTorneo, sesion, torneo }) {
  const [datos, setDatos] = useState(null);
  useEffect(() => {
    api.torneosAPI.conSesion(sesion.token).rankingPronosticos(idTorneo).then(setDatos).catch(() => setDatos({ top: [], yo: null }));
  }, [idTorneo, sesion.token]);
  if (!datos) return <p className="text-muted text-center">Cargando ranking...</p>;
  const compartirMio = async () => {
    const texto = `Llevo ${datos.yo.aciertos} de ${datos.yo.jugados} aciertos en el Prode del ${torneo.nombre_torneo}${datos.posicion ? ` (puesto ${datos.posicion})` : ''}. ¿Me ganas?`;
    if (navigator.share) { try { await navigator.share({ text: texto }); return; } catch { /* cancelado */ } }
    window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, '_blank');
  };
  return (
    <section className="tm-grupo">
      <p className="text-caption">Vota "¿Quién gana?" en cada partido. Cada acierto suma un punto. ¡Demuestra quién sabe más de básquetbol!</p>
      {datos.yo && (
        <div className="tm-prode-yo">
          <span><strong>{datos.yo.aciertos}</strong> de {datos.yo.jugados} aciertos{datos.posicion ? ` · puesto ${datos.posicion}` : ''}</span>
          <button type="button" className="tm-boton-compartir" onClick={compartirMio}><Share2 size={16} /> Desafiar</button>
        </div>
      )}
      {datos.top.length === 0
        ? <p className="text-muted text-center">El ranking parte cuando termine el primer partido.</p>
        : (
          <ol className="tm-prode-lista">
            {datos.top.map((f, i) => (
              <li key={`${f.nombre}-${i}`} className={f.yo ? 'yo' : ''}>
                <span className="tm-prode-pos">{i < 3 ? ['🥇', '🥈', '🥉'][i] : i + 1}</span>
                <span className="tm-prode-nombre"><strong>{f.nombre}</strong><small>{f.equipo}</small></span>
                <span className="tm-prode-pts">{f.aciertos}<small>/{f.jugados}</small></span>
              </li>
            ))}
          </ol>
        )}
    </section>
  );
}

// Muro del torneo: fixture y resultados por jornada y equipo, tabla por
// categoría, fotos por jornada y transmisiones. Lo ven el invitado que entra
// por el botón del torneo en la portada y cualquier usuario del club.
export default function TorneoMuro({ idTorneo, sesion = null }) {
  const principal = sesion?.participaciones?.[0];
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');
  const [pestana, setPestana] = useState('fixture');
  const [categoria, setCategoria] = useState(principal?.categoria || '');
  const [equipo, setEquipo] = useState(principal?.nombre_equipo || '');
  const [misPronosticos, setMisPronosticos] = useState(leerMisPronosticos);
  const esStaff = Boolean(sesion?.participaciones?.some((p) => p.tipo === 'staff'));

  const pronosticar = async (idPartido, lado) => {
    try {
      const conteo = await api.torneosAPI.conSesion(sesion?.token).pronosticar(idTorneo, idPartido, lado, idDispositivo());
      const mios = { ...misPronosticos, [idPartido]: lado };
      setMisPronosticos(mios);
      try { localStorage.setItem('ccf.torneo.pronosticos', JSON.stringify(mios)); } catch { /* sin almacenamiento */ }
      setDatos((d) => ({ ...d, pronosticos: { ...(d.pronosticos || {}), [idPartido]: conteo } }));
    } catch (e) {
      setError(e.message || 'No se pudo guardar tu pronóstico.');
    }
  };
  // Colores de cada club según torneo_equipos (mismo club = mismos colores en todas sus categorías).
  const temaPorNombre = useMemo(() => {
    const mapa = new Map();
    (datos?.equipos || []).forEach((e) => {
      const k = String(e.nombre_equipo || '').trim().toLowerCase();
      if (!mapa.has(k) || e.color_primario) mapa.set(k, temaDeEquipo(e));
    });
    return (nombre) => mapa.get(String(nombre || '').trim().toLowerCase()) || temaDeEquipo({ nombre_equipo: nombre });
  }, [datos]);

  const compartirResultado = async (p) => {
    try {
      const blob = await generarImagenResultado({ torneo: datos.torneo, partido: p, temas: { local: temaPorNombre(p.equipo_local), visita: temaPorNombre(p.equipo_visitante) } });
      await compartirImagen(blob, archivoDe(`${p.equipo_local} vs ${p.equipo_visitante}`), `${p.equipo_local} ${p.pts_local} - ${p.pts_visitante} ${p.equipo_visitante} · ${datos.torneo.nombre_torneo}`);
    } catch (e) {
      showToast({ message: e.message || 'No se pudo crear la imagen.', type: 'error' });
    }
  };
  const compartirTabla = async (cat, filas) => {
    try {
      const blob = await generarImagenTabla({ torneo: datos.torneo, categoria: cat, filas, temaPorNombre });
      await compartirImagen(blob, archivoDe(`tabla ${cat}`), `Tabla ${cat} · ${datos.torneo.nombre_torneo}`);
    } catch (e) {
      showToast({ message: e.message || 'No se pudo crear la imagen.', type: 'error' });
    }
  };
  const propsPronostico = (p) => ({
    temas: { local: temaPorNombre(p.equipo_local), visita: temaPorNombre(p.equipo_visitante) },
    pronostico: datos?.pronosticos?.[p.id_partido], miVoto: misPronosticos[p.id_partido], onPronosticar: pronosticar, onCompartir: compartirResultado,
    mvp: datos?.mvp_partidos?.[p.id_partido],
    votoMvp: sesion ? <VotoMvpPartido idTorneo={idTorneo} sesion={sesion} idPartido={p.id_partido} onVotado={recargar} /> : null,
  });

  const recargar = () => api.torneosAPI.muro(idTorneo).then(setDatos).catch(() => {});
  useEffect(() => {
    let activo = true;
    const cargar = () => api.torneosAPI.muro(idTorneo)
      .then((d) => { if (activo) { setDatos(d); setError(''); } })
      .catch((e) => { if (activo) setError(e.message || 'No se pudo cargar el torneo.'); });
    cargar();
    // Resultados y transmisiones cambian durante la jornada.
    const intervalo = setInterval(cargar, 60000);
    return () => { activo = false; clearInterval(intervalo); };
  }, [idTorneo]);

  const categorias = useMemo(() => [...new Set((datos?.partidos || []).map((p) => p.categoria).filter(Boolean))], [datos]);
  const equipos = useMemo(() => [...new Set((datos?.equipos || [])
    .filter((e) => !categoria || e.categoria === categoria)
    .map((e) => e.nombre_equipo))].sort(), [datos, categoria]);

  const partidosFiltrados = useMemo(() => (datos?.partidos || []).filter((p) =>
    (!categoria || p.categoria === categoria)
    && (!equipo || p.equipo_local === equipo || p.equipo_visitante === equipo)
  ), [datos, categoria, equipo]);

  if (error && !datos) return <p className="text-muted text-center">{error}</p>;
  if (!datos) return <p className="text-muted text-center">Cargando torneo...</p>;

  const { torneo, fotos, posiciones } = datos;
  const pendientes = partidosFiltrados.filter((p) => p.estado_juego !== 'finalizado');
  const jugados = partidosFiltrados.filter((p) => p.estado_juego === 'finalizado');
  const fotosPorJornada = agrupar(fotos, (f) => f.jornada || 'General');
  // "Tu próximo partido": el primero pendiente de cualquiera de tus equipos.
  const proximo = sesion && (datos.partidos || []).find((p) => p.estado_juego !== 'finalizado'
    && sesion.participaciones.some((m) => (!p.categoria || p.categoria === m.categoria) && (p.equipo_local === m.nombre_equipo || p.equipo_visitante === m.nombre_equipo)));
  const pestanasVisibles = PESTANAS.filter((t) => (!t.sesion || sesion) && (!t.staff || esStaff));

  return (
    <div className="tm-muro fade-in">
      {principal ? (
        // Quien entró con su RUT ve el muro con los colores y el logo de su club.
        <div className="tm-cabecera tm-cabecera-club" style={estiloTema(temaDeEquipo(principal))}>
          <LogoAvatar nombre={principal.nombre_equipo} logoUrl={principal.logo_url} tipo="club" size={64} borderRadius="16px" />
          <div style={{ minWidth: 0 }}>
            <h3>{principal.nombre_equipo}</h3>
            <p>{torneo.nombre_torneo}{principal.categoria ? ` · ${principal.categoria}` : ''}</p>
          </div>
          {torneo.logo_url && <img src={absolutizarLogoUrl(torneo.logo_url)} alt="" className="tm-logo tm-logo-torneo" />}
        </div>
      ) : (
        <div className="tm-cabecera">
          {torneo.logo_url
            ? <img src={absolutizarLogoUrl(torneo.logo_url)} alt="" className="tm-logo" />
            : <Trophy size={36} color="var(--azul-electrico)" />}
          <div>
            <h3 style={{ margin: 0 }}>{torneo.nombre_torneo}</h3>
            <p className="text-caption" style={{ margin: '2px 0 0' }}>
              {[torneo.ubicacion, torneo.fecha_inicio && fechaLarga(torneo.fecha_inicio)].filter(Boolean).join(' · ')}
            </p>
          </div>
        </div>
      )}
      {torneo.estado === 'finalizado' && torneo.ganador && <p className="tm-campeon">🏆 Campeón: {torneo.ganador}</p>}
      {(datos.avisos || []).length > 0 && (
        <section className="tm-avisos" aria-label="Avisos del torneo">
          {datos.avisos.slice(0, 3).map((a) => (
            <p key={a.id} className={`tm-aviso ${a.importante ? 'importante' : ''}`}><Megaphone size={16} /> <span>{a.texto}</span></p>
          ))}
          {datos.avisos.length > 3 && (
            <details>
              <summary className="text-caption">Ver avisos anteriores ({datos.avisos.length - 3})</summary>
              {datos.avisos.slice(3).map((a) => <p key={a.id} className="tm-aviso"><Megaphone size={16} /> <span>{a.texto}</span></p>)}
            </details>
          )}
        </section>
      )}

      {error && <p className="text-caption" role="alert" style={{ color: 'var(--rojo-error, #b91c1c)' }}>{error}</p>}
      {proximo && (
        <section className="tm-grupo">
          <h4 className="tm-grupo-titulo">Tu próximo partido · {fechaLarga(proximo.fecha_hora)}</h4>
          <TarjetaPartidoTorneo p={proximo} {...propsPronostico(proximo)} />
        </section>
      )}

      <div className="tm-pestanas" role="tablist">
        {pestanasVisibles.map(({ id, label, Icono }) => (
          <button key={id} type="button" role="tab" aria-selected={pestana === id} className={`tm-pestana ${pestana === id ? 'active' : ''}`} onClick={() => setPestana(id)}>
            <Icono size={15} /> {label}
          </button>
        ))}
      </div>

      {(pestana === 'fixture' || pestana === 'resultados') && (
        <div className="tm-filtros">
          {categorias.length > 1 && (
            <select className="form-input" aria-label="Categoría" value={categoria} onChange={(e) => { setCategoria(e.target.value); setEquipo(''); }}>
              <option value="">Todas las categorías</option>
              {categorias.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          )}
          <select className="form-input" aria-label="Equipo" value={equipo} onChange={(e) => setEquipo(e.target.value)}>
            <option value="">Todos los equipos</option>
            {equipos.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
      )}

      {pestana === 'fixture' && (
        pendientes.length === 0
          ? <p className="text-muted text-center">No quedan partidos por jugar{equipo ? ` para ${equipo}` : ''}.</p>
          : agrupar(pendientes, (p) => fechaLarga(p.fecha_hora)).map((g) => (
            <section key={g.clave} className="tm-grupo tm-grupo-juegos">
              <h4 className="tm-grupo-titulo">{g.clave}</h4>
              {g.items.map((p) => <TarjetaPartidoTorneo key={p.id_partido} p={p} {...propsPronostico(p)} />)}
            </section>
          ))
      )}

      {pestana === 'resultados' && (
        jugados.length === 0
          ? <p className="text-muted text-center">Todavía no hay resultados{equipo ? ` de ${equipo}` : ''}.</p>
          : agrupar(jugados, (p) => p.jornada || fechaLarga(p.fecha_hora)).map((g) => (
            <section key={g.clave} className="tm-grupo tm-grupo-juegos">
              <h4 className="tm-grupo-titulo">{g.clave}</h4>
              {g.items.map((p) => <TarjetaPartidoTorneo key={p.id_partido} p={p} {...propsPronostico(p)} />)}
            </section>
          ))
      )}

      {pestana === 'posiciones' && (
        Object.keys(posiciones).length === 0
          ? <p className="text-muted text-center">La tabla aparece cuando se juegue el primer partido.</p>
          : Object.entries(posiciones).map(([cat, filas]) => (
            <section key={cat} className="tm-grupo">
              <div className="tm-grupo-cabeza">
                <h4 className="tm-grupo-titulo">{cat}</h4>
                <button type="button" className="tm-boton-compartir" onClick={() => compartirTabla(cat, filas)}><Share2 size={16} /> Compartir tabla</button>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="tm-tabla">
                  <thead>
                    <tr><th>#</th><th style={{ textAlign: 'left' }}>Equipo</th><th>PJ</th><th>PG</th><th>PP</th><th>DIF</th><th>PTS</th></tr>
                  </thead>
                  <tbody>
                    {filas.map((f) => (
                      <tr key={f.nombre} className={f.posicion === 1 ? 'lider' : ''}>
                        <td style={{ boxShadow: `inset 5px 0 0 ${temaPorNombre(f.nombre).c1}` }}>{f.posicion}</td>
                        <td style={{ textAlign: 'left' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                            <LogoAvatar nombre={f.nombre} logoUrl={f.logoUrl} tipo="club" size={20} borderRadius="6px" />{f.nombre}
                          </span>
                        </td>
                        <td>{f.pj}</td><td>{f.pg}</td><td>{f.pp}</td>
                        <td>{f.dif > 0 ? `+${f.dif}` : f.dif}</td>
                        <td><strong>{f.pts}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))
      )}
      {pestana === 'posiciones' && Object.keys(posiciones).length > 0 && (
        <p className="text-caption">Victoria 2 pts, derrota 1 pt. Desempate: diferencia y puntos a favor. Final y 3er lugar no suman.</p>
      )}
      {pestana === 'posiciones' && Object.entries(datos.anotadoras || {}).map(([cat, lista]) => lista.length > 0 && (
        <section key={`anot-${cat}`} className="tm-grupo">
          <h4 className="tm-grupo-titulo">Máximas anotadoras {cat}</h4>
          <ol className="tm-prode-lista">
            {lista.map((a, i) => (
              <li key={`${a.equipo}-${a.jugador}`}>
                <span className="tm-prode-pos">{i < 3 ? ['🥇', '🥈', '🥉'][i] : i + 1}</span>
                <span className="tm-prode-nombre"><strong>{a.jugador}</strong><small>{a.equipo} · {a.pj} partido{a.pj === 1 ? '' : 's'} · {a.promedio} por partido</small></span>
                <span className="tm-prode-pts">{a.pts}<small> pts</small></span>
              </li>
            ))}
          </ol>
          <p className="text-caption" style={{ margin: 0 }}>Según los partidos anotados en la mesa en vivo.</p>
        </section>
      ))}
      {pestana === 'posiciones' && datos.quinteto && Object.entries(datos.quinteto).map(([cat, { quinteto, mvp }]) => (
        <section key={cat} className="tm-grupo">
          <h4 className="tm-grupo-titulo">Quinteto ideal {cat}</h4>
          {mvp && <p style={{ margin: '0 0 6px', fontWeight: 800 }}>⭐ MVP: {mvp.nombre} · {mvp.nombre_equipo}</p>}
          {CAMPOS_QUINTETO.filter(([c]) => quinteto[c]).map(([c, etiqueta]) => (
            <div key={c} className="tm-persona">
              <span className="tm-persona-num">{quinteto[c].numero || '–'}</span>
              <span style={{ flex: 1 }}><strong>{quinteto[c].nombre}</strong><span className="text-caption" style={{ display: 'block' }}>{etiqueta} · {quinteto[c].nombre_equipo}</span></span>
            </div>
          ))}
        </section>
      ))}

      {pestana === 'equipo' && sesion && <MiEquipoTorneo idTorneo={idTorneo} sesion={sesion} />}
      {pestana === 'prode' && sesion && <RankingProde idTorneo={idTorneo} sesion={sesion} torneo={torneo} />}
      {pestana === 'votar' && esStaff && <VotarQuintetoTorneo idTorneo={idTorneo} sesion={sesion} cerrado={Boolean(torneo.quinteto_publicado)} />}

      {pestana === 'fotos' && (
        fotos.length === 0
          ? <p className="text-muted text-center">Las fotos de cada jornada aparecerán aquí.</p>
          : fotosPorJornada.map((g) => (
            <section key={g.clave} className="tm-grupo">
              <h4 className="tm-grupo-titulo">{g.clave}</h4>
              <div className="tm-fotos">
                {g.items.map((f) => {
                  const url = absolutizarLogoUrl(f.url);
                  return esUrlImagen(url) ? (
                    <a key={f.id} href={url} download target="_blank" rel="noreferrer" className="tm-foto">
                      <img src={url} alt={f.titulo || g.clave} loading="lazy" />
                      <span><Download size={13} /> Descargar</span>
                    </a>
                  ) : (
                    <a key={f.id} href={url} target="_blank" rel="noreferrer" className="tm-album">
                      <ExternalLink size={16} /> {f.titulo || 'Abrir álbum para descargar'}
                    </a>
                  );
                })}
              </div>
            </section>
          ))
      )}
    </div>
  );
}
