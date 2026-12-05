import { useEffect, useState } from 'react';
import { Bell, ChevronLeft, ExternalLink, Eye, EyeOff, Lock, Mail, MapPin, MessageCircle, Trophy, User, Users } from 'lucide-react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import LogoAvatar from './LogoAvatar';
import { absolutizarLogoUrl } from '../utils/logoResolver';
import { DATOS_CLUB } from '../legal/avisoPrivacidad';
import { estiloTema, temaDeEquipo } from '../utils/coloresEquipo';

import { esUrlImagen, esUrlYoutube, esUrlVimeo, esUrlVideoInterno, obtenerIdYoutube, obtenerIdVimeo } from '../utils/contenidoMultimedia';

// Misma lógica que ContenidoComunicacion en ComunicacionesPanel.jsx: el muro
// público muestra los mismos posts, así que necesita la misma detección de
// imagen/video/enlace en vez de mostrar la URL como texto plano.
function ContenidoComunicacion({ texto }) {
  const valor = String(texto || '').trim();
  if (!valor) return null;

  if (esUrlImagen(valor)) {
    return <img src={valor} alt="" style={{ width: '100%', borderRadius: 'var(--radius-md)', marginTop: '4px', marginBottom: '8px' }} />;
  }

  if (esUrlYoutube(valor)) {
    const id = obtenerIdYoutube(valor);
    if (id) {
      return (
        <div style={{ borderRadius: 'var(--radius-md)', overflow: 'hidden', aspectRatio: '16/9', marginTop: '4px', marginBottom: '8px' }}>
          <iframe src={`https://www.youtube.com/embed/${id}`} title="Video" style={{ width: '100%', height: '100%', border: 'none' }} allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen />
        </div>
      );
    }
  }

  if (esUrlVimeo(valor)) {
    const id = obtenerIdVimeo(valor);
    if (id) {
      return (
        <div style={{ borderRadius: 'var(--radius-md)', overflow: 'hidden', aspectRatio: '16/9', marginTop: '4px', marginBottom: '8px' }}>
          <iframe src={`https://player.vimeo.com/video/${id}`} title="Video" style={{ width: '100%', height: '100%', border: 'none' }} allow="autoplay; fullscreen; picture-in-picture" allowFullScreen />
        </div>
      );
    }
  }

  if (esUrlVideoInterno(valor)) {
    return (
      <video controls preload="metadata" style={{ width: '100%', borderRadius: 'var(--radius-md)', marginTop: '4px', marginBottom: '8px', background: '#000' }}>
        <source src={`${api.API_BASE_URL_CONFIG}/${valor}`} />
        Tu navegador no soporta reproducción de video.
      </video>
    );
  }

  if (/^https?:\/\//i.test(valor)) {
    return <a href={valor} target="_blank" rel="noreferrer" className="ios-rrss-body" style={{ display: 'block', color: 'var(--azul-electrico)', wordBreak: 'break-word' }}>{valor}</a>;
  }

  return <p className="ios-rrss-body">{valor}</p>;
}

// Primer ingreso / "Olvidé mi contraseña": código de 6 dígitos al correo
// registrado (POST /api/auth/solicitar-codigo y /api/auth/canjear-codigo).
// Si la cuenta no tiene correo o el envío no está configurado, ofrece
// escribir al club por WhatsApp (el mecanismo anterior).
function AccesoConCodigo({ rut, setRut, pasoInicial, destinoInicial, onVolver, onListo, onWhatsApp }) {
  const [paso, setPaso] = useState(pasoInicial || 'pedir');
  const [destino, setDestino] = useState(destinoInicial || '');
  const [codigo, setCodigo] = useState('');
  const [nuevaClave, setNuevaClave] = useState('');
  const [confirmacion, setConfirmacion] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [sinCorreo, setSinCorreo] = useState('');
  // true = el código lo entregó el club (WhatsApp/en persona), no llegó al correo.
  const [codigoDelClub, setCodigoDelClub] = useState(false);
  // Mientras el club no tenga SMTP, el código se pide solo por WhatsApp.
  // null = consultando (se muestra la versión WhatsApp, la más segura).
  const [porCorreo, setPorCorreo] = useState(null);

  useEffect(() => {
    let activo = true;
    api.authAPI.codigosPorCorreo().then((valor) => { if (activo) setPorCorreo(valor); });
    return () => { activo = false; };
  }, []);

  const pedirCodigo = async (event) => {
    event?.preventDefault();
    if (!String(rut || '').trim()) {
      showToast({ message: 'Ingresa tu RUT.', type: 'error' });
      return;
    }
    setEnviando(true);
    setSinCorreo('');
    try {
      const respuesta = await api.authAPI.solicitarCodigo(rut);
      if (!respuesta?.enviado) {
        setSinCorreo(respuesta?.mensaje || 'No encontramos un correo registrado para ese RUT.');
        return;
      }
      setDestino(respuesta.destino || '');
      setPaso('canjear');
      showToast({ message: respuesta.mensaje, type: 'success' });
    } catch (error) {
      if (error?.code === 'CORREO_NO_CONFIGURADO') setSinCorreo(error.message);
      else showToast({ message: error.message || 'No se pudo enviar el código.', type: 'error' });
    } finally {
      setEnviando(false);
    }
  };

  const crearClave = async (event) => {
    event.preventDefault();
    if (nuevaClave.trim().length < 5) {
      showToast({ message: 'La nueva contraseña debe tener al menos 5 caracteres.', type: 'error' });
      return;
    }
    if (nuevaClave !== confirmacion) {
      showToast({ message: 'La confirmación no coincide con la nueva contraseña.', type: 'error' });
      return;
    }
    setEnviando(true);
    try {
      const respuesta = await api.authAPI.canjearCodigo({ rut, codigo, nuevaClave: nuevaClave.trim() });
      showToast({ message: respuesta?.mensaje || 'Contraseña creada. Ya puedes ingresar.', type: 'success' });
      onListo?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo crear la contraseña.', type: 'error' });
    } finally {
      setEnviando(false);
    }
  };

  if (paso === 'canjear') {
    return (
      <form className="login-form-real fade-in" onSubmit={crearClave} style={{ borderRadius: 'var(--radius-lg)' }}>
        <h4 className="login-form-title">Crea tu contraseña</h4>
        <p className="acceso-codigo-ayuda">
          {codigoDelClub
            ? 'Ingresa tu RUT y el código de 6 dígitos que te entregó el club.'
            : <>{destino ? <>Enviamos un código de 6 dígitos a <strong>{destino}</strong>.</> : 'Revisa tu correo: enviamos un código de 6 dígitos.'} Vence en 15 minutos; revisa también spam.</>}
        </p>
        {codigoDelClub && (
          <div className="input-group-login mb-10">
            <User size={18} color="var(--gris-secundario)" strokeWidth={1.5} />
            <input type="text" placeholder="RUT" value={rut} onChange={(e) => setRut(e.target.value)} required />
          </div>
        )}
        <div className="input-group-login">
          <Lock size={18} color="var(--gris-secundario)" strokeWidth={1.5} />
          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="Código de 6 dígitos"
            aria-label="Código de 6 dígitos"
            value={codigo}
            onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ''))}
            required
          />
        </div>
        <div className="input-group-login mt-10">
          <Lock size={18} color="var(--gris-secundario)" strokeWidth={1.5} />
          <input type="password" autoComplete="new-password" placeholder="Nueva contraseña (mín. 5)" value={nuevaClave} onChange={(e) => setNuevaClave(e.target.value)} required />
        </div>
        <div className="input-group-login mt-10">
          <Lock size={18} color="var(--gris-secundario)" strokeWidth={1.5} />
          <input type="password" autoComplete="new-password" placeholder="Repite la nueva contraseña" value={confirmacion} onChange={(e) => setConfirmacion(e.target.value)} required />
        </div>
        <button type="submit" className="btn-electric mt-20" disabled={enviando}>{enviando ? 'Guardando…' : 'Crear contraseña'}</button>
        {!codigoDelClub && (
          <button type="button" className="btn-volver-texto mt-15" onClick={pedirCodigo} disabled={enviando}>¿No llegó? Reenviar código</button>
        )}
        <button type="button" className="btn-volver-texto" onClick={onVolver}>
          <ChevronLeft size={16} /> Volver al ingreso
        </button>
      </form>
    );
  }

  if (porCorreo !== true) {
    return (
      <div className="login-form-real fade-in" style={{ borderRadius: 'var(--radius-lg)' }}>
        <h4 className="login-form-title">Primer ingreso o clave olvidada</h4>
        <p className="acceso-codigo-ayuda">
          Pide tu código de activación al club por WhatsApp. Cuando lo tengas, elige
          <strong> “Tengo un código del club”</strong> y crea tu contraseña.
        </p>
        <div className="input-group-login">
          <User size={18} color="var(--gris-secundario)" strokeWidth={1.5} />
          <input type="text" placeholder="RUT (opcional, para el mensaje)" value={rut} onChange={(e) => setRut(e.target.value)} />
        </div>
        <button type="button" className="btn-electric mt-20" onClick={onWhatsApp}>Pedir código por WhatsApp</button>
        <button type="button" className="btn-secondary mt-10" onClick={() => { setCodigoDelClub(true); setPaso('canjear'); }}>
          Tengo un código del club
        </button>
        <button type="button" className="btn-volver-texto mt-15" onClick={onVolver}>
          <ChevronLeft size={16} /> Volver al ingreso
        </button>
      </div>
    );
  }

  return (
    <form className="login-form-real fade-in" onSubmit={pedirCodigo} style={{ borderRadius: 'var(--radius-lg)' }}>
      <h4 className="login-form-title">Primer ingreso o clave olvidada</h4>
      <p className="acceso-codigo-ayuda">Te enviaremos un código de 6 dígitos al correo registrado en el club para que crees tu contraseña.</p>
      <div className="input-group-login">
        <User size={18} color="var(--gris-secundario)" strokeWidth={1.5} />
        <input type="text" placeholder="RUT" value={rut} onChange={(e) => setRut(e.target.value)} required />
      </div>
      {sinCorreo && (
        <div className="acceso-codigo-aviso" role="status">
          <p>{sinCorreo}</p>
          <button type="button" className="btn-secondary" onClick={onWhatsApp}>Escribir al club por WhatsApp</button>
        </div>
      )}
      <button type="submit" className="btn-electric mt-20" disabled={enviando}>{enviando ? 'Enviando…' : 'Enviar código a mi correo'}</button>
      <button type="button" className="btn-secondary mt-10" onClick={() => { setCodigoDelClub(true); setPaso('canjear'); }}>
        Tengo un código del club
      </button>
      <button type="button" className="btn-volver-texto mt-15" onClick={onVolver}>
        <ChevronLeft size={16} /> Volver al ingreso
      </button>
    </form>
  );
}

const REDES_CONOCENOS = [['instagram', 'Instagram'], ['facebook', 'Facebook'], ['tiktok', 'TikTok'], ['youtube', 'YouTube'], ['web', 'Sitio web']];

// Página Conócenos: la arma el super admin desde el Panel; solo se muestra lo que tiene contenido.
function ConocenosPublico({ abrirContactoWhatsApp }) {
  const [d, setD] = useState(null);
  useEffect(() => { api.conocenosAPI.get().then(setD).catch(() => setD({})); }, []);
  if (!d) return <p className="text-muted text-center mt-20">Cargando...</p>;
  const wa = String(d.whatsapp || '').replace(/\D/g, '');
  const redes = REDES_CONOCENOS.filter(([k]) => d.redes?.[k]);
  const parrafos = (texto) => String(texto).split(/\n{2,}/).map((t, i) => <p key={i} className="conocenos-texto">{t}</p>);
  return (
    <div className="fade-in">
      <h3 className="section-title mt-20">Conócenos</h3>
      <div className="card mb-15" style={{ borderRadius: 'var(--radius-lg)', boxShadow: '0 12px 28px rgba(15,23,42,0.06)', textAlign: 'center' }}>
        <LogoAvatar nombre="Centro de Cultura Física" logoUrl="/logos/club-logo.png" tipo="club" size={72} borderRadius="999px" style={{ display: 'flex', margin: '0 auto 10px' }} />
        <h4 style={{ margin: '0 0 6px', fontSize: '18px', fontWeight: 900 }}>{DATOS_CLUB.nombre}</h4>
        {d.descripcion && <p style={{ margin: '0 0 12px', fontSize: '14px', color: 'var(--texto-secundario)', lineHeight: 1.5 }}>{d.descripcion}</p>}
        <button className="btn-electric mt-15" onClick={abrirContactoWhatsApp}><MessageCircle size={16} /> Escríbenos por WhatsApp</button>
      </div>

      {d.historia && <div className="card mb-15 conocenos-card"><h4>Nuestra historia</h4>{parrafos(d.historia)}</div>}

      {d.fotos?.length > 0 && (
        <div className="card mb-15 conocenos-card">
          <h4>Fotos</h4>
          <div className="conocenos-fotos">
            {d.fotos.map((f) => (
              <figure key={f.url}>
                <img src={absolutizarLogoUrl(f.url)} alt={f.titulo || 'Foto del club'} loading="lazy" />
                {f.titulo && <figcaption>{f.titulo}</figcaption>}
              </figure>
            ))}
          </div>
        </div>
      )}

      {(d.secciones || []).map((x) => (
        <div key={x.titulo} className="card mb-15 conocenos-card"><h4>{x.titulo}</h4>{parrafos(x.texto)}</div>
      ))}

      {d.directorio?.length > 0 && (
        <div className="card mb-15 conocenos-card">
          <h4>Directorio</h4>
          {d.directorio.map((p) => (
            <p key={`${p.cargo}-${p.nombre}`} className="conocenos-fila" style={{ margin: 0 }}><Users size={18} /> <span>{p.cargo && <strong>{p.cargo}: </strong>}{p.nombre}</span></p>
          ))}
        </div>
      )}

      {(wa || d.correo || d.direccion || redes.length > 0) && (
        <div className="card mb-15 conocenos-card">
          <h4>Contacto</h4>
          {wa && <a className="conocenos-fila" href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer"><MessageCircle size={18} /> {d.whatsapp}</a>}
          {d.correo && <a className="conocenos-fila" href={`mailto:${d.correo}`}><Mail size={18} /> {d.correo}</a>}
          {redes.map(([k, t]) => <a key={k} className="conocenos-fila" href={d.redes[k]} target="_blank" rel="noreferrer"><ExternalLink size={18} /> {t}</a>)}
          {d.direccion && (
            <>
              <a className="conocenos-fila" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(d.direccion)}`} target="_blank" rel="noreferrer"><MapPin size={18} /> {d.direccion} · Cómo llegar</a>
              <iframe title="Ubicación del club en el mapa" className="conocenos-mapa" loading="lazy" referrerPolicy="no-referrer-when-downgrade"
                src={`https://maps.google.com/maps?q=${encodeURIComponent(d.direccion)}&z=16&output=embed`} />
            </>
          )}
        </div>
      )}

      <div className="card mb-15 conocenos-card">
        <h4>¿Quieres ser parte?</h4>
        <p className="conocenos-texto">Escríbenos para conocer las ramas, categorías y horarios de entrenamiento, o para hacerte socio del club.</p>
        <button className="btn-secondary" onClick={abrirContactoWhatsApp}><MessageCircle size={16} /> Quiero más información</button>
      </div>
    </div>
  );
}

function PublicFacadePanel({
  codigoCorreoPendiente,
  limpiarCodigoCorreoPendiente,
  vistaPublica,
  mostrarFormularioLogin,
  abrirFormularioLogin,
  tipoLoginSeleccionado,
  handleLoginSubmit,
  rutInput,
  setRutInput,
  passInput,
  setPassInput,
  volverInicioLogin,
  comunicacionesPublicas,
  ingresarATorneo,
  onTemaTorneo,
}) {
  const [mostrarClave, setMostrarClave] = useState(false);
  // null = formulario de ingreso normal; 'pedir' | 'canjear' = acceso con
  // código por correo (AccesoConCodigo).
  const [modoCodigo, setModoCodigo] = useState(null);
  const [destinoCodigo, setDestinoCodigo] = useState('');
  // Torneo en curso marcado "Mostrar en la portada": sin él no hay botón de visitas.
  const [torneoPortada, setTorneoPortada] = useState(null);
  const [equiposTorneo, setEquiposTorneo] = useState([]);
  const [accesoTorneo, setAccesoTorneo] = useState({ club: '', rut: '', buscar: '' });
  const [entrandoTorneo, setEntrandoTorneo] = useState(false);
  // Un club puede tener equipo en una o varias categorías: se elige el club, el RUT dice cuál.
  const clubesTorneo = [...equiposTorneo.reduce((m, e) => {
    const previo = m.get(e.nombre_equipo);
    // Se queda con la fila que tenga logo/colores si alguna categoría los tiene.
    if (!previo || (!previo.logo_url && e.logo_url) || (!previo.color_primario && e.color_primario)) m.set(e.nombre_equipo, { ...previo, ...e, logo_url: e.logo_url || previo?.logo_url, color_primario: e.color_primario || previo?.color_primario, color_secundario: e.color_secundario || previo?.color_secundario });
    return m;
  }, new Map()).values()].sort((a, b) => a.nombre_equipo.localeCompare(b.nombre_equipo, 'es'));
  const clubElegido = clubesTorneo.find((c) => c.nombre_equipo === accesoTorneo.club) || null;
  const temaClub = temaDeEquipo(clubElegido);
  const clubesFiltrados = clubesTorneo.filter((c) => c.nombre_equipo.toLowerCase().includes(accesoTorneo.buscar.trim().toLowerCase()));

  // El header de la app toma los colores y el logo del club elegido.
  useEffect(() => {
    onTemaTorneo?.(temaClub && torneoPortada ? { ...temaClub, torneo: torneoPortada.nombre_torneo } : null);
    return () => onTemaTorneo?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accesoTorneo.club, torneoPortada]);

  useEffect(() => {
    let activo = true;
    api.torneosAPI.getAll()
      .then((lista) => {
        if (!activo) return;
        const t = (Array.isArray(lista) ? lista : []).find((x) => x.mostrar_en_portada && x.estado !== 'finalizado') || null;
        setTorneoPortada(t);
        // QR del afiche (?torneo=ID): abre directo el acceso con club + RUT.
        if (t && new URLSearchParams(window.location.search).get('torneo') === String(t.id_torneo)) abrirFormularioLogin('invitado');
        if (t) api.torneosAPI.equipos.getAll(t.id_torneo).then((eq) => { if (activo) setEquiposTorneo(Array.isArray(eq) ? eq : []); }).catch(() => {});
      })
      .catch(() => {});
    return () => { activo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const entrarAlTorneo = async (event) => {
    event.preventDefault();
    if (!accesoTorneo.club || !api.validarRutChileno(accesoTorneo.rut)) {
      showToast({ message: 'Elige tu club e ingresa tu RUT con dígito verificador.', type: 'error' });
      return;
    }
    setEntrandoTorneo(true);
    try {
      const acceso = await api.torneosAPI.acceso(torneoPortada.id_torneo, accesoTorneo.club, accesoTorneo.rut, accesoTorneo.clave);
      ingresarATorneo({ torneo: torneoPortada, nombre: acceso.nombre, acceso });
    } catch (error) {
      // RUT de super admin: entra a cualquier club, pero pide su contraseña.
      if (error.code === 'REQUIERE_CLAVE') setAccesoTorneo((a) => ({ ...a, pideClave: true }));
      showToast({ message: error.message || 'No se pudo ingresar.', type: 'error' });
    } finally {
      setEntrandoTorneo(false);
    }
  };

  // El login respondió USAR_CODIGO_CORREO (App.jsx): abrir directo el paso
  // de ingresar el código, que el backend ya envió.
  useEffect(() => {
    if (!codigoCorreoPendiente) return;
    setDestinoCodigo(codigoCorreoPendiente.destino || '');
    setModoCodigo('canjear');
  }, [codigoCorreoPendiente]);

  const salirModoCodigo = () => {
    setModoCodigo(null);
    limpiarCodigoCorreoPendiente?.();
  };

  const abrirContactoWhatsApp = () => {
    const mensaje = encodeURIComponent('Hola! Quiero ser parte de la familia deportiva del Club Centro de Cultura Física.');
    window.open(`https://wa.me/56953297869?text=${mensaje}`, '_blank');
  };

  // Respaldo cuando la cuenta no tiene correo registrado (o el envío de
  // correos no está configurado): escribir al club por WhatsApp para que
  // restablezca la clave desde Usuarios y Cuentas.
  const abrirRecuperarClave = () => {
    const rut = String(rutInput || '').trim();
    const mensaje = encodeURIComponent(
      `Hola! Necesito mi código de activación para entrar a la app del club (primer ingreso o clave olvidada).${rut ? ` Mi RUT es: ${rut}.` : ''}`
    );
    window.open(`https://wa.me/56953297869?text=${mensaje}`, '_blank');
  };

  return (
    <>
      {vistaPublica === 'inicio' && (
        <div className={`text-center login-card-main hero-panel ${temaClub && tipoLoginSeleccionado === 'invitado' ? 'hero-equipo' : ''}`} style={{ borderRadius: 'var(--radius-lg)', boxShadow: '0 18px 44px rgba(15,23,42,0.08)', ...(tipoLoginSeleccionado === 'invitado' ? estiloTema(temaClub) : {}) }}>
          <div className="hero-official-stack">
            <span className="hero-badge" style={{ borderRadius: 'var(--radius-pill)', padding: '7px 16px', fontWeight: '800', display: 'inline-flex', alignItems: 'center' }}>
              Portal Oficial
            </span>
            {tipoLoginSeleccionado === 'invitado' && clubElegido
              ? <LogoAvatar nombre={clubElegido.nombre_equipo} logoUrl={clubElegido.logo_url} tipo="club" size={112} borderRadius="18px" objectFit="contain" className="home-brand-logo-only" style={{ display: 'flex', margin: '0 auto', ...(clubElegido.logo_url ? { border: 'none', background: 'transparent', boxShadow: 'none' } : {}) }} />
              : <LogoAvatar nombre="Centro de Cultura Física" logoUrl="/logos/club-logo.png" tipo="club" size={96} borderRadius="999px" className="home-brand-logo-only" style={{ display: 'flex', margin: '0 auto' }} />}
          </div>

          {!mostrarFormularioLogin ? (
            <div className="login-botones-iniciales">
              <button className="btn-electric access-users-btn" onClick={() => abrirFormularioLogin('socios')}>
                <User size={18} /> Ingreso Usuarios CCF
              </button>
              {torneoPortada && (
                <button className="btn-secondary access-visits-btn acceso-torneo-btn mt-15" onClick={() => abrirFormularioLogin('invitado')}>
                  {torneoPortada.logo_url ? <img src={absolutizarLogoUrl(torneoPortada.logo_url)} alt="" /> : <Trophy size={18} />}
                  {torneoPortada.nombre_torneo}
                </button>
              )}
              <div className="cta-contacto-card" style={{ borderRadius: 'var(--radius-lg)', boxShadow: '0 14px 34px rgba(15,23,42,0.14)', marginTop: '22px' }}>
                <h3 style={{ margin: '0 0 6px 0', fontSize: '18px', fontWeight: '900' }}>Club Centro de Cultura Física</h3>
                <p style={{ margin: 0, fontSize: '13px', color: 'rgba(255,255,255,0.85)', lineHeight: '1.5' }}>
                  ¿Quieres ser parte de nuestra familia deportiva?
                </p>
                <button className="btn-contacto" onClick={abrirContactoWhatsApp}>
                  Contáctanos, haz clic acá
                </button>
              </div>
            </div>
          ) : modoCodigo ? (
            <AccesoConCodigo
              key={`${modoCodigo}-${codigoCorreoPendiente?.solicitadoEn || 0}`}
              rut={rutInput}
              setRut={setRutInput}
              pasoInicial={modoCodigo}
              destinoInicial={destinoCodigo}
              onVolver={salirModoCodigo}
              onListo={() => { setPassInput(''); salirModoCodigo(); }}
              onWhatsApp={abrirRecuperarClave}
            />
          ) : tipoLoginSeleccionado === 'invitado' && torneoPortada ? (
            <form className="login-form-real fade-in" onSubmit={entrarAlTorneo} style={{ borderRadius: 'var(--radius-lg)' }}>
              {!clubElegido ? (
                <>
                  <h4 className="login-form-title">{torneoPortada.nombre_torneo}</h4>
                  <p className="acceso-codigo-ayuda">Busca tu club y entra con tu RUT para ver el fixture, votar y seguir a tu equipo.</p>
                  {clubesTorneo.length > 6 && (
                    <input className="form-input mb-10" type="search" placeholder="Buscar club..." aria-label="Buscar club" value={accesoTorneo.buscar} onChange={(e) => setAccesoTorneo((a) => ({ ...a, buscar: e.target.value }))} />
                  )}
                  <div className="acceso-clubes" role="radiogroup" aria-label="Tu club">
                    {clubesFiltrados.map((c) => {
                      const t = temaDeEquipo(c);
                      return (
                        <button key={c.nombre_equipo} type="button" role="radio" aria-checked={false} className="acceso-club" style={estiloTema(t)} onClick={() => setAccesoTorneo((a) => ({ ...a, club: c.nombre_equipo }))}>
                          <LogoAvatar nombre={c.nombre_equipo} logoUrl={c.logo_url} tipo="club" size={44} borderRadius="12px" />
                          <span>{c.nombre_equipo}</span>
                        </button>
                      );
                    })}
                    {clubesFiltrados.length === 0 && <p className="text-muted">No hay clubes con ese nombre.</p>}
                  </div>
                </>
              ) : (
                <>
                  <div className="acceso-club-elegido" style={estiloTema(temaClub)}>
                    <strong>{clubElegido.nombre_equipo}</strong>
                    <span>{torneoPortada.nombre_torneo}</span>
                  </div>
                  <div className="input-group-login mt-15">
                    <User size={18} color="var(--gris-secundario)" strokeWidth={1.5} />
                    <input type="text" autoComplete="off" placeholder="Tu RUT (ej. 12.345.678-5)" aria-label="Tu RUT" value={accesoTorneo.rut} onChange={(e) => setAccesoTorneo((a) => ({ ...a, rut: e.target.value, pideClave: false, clave: '' }))} required autoFocus />
                  </div>
                  {accesoTorneo.pideClave && (
                    <div className="input-group-login mt-10">
                      <Lock size={18} color="var(--gris-secundario)" strokeWidth={1.5} />
                      <input type="password" autoComplete="current-password" placeholder="Contraseña de super admin" aria-label="Contraseña de super admin" value={accesoTorneo.clave || ''} onChange={(e) => setAccesoTorneo((a) => ({ ...a, clave: e.target.value }))} required autoFocus />
                    </div>
                  )}
                  <p className="acceso-codigo-ayuda" style={{ marginTop: '8px' }}>Entras si tu RUT está en la planilla de tu club. Si no apareces, pídele a tu entrenador que te agregue.</p>
                  <button type="submit" className="btn-electric mt-15 acceso-club-entrar" style={estiloTema(temaClub)} disabled={entrandoTorneo}>{entrandoTorneo ? 'Verificando…' : 'Entrar al torneo'}</button>
                  <button type="button" className="btn-volver-texto mt-10" onClick={() => setAccesoTorneo((a) => ({ ...a, club: '', rut: '', clave: '', pideClave: false }))}>
                    <ChevronLeft size={16} /> Cambiar de club
                  </button>
                </>
              )}
              <button type="button" className="btn-volver-texto mt-15" onClick={() => { setAccesoTorneo({ club: '', rut: '', buscar: '' }); volverInicioLogin(); }}>
                <ChevronLeft size={16} /> Volver a opciones
              </button>
            </form>
          ) : (
            <form className="login-form-real fade-in" onSubmit={handleLoginSubmit} style={{ borderRadius: 'var(--radius-lg)' }}>
              <h4 className="login-form-title">Acceso Oficial</h4>
              <div className="input-group-login">
                <User size={18} color="var(--gris-secundario)" strokeWidth={1.5} />
                <input type="text" placeholder="RUT" value={rutInput} onChange={e => setRutInput(e.target.value)} required />
              </div>
              <div className="input-group-login mt-10">
                <Lock size={18} color="var(--gris-secundario)" strokeWidth={1.5} />
                <input type={mostrarClave ? 'text' : 'password'} placeholder="Contraseña" value={passInput} onChange={e => setPassInput(e.target.value)} required />
                <button
                  type="button"
                  onClick={() => setMostrarClave((v) => !v)}
                  aria-label={mostrarClave ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '4px', display: 'flex', color: 'var(--gris-secundario)' }}
                >
                  {mostrarClave ? <EyeOff size={18} strokeWidth={1.5} /> : <Eye size={18} strokeWidth={1.5} />}
                </button>
              </div>
              <button type="button" className="btn-volver-texto" style={{ padding: '8px 0', fontSize: '13px' }} onClick={() => setModoCodigo('pedir')}>
                ¿Primera vez u olvidaste tu contraseña?
              </button>
              <button type="submit" className="btn-electric mt-20">Ingresar al Sistema</button>
              <button type="button" className="btn-volver-texto mt-15" onClick={volverInicioLogin}>
                <ChevronLeft size={16} /> Volver a opciones
              </button>
            </form>
          )}
        </div>
      )}

      {vistaPublica === 'noticias' && (
        <div className="fade-in">
          <h3 className="section-title mt-20">Anuncios del Club</h3>
          {comunicacionesPublicas.length === 0 && (
            <div className="card mb-15" style={{ borderRadius: 'var(--radius-lg)', boxShadow: '0 12px 28px rgba(15,23,42,0.06)' }}>
              <h4 style={{ margin: '0 0 6px 0', fontSize: '16px', fontWeight: '900' }}>Sin noticias disponibles</h4>
              <p style={{ margin: 0, fontSize: '13px', color: 'var(--texto-secundario)' }}>
                Aún no hay publicaciones públicas.
              </p>
            </div>
          )}
          {comunicacionesPublicas.map(c => (
            <div key={c.id} className="ios-rrss-card fade-in" style={{ borderRadius: 'var(--radius-lg)', boxShadow: '0 12px 28px rgba(15,23,42,0.06)' }}>
              <div className="ios-rrss-header">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                  <LogoAvatar nombre={c.TITULO} logoUrl={c.logo_url || c.logoUrl} size={26} borderRadius="999px" />
                  <span className="badge-tipo">{c.TIPO_COMUNICADO}</span>
                </span>
                <span className="fecha-comunicado">{c.FECHA}</span>
              </div>
              <h4 className="titulo-comunicado">
                <Bell size={16} style={{ marginRight: '6px' }} />
                {c.TITULO}
              </h4>
              <ContenidoComunicacion texto={c.CUERPO_TEXTO} />
            </div>
          ))}

        </div>
      )}

      {vistaPublica === 'conocenos' && <ConocenosPublico abrirContactoWhatsApp={abrirContactoWhatsApp} />}
    </>
  );
}

export default PublicFacadePanel;
