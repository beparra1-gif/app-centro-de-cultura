import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import useModalAccesible from '../utils/useModalAccesible';
import FichaProfesor from './FichaProfesor';
import CuentaTransferencia from './CuentaTransferencia';
import SolicitudAcceso from './SolicitudAcceso';
import { CUENTA_DEPORTISTAS } from '../legal/cuentasBancarias';
import { CONDICIONES_DONACIONES, VERSION_DONACIONES } from '../legal/donaciones';
import { Bell, ChevronLeft, HandHeart, Handshake, Info, X, ExternalLink, Eye, EyeOff, Lock, Mail, MapPin, MessageCircle, Trophy, User, Users } from 'lucide-react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import LogoAvatar from './LogoAvatar';
import { absolutizarLogoUrl } from '../utils/logoResolver';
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
// Si la cuenta no tiene correo o el envío no está configurado, ofrece la
// solicitud de acceso (SolicitudAcceso): el club aprueba y manda el código.
// pasoInicial 'club' abre directo "Tengo un código del club".
function AccesoConCodigo({ rut, setRut, pasoInicial, destinoInicial, onVolver, onListo, onSolicitar }) {
  const [paso, setPaso] = useState(pasoInicial === 'club' ? 'canjear' : (pasoInicial || 'pedir'));
  const [destino, setDestino] = useState(destinoInicial || '');
  const [codigo, setCodigo] = useState('');
  const [nuevaClave, setNuevaClave] = useState('');
  const [confirmacion, setConfirmacion] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [sinCorreo, setSinCorreo] = useState('');
  // true = el código lo entregó el club (WhatsApp/en persona), no llegó al correo.
  const [codigoDelClub, setCodigoDelClub] = useState(pasoInicial === 'club');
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
          Pide tu código al club con tus datos. Cuando te llegue por WhatsApp, elige
          <strong> “Tengo un código del club”</strong> y crea tu contraseña.
        </p>
        <button type="button" className="btn-electric mt-10" onClick={onSolicitar}>Solicitar mi código</button>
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
          <button type="button" className="btn-secondary" onClick={onSolicitar}>Solicitar mi código al club</button>
        </div>
      )}
      <button type="submit" className="btn-electric mt-20" disabled={enviando}>{enviando ? 'Enviando…' : 'Enviar código a mi correo'}</button>
      <button type="button" className="btn-secondary mt-10" onClick={() => { setCodigoDelClub(true); setPaso('canjear'); }}>
        Tengo un código del club
      </button>
      <button type="button" className="btn-volver-texto" onClick={onSolicitar}>¿No tienes cuenta? Solicita tu acceso</button>
      <button type="button" className="btn-volver-texto mt-15" onClick={onVolver}>
        <ChevronLeft size={16} /> Volver al ingreso
      </button>
    </form>
  );
}

const REDES_CONOCENOS = [['instagram', 'Instagram'], ['facebook', 'Facebook'], ['tiktok', 'TikTok'], ['youtube', 'YouTube'], ['web', 'Sitio web']];

// Página Conócenos: portada para quienes quieren entrar al club. La arma el
// super admin desde el Panel; solo se muestra lo que tiene contenido.
function HojaDonaciones({ onCerrar }) {
  useModalAccesible(true, onCerrar);
  const [tipo, setTipo] = useState('donacion');
  const [anonimo, setAnonimo] = useState(false);
  const [archivo, setArchivo] = useState(null);
  const [enviando, setEnviando] = useState(false);
  const [enviado, setEnviado] = useState(null);
  const esDonacion = tipo === 'donacion';

  const enviar = async (e) => {
    e.preventDefault();
    const datos = new FormData(e.currentTarget);
    if (!String(datos.get('correo') || '').trim() && !String(datos.get('telefono') || '').trim()) {
      showToast({ message: 'Deja un correo o un teléfono para contactarte.', type: 'error' });
      return;
    }
    datos.set('tipo', tipo);
    datos.set('anonimo', String(esDonacion && anonimo));
    datos.set('acepta', String(datos.get('acepta') === 'on'));
    datos.delete('comprobante');
    if (esDonacion && archivo) datos.set('comprobante', archivo);
    setEnviando(true);
    try {
      await api.aportesAPI.enviar(datos);
      setEnviado(tipo);
    } catch (err) {
      showToast({ message: err.message || 'No se pudo enviar. Intenta de nuevo.', type: 'error' });
    } finally {
      setEnviando(false);
    }
  };

  return createPortal(
    <div className="na-fondo" role="presentation" onClick={onCerrar}>
      <div className="na-hoja cn-hoja-donaciones" role="dialog" aria-modal="true" aria-labelledby="cn-don-titulo" onClick={(e) => e.stopPropagation()}>
        <header className="na-hoja-cabecera">
          <strong id="cn-don-titulo">Donaciones y auspicios</strong>
          <button type="button" className="fp-cerrar" onClick={onCerrar} aria-label="Cerrar"><X size={20} /></button>
        </header>

        {enviado ? (
          <div className="cn-don-listo" role="status">
            <span className="cn-don-listo-icono" aria-hidden="true"><HandHeart size={34} /></span>
            <h3>¡Muchas gracias!</h3>
            <p>{enviado === 'auspicio'
              ? 'Recibimos tus datos. La directiva del club te contactará para conversar el auspicio.'
              : 'Recibimos tu donación. La directiva la revisará y te contactará si hace falta algún dato.'}</p>
            <button type="button" className="btn-electric" onClick={onCerrar}>Listo</button>
          </div>
        ) : (
          <form className="cn-don-form" onSubmit={enviar}>
            <div className="cn-don-tipo" role="radiogroup" aria-label="¿Qué quieres hacer?">
              {[['donacion', 'Donar', HandHeart], ['auspicio', 'Auspiciar', Handshake]].map(([v, t, Icono]) => (
                <button key={v} type="button" role="radio" aria-checked={tipo === v} className={tipo === v ? 'activo' : ''} onClick={() => setTipo(v)}>
                  <Icono size={18} aria-hidden="true" /> {t}
                </button>
              ))}
            </div>
            <p className="cn-don-intro">{esDonacion
              ? 'Transfiere a la cuenta del club y cuéntanos de tu aporte. Si ya transferiste, adjunta el comprobante.'
              : 'Déjanos tus datos y qué te gustaría auspiciar. Te contactaremos.'}</p>

            <label className="cn-campo"><span>{esDonacion ? 'Tu nombre' : 'Nombre de contacto'}</span>
              <input name="nombre" required maxLength={120} autoComplete="name" />
            </label>
            {!esDonacion && (
              <label className="cn-campo"><span>Empresa o marca</span>
                <input name="empresa" maxLength={120} autoComplete="organization" />
              </label>
            )}
            <div className="cn-campos-dos">
              <label className="cn-campo"><span>Correo</span>
                <input name="correo" type="email" maxLength={120} autoComplete="email" />
              </label>
              <label className="cn-campo"><span>Teléfono</span>
                <input name="telefono" type="tel" maxLength={30} autoComplete="tel" placeholder="+56 9" />
              </label>
            </div>
            <label className="cn-campo"><span>{esDonacion ? 'Monto donado (opcional)' : 'Monto aproximado (opcional)'}</span>
              <input name="monto" inputMode="numeric" maxLength={12} placeholder="$" />
            </label>
            {esDonacion ? (
              <>
                <CuentaTransferencia cuenta={{ ...CUENTA_DEPORTISTAS, titulo: 'Cuenta para donar' }} />
                <label className="cn-campo cn-archivo">
                  <span>Comprobante de transferencia (opcional)</span>
                  <input name="comprobante" type="file" accept="image/png,image/jpeg,image/webp,application/pdf" onChange={(e) => setArchivo(e.target.files?.[0] || null)} />
                  <small>{archivo ? archivo.name : 'Imagen o PDF, máximo 5 MB.'}</small>
                </label>
                <fieldset className="cn-don-publicar">
                  <legend>¿Cómo quieres aparecer?</legend>
                  <label><input type="radio" name="publicar" checked={!anonimo} onChange={() => setAnonimo(false)} /> <span><strong>Con mi nombre</strong>Para agradecerte en la página del club.</span></label>
                  <label><input type="radio" name="publicar" checked={anonimo} onChange={() => setAnonimo(true)} /> <span><strong>Anónima</strong>Tu nombre no se publica en ninguna parte.</span></label>
                </fieldset>
              </>
            ) : (
              <label className="cn-campo"><span>¿Qué te gustaría auspiciar?</span>
                <textarea name="descripcion" required maxLength={2000} rows={4} placeholder="Ej.: camisetas de una categoría, un torneo, implementación…" />
              </label>
            )}

            <details className="cn-don-condiciones">
              <summary>Ver condiciones de donaciones y auspicios</summary>
              {CONDICIONES_DONACIONES.map((c) => (
                <section key={c.titulo} className="cn-condicion">
                  <h4>{c.titulo}</h4>
                  <p>{c.texto}</p>
                </section>
              ))}
              <p className="cn-version">Condiciones vigentes desde {VERSION_DONACIONES}.</p>
            </details>
            <label className="cn-don-acepto"><input type="checkbox" name="acepta" required /> <span>Leí y acepto las condiciones y el uso de mis datos para contactarme.</span></label>

            <button type="submit" className="btn-electric cn-don-enviar" disabled={enviando}>
              {enviando ? 'Enviando…' : esDonacion ? 'Enviar donación' : 'Quiero auspiciar'}
            </button>
          </form>
        )}
      </div>
    </div>,
    document.body
  );
}

const ANIO_FUNDACION = 1921;

function ConocenosPublico({ abrirContactoWhatsApp, onIrVistaPublica }) {
  const [d, setD] = useState(null);
  const [hojaDonar, setHojaDonar] = useState(false);
  useEffect(() => { api.conocenosAPI.get().then(setD).catch(() => setD({})); }, []);
  const [gracias, setGracias] = useState([]);
  useEffect(() => { api.conocenosAPI.agradecimientos().then((l) => setGracias(Array.isArray(l) ? l : [])).catch(() => {}); }, []);
  if (!d) return <p className="text-muted text-center mt-20">Cargando...</p>;
  const wa = String(d.whatsapp || '').replace(/\D/g, '');
  const redes = REDES_CONOCENOS.filter(([k]) => d.redes?.[k]);
  const parrafos = (texto) => String(texto).split(/\n{2,}/).map((t, i) => <p key={i} className="conocenos-texto">{t}</p>);
  const profesores = d.profesores || [];
  const categorias = new Set(profesores.flatMap((p) => (p.categorias || []).map((c) => String(c).split('|').pop().trim().toUpperCase())));
  const ramas = new Set(profesores.flatMap((p) => [...(p.ramas || []), ...(p.categorias || []).filter((c) => c.includes('|')).map((c) => c.split('|')[0])]).map((r) => String(r).trim().toUpperCase()).filter(Boolean));
  const cifras = [
    [new Date().getFullYear() - ANIO_FUNDACION, 'años de historia'],
    ramas.size > 0 && [ramas.size, ramas.size === 1 ? 'rama' : 'ramas'],
    categorias.size > 0 && [categorias.size, 'categorías'],
    profesores.length > 0 && [profesores.length, profesores.length === 1 ? 'profesor' : 'profesores'],
  ].filter(Boolean).slice(0, 3);

  return (
    <div className="cn fade-in">
      <header className="cn-hero">
        <div className="cn-hero-foto" style={d.portada ? { backgroundImage: `url(${absolutizarLogoUrl(d.portada)})` } : undefined} aria-hidden="true" />
        <img src="/logos/club-logo.png" alt="Escudo Club Centro de Cultura Física" className="cn-hero-escudo" />
        <h1>Centro de Cultura Física</h1>
        <p className="cn-hero-sub">Viña del Mar · desde {ANIO_FUNDACION}</p>
        {d.descripcion && <p className="cn-hero-desc">{d.descripcion}</p>}
        <div className="cn-cifras">
          {cifras.map(([n, t]) => <div key={t}><strong>{n}</strong><span>{t}</span></div>)}
        </div>
      </header>

      {(d.historia || d.hitos?.length > 0) && (
        <section className="cn-seccion" aria-labelledby="cn-historia">
          <h2 id="cn-historia" className="cn-titulo">Nuestra historia</h2>
          <div className="cn-tarjeta">
            {d.historia && parrafos(d.historia)}
            {d.hitos?.length > 0 && (
              <ol className="cn-linea">
                {d.hitos.map((h, i) => <li key={i}>{h.anio && <strong>{h.anio}</strong>}<span>{h.texto}</span></li>)}
              </ol>
            )}
          </div>
        </section>
      )}

      {d.fotos?.length > 0 && (
        <section className="cn-seccion" aria-labelledby="cn-fotos">
          <h2 id="cn-fotos" className="cn-titulo">Galería</h2>
          <div className="cn-galeria">
            {d.fotos.map((f) => (
              <figure key={f.url}>
                <img src={absolutizarLogoUrl(f.url)} alt={f.titulo || 'Foto del club'} loading="lazy" />
                {f.titulo && <figcaption>{f.titulo}</figcaption>}
              </figure>
            ))}
          </div>
        </section>
      )}

      {d.campeonatos?.length > 0 && (
        <section className="cn-seccion" aria-labelledby="cn-campeonatos">
          <h2 id="cn-campeonatos" className="cn-titulo">Campeonatos</h2>
          <ul className="cn-campeonatos">
            {d.campeonatos.map((c, i) => (
              <li key={i}>
                <span className={`cn-trofeo ${/campe[oó]n/i.test(c.resultado) && !/sub/i.test(c.resultado.split(' ')[0]) ? 'oro' : ''}`} aria-hidden="true"><Trophy size={20} /></span>
                <span><strong>{c.nombre}</strong><small>{[c.anio, c.resultado].filter(Boolean).join(' · ')}</small></span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {profesores.length > 0 && (
        <section className="cn-seccion" aria-labelledby="cn-profes">
          <h2 id="cn-profes" className="cn-titulo">Categorías y profesores</h2>
          <div className="ms-grilla cn-profes">
            {profesores.map((p) => <FichaProfesor key={p.id || p.nombre} p={p} />)}
          </div>
        </section>
      )}

      {(d.secciones || []).map((x) => (
        <section key={x.titulo} className="cn-seccion">
          <h2 className="cn-titulo">{x.titulo}</h2>
          <div className="cn-tarjeta">{parrafos(x.texto)}</div>
        </section>
      ))}


      {d.mostrar_donaciones !== false && gracias.length > 0 && (
        <section className="cn-seccion" aria-labelledby="cn-gracias">
          <h2 id="cn-gracias" className="cn-titulo">Gracias por su apoyo</h2>
          <div className="cn-gracias">
            {gracias.map((g, i) => <span key={`${g.nombre}-${i}`} className={g.tipo === 'auspicio' ? 'auspicio' : ''}>{g.tipo === 'auspicio' ? <Handshake size={14} aria-hidden="true" /> : <HandHeart size={14} aria-hidden="true" />} {g.nombre}</span>)}
          </div>
        </section>
      )}

      {d.direccion && (
        <section className="cn-seccion" aria-labelledby="cn-ubicacion">
          <h2 id="cn-ubicacion" className="cn-titulo">Ubicación</h2>
          <div className="cn-tarjeta">
            <a className="conocenos-fila" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(d.direccion)}`} target="_blank" rel="noreferrer"><MapPin size={18} /> {d.direccion} · Cómo llegar</a>
            <iframe title="Ubicación del club en el mapa" className="conocenos-mapa" loading="lazy" referrerPolicy="no-referrer-when-downgrade"
              src={`https://maps.google.com/maps?q=${encodeURIComponent(d.direccion)}&z=16&output=embed`} />
          </div>
        </section>
      )}

      {d.directorio?.length > 0 && (
        <section className="cn-seccion" aria-labelledby="cn-directorio">
          <h2 id="cn-directorio" className="cn-titulo">Directiva</h2>
          <div className="cn-tarjeta">
            {d.directorio.map((p) => (
              <p key={`${p.cargo}-${p.nombre}`} className="conocenos-fila" style={{ margin: 0 }}><Users size={18} /> <span>{p.cargo && <strong>{p.cargo}: </strong>}{p.nombre}</span></p>
            ))}
          </div>
        </section>
      )}

      <section className="cn-seccion" aria-labelledby="cn-contacto">
        <h2 id="cn-contacto" className="cn-titulo">Contacto</h2>
        <div className="cn-tarjeta">
          {wa && <a className="conocenos-fila" href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer"><MessageCircle size={18} /> {d.whatsapp}</a>}
          {d.correo && <a className="conocenos-fila" href={`mailto:${d.correo}`}><Mail size={18} /> {d.correo}</a>}
          {redes.map(([k, t]) => <a key={k} className="conocenos-fila" href={d.redes[k]} target="_blank" rel="noreferrer"><ExternalLink size={18} /> {t}</a>)}
        </div>
      </section>

      {/* En el body: dentro de .ios-main el position:fixed quedaba al final del contenido. */}
      {createPortal(
        <nav className="cn-barra" aria-label="Acciones de Conócenos">
          <button type="button" className="cn-barra-inicio" onClick={() => onIrVistaPublica?.('inicio')}><ChevronLeft size={18} aria-hidden="true" /> Inicio</button>
          {d.mostrar_donaciones !== false && (
            <button type="button" className="cn-barra-donar" aria-label="Donaciones y auspicios" onClick={() => setHojaDonar(true)}><HandHeart size={18} aria-hidden="true" /> Donar</button>
          )}
          <button type="button" className="cn-barra-parte" onClick={abrirContactoWhatsApp}><MessageCircle size={18} aria-hidden="true" /> Quiero ser parte</button>
        </nav>,
        document.body
      )}

      {hojaDonar && <HojaDonaciones onCerrar={() => setHojaDonar(false)} />}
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
  onIrVistaPublica,
}) {
  const [mostrarClave, setMostrarClave] = useState(false);
  // La animación de bienvenida se ve una vez por sesión del navegador (no al volver del login).
  const [animarBienvenida] = useState(() => {
    try { return !sessionStorage.getItem('bienvenidaVista'); } catch { return true; }
  });
  useEffect(() => { try { sessionStorage.setItem('bienvenidaVista', '1'); } catch { /* modo privado */ } }, []);
  // null = formulario de ingreso normal; 'pedir' | 'canjear' | 'club' = acceso
  // con código (AccesoConCodigo); 'solicitar' = solicitud de acceso al club.
  // ?acceso=solicitar es el enlace que el club comparte con las familias.
  const [modoCodigo, setModoCodigo] = useState(() => (
    new URLSearchParams(window.location.search).get('acceso') === 'solicitar' ? 'solicitar' : null
  ));
  useEffect(() => {
    if (modoCodigo !== 'solicitar') return;
    const params = new URLSearchParams(window.location.search);
    params.delete('acceso');
    window.history.replaceState(null, '', `${window.location.pathname}${params.toString() ? `?${params}` : ''}`);
    abrirFormularioLogin('socios');
  // Solo al cargar: el enlace abre directo el formulario.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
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

  return (
    <>
      {vistaPublica === 'inicio' && !mostrarFormularioLogin && (
        // Bienvenida a pantalla completa: escudo grande, logo con la frase, saludo y entrar.
        <section className={`bienvenida ${animarBienvenida ? 'bienvenida-animada' : ''} ${torneoPortada ? 'con-torneo' : ''}`} aria-label="Bienvenida">
          <span className="bienvenida-olas" aria-hidden="true"><span /><span /></span>
          <span className="bienvenida-marco">
            <span className="bienvenida-anillo" aria-hidden="true" />
            <span className="bienvenida-onda" aria-hidden="true" />
            <img src="/logos/club-logo.png" alt="Escudo Club Centro de Cultura Física" className="bienvenida-escudo" />
          </span>
          <img src="/logos/Club-frase.png" alt="" className="bienvenida-frase" />
          <h1 className="bienvenida-saludo">¡Bienvenido!</h1>
          <button type="button" className="bienvenida-entrar" onClick={() => abrirFormularioLogin('socios')}>
            <User size={18} aria-hidden="true" /> Iniciar sesión
          </button>
          <button type="button" className="bienvenida-torneo bienvenida-conoce" onClick={() => onIrVistaPublica?.('conocenos')}>
            <Info size={18} aria-hidden="true" /> Conócenos
          </button>
          {torneoPortada && (
            // Torneo activo marcado "Mostrar en la portada": ocupa la parte de abajo con su logo al centro.
            <div className="bienvenida-torneo-card">
              <span className="btc-envivo"><span aria-hidden="true" /> Torneo en curso</span>
              <span className="btc-logo">
                {torneoPortada.logo_url ? <img src={absolutizarLogoUrl(torneoPortada.logo_url)} alt="" /> : <Trophy size={40} aria-hidden="true" />}
              </span>
              <strong className="btc-nombre">{torneoPortada.nombre_torneo}</strong>
              {(() => {
                const fechas = [torneoPortada.fecha_inicio, torneoPortada.fecha_fin].filter(Boolean).map((f) => String(f).slice(0, 10).split('-').reverse().slice(0, 2).join('/'));
                const clubes = new Set(equiposTorneo.map((e) => e.nombre_equipo)).size;
                const datos = [torneoPortada.rama && torneoPortada.rama, fechas.length && fechas.join(' al '), clubes > 0 && `${clubes} clubes`].filter(Boolean);
                return datos.length > 0 && <span className="btc-datos">{datos.join(' · ')}</span>;
              })()}
              <button type="button" className="btc-entrar" aria-label={`Ingresar al torneo ${torneoPortada.nombre_torneo}`} onClick={() => abrirFormularioLogin('invitado')}>
                <Trophy size={18} aria-hidden="true" /> Ingresar al torneo
              </button>
            </div>
          )}
        </section>
      )}

      {vistaPublica === 'inicio' && mostrarFormularioLogin && (
        <div className={`text-center login-card-main hero-panel ${temaClub && tipoLoginSeleccionado === 'invitado' ? 'hero-equipo' : ''}`} style={{ borderRadius: 'var(--radius-lg)', boxShadow: '0 18px 44px rgba(15,23,42,0.08)', ...(tipoLoginSeleccionado === 'invitado' ? estiloTema(temaClub) : {}) }}>
          {/* Solo el logo del club visitante en el acceso al torneo; el escudo propio ya no va aquí. */}
          {tipoLoginSeleccionado === 'invitado' && clubElegido && (
            <div className="hero-official-stack">
              <LogoAvatar nombre={clubElegido.nombre_equipo} logoUrl={clubElegido.logo_url} tipo="club" size={112} borderRadius="18px" objectFit="contain" className="home-brand-logo-only" style={{ display: 'flex', margin: '0 auto', ...(clubElegido.logo_url ? { border: 'none', background: 'transparent', boxShadow: 'none' } : {}) }} />
            </div>
          )}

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
          ) : modoCodigo === 'solicitar' ? (
            <SolicitudAcceso onVolver={salirModoCodigo} onTengoCodigo={() => setModoCodigo('club')} />
          ) : modoCodigo ? (
            <AccesoConCodigo
              key={`${modoCodigo}-${codigoCorreoPendiente?.solicitadoEn || 0}`}
              rut={rutInput}
              setRut={setRutInput}
              pasoInicial={modoCodigo}
              destinoInicial={destinoCodigo}
              onVolver={salirModoCodigo}
              onListo={() => { setPassInput(''); salirModoCodigo(); }}
              onSolicitar={() => setModoCodigo('solicitar')}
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
              <h4 className="login-form-title">Iniciar sesión</h4>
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

      {vistaPublica === 'conocenos' && <ConocenosPublico abrirContactoWhatsApp={abrirContactoWhatsApp} onIrVistaPublica={onIrVistaPublica} />}
    </>
  );
}

export default PublicFacadePanel;
