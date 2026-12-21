import { useState } from 'react';
import { Check, ChevronLeft, Mail, Phone, Plus, User, X } from 'lucide-react';
import * as api from '../api/client';
import { SECCIONES_AVISO, VERSION_AVISO } from '../legal/avisoPrivacidad';

// Portada sin sesión: quien no tiene cuenta (o perdió la clave y no tiene
// correo) deja sus datos y el club, al aprobar en Usuarios y Cuentas, le envía
// el código por WhatsApp. Se abre también con el enlace ?acceso=solicitar.
const TIPOS = [['apoderado', 'Apoderado/a'], ['jugador', 'Deportista adulto'], ['socio', 'Socio/a']];
const MAX_DEPORTISTAS = 6;
const FILA_VACIA = { rut: '', nombre: '' };

export default function SolicitudAcceso({ onVolver, onTengoCodigo }) {
  const [form, setForm] = useState({ tipo: 'apoderado', rut: '', nombre: '', telefono: '', correo: '', sitio_web: '' });
  const [deportistas, setDeportistas] = useState([{ ...FILA_VACIA }]);
  const [acepta, setAcepta] = useState(false);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [enviada, setEnviada] = useState(false);

  const set = (campo) => (e) => { setForm((f) => ({ ...f, [campo]: e.target.value })); setError(''); };
  const setDeportista = (i, campo) => (e) => {
    const valor = e.target.value;
    setDeportistas((lista) => lista.map((d, j) => (j === i ? { ...d, [campo]: valor } : d)));
    setError('');
  };

  const validar = () => {
    if (!api.validarRutChileno(form.rut)) return 'Revisa tu RUT: el dígito verificador no coincide.';
    if (form.nombre.trim().split(/\s+/).length < 2) return 'Escribe tu nombre y al menos un apellido.';
    if (form.telefono.replace(/\D/g, '').replace(/^56(?=\d{9}$)/, '').length !== 9) return 'Escribe tu celular de 9 dígitos (9 1234 5678).';
    if (form.correo.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.correo.trim())) return 'El correo no es válido.';
    if (form.tipo === 'apoderado') {
      const llenas = deportistas.filter((d) => d.rut.trim() || d.nombre.trim());
      if (!llenas.length) return 'Agrega al menos un deportista con su RUT.';
      const mala = llenas.find((d) => !api.validarRutChileno(d.rut));
      if (mala) return `Revisa el RUT del deportista${mala.nombre.trim() ? ` ${mala.nombre.trim()}` : ''}.`;
    }
    if (!acepta) return 'Debes aceptar el aviso de privacidad.';
    return '';
  };

  const enviar = async (e) => {
    e.preventDefault();
    const problema = validar();
    if (problema) { setError(problema); return; }
    setEnviando(true);
    try {
      await api.solicitudesAccesoAPI.enviar({
        ...form,
        deportistas: form.tipo === 'apoderado' ? deportistas : [],
        acepta_aviso: true,
        aviso_version: VERSION_AVISO,
      });
      setEnviada(true);
    } catch (err) {
      setError(err.message || 'No se pudo enviar la solicitud. Inténtalo de nuevo.');
    } finally {
      setEnviando(false);
    }
  };

  if (enviada) {
    return (
      <div className="login-form-real fade-in sa-listo" role="status">
        <span className="sa-listo-icono" aria-hidden="true"><Check size={28} strokeWidth={2.5} /></span>
        <h4 className="login-form-title">Solicitud enviada</h4>
        <p className="acceso-codigo-ayuda">
          El club la revisará y te enviará tu código por WhatsApp al +56 9 •••• {form.telefono.replace(/\D/g, '').slice(-4)}.
        </p>
        <ol className="sa-pasos">
          <li>Toca «Tengo un código del club».</li>
          <li>Escribe tu RUT y el código.</li>
          <li>Crea tu contraseña y listo.</li>
        </ol>
        <button type="button" className="btn-electric mt-20" onClick={onTengoCodigo}>Tengo un código del club</button>
        <button type="button" className="btn-volver-texto" onClick={onVolver}><ChevronLeft size={16} /> Volver al ingreso</button>
      </div>
    );
  }

  return (
    <form className="login-form-real fade-in sa-form" onSubmit={enviar} noValidate>
      <h4 className="login-form-title">Solicita tu acceso</h4>
      <p className="acceso-codigo-ayuda">Completa tus datos. El club los revisa y te envía tu código por WhatsApp.</p>

      <fieldset className="sa-tipos">
        <legend className="sa-legend">¿Quién eres?</legend>
        {TIPOS.map(([valor, etiqueta]) => (
          <label key={valor} className={`sa-tipo ${form.tipo === valor ? 'activo' : ''}`}>
            <input type="radio" name="sa-tipo" value={valor} checked={form.tipo === valor} onChange={set('tipo')} />
            {etiqueta}
          </label>
        ))}
      </fieldset>

      <label className="sa-etiqueta" htmlFor="sa-rut">{form.tipo === 'jugador' ? 'Tu RUT de deportista' : 'Tu RUT'}</label>
      <div className="input-group-login">
        <User size={18} color="var(--gris-secundario)" strokeWidth={1.5} aria-hidden="true" />
        <input id="sa-rut" type="text" autoComplete="off" placeholder="12.345.678-9" value={form.rut} onChange={set('rut')} />
      </div>

      <label className="sa-etiqueta" htmlFor="sa-nombre">Nombre y apellidos</label>
      <div className="input-group-login">
        <User size={18} color="var(--gris-secundario)" strokeWidth={1.5} aria-hidden="true" />
        <input id="sa-nombre" type="text" autoComplete="name" placeholder="Carolina Rojas Soto" value={form.nombre} onChange={set('nombre')} />
      </div>

      <label className="sa-etiqueta" htmlFor="sa-telefono">Tu WhatsApp</label>
      <div className="input-group-login">
        <Phone size={18} color="var(--gris-secundario)" strokeWidth={1.5} aria-hidden="true" />
        <span className="sa-prefijo">+56</span>
        <input id="sa-telefono" type="tel" inputMode="tel" autoComplete="tel-national" placeholder="9 1234 5678" value={form.telefono} onChange={set('telefono')} />
      </div>

      <label className="sa-etiqueta" htmlFor="sa-correo">Correo (opcional)</label>
      <div className="input-group-login">
        <Mail size={18} color="var(--gris-secundario)" strokeWidth={1.5} aria-hidden="true" />
        <input id="sa-correo" type="email" autoComplete="email" placeholder="nombre@correo.cl" value={form.correo} onChange={set('correo')} />
      </div>

      {form.tipo === 'apoderado' && (
        <fieldset className="sa-deportistas-form">
          <legend className="sa-legend">Tus deportistas</legend>
          {deportistas.map((d, i) => (
            <div key={i} className="sa-fila-dep">
              <input type="text" autoComplete="off" aria-label={`RUT del deportista ${i + 1}`} placeholder="RUT" value={d.rut} onChange={setDeportista(i, 'rut')} />
              <input type="text" autoComplete="off" aria-label={`Nombre del deportista ${i + 1}`} placeholder="Nombre" value={d.nombre} onChange={setDeportista(i, 'nombre')} />
              {deportistas.length > 1 && (
                <button type="button" className="sa-quitar" aria-label={`Quitar deportista ${i + 1}`} onClick={() => setDeportistas((lista) => lista.filter((_, j) => j !== i))}>
                  <X size={18} aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
          {deportistas.length < MAX_DEPORTISTAS && (
            <button type="button" className="sa-agregar" onClick={() => setDeportistas((lista) => [...lista, { ...FILA_VACIA }])}>
              <Plus size={16} aria-hidden="true" /> Agregar otro deportista
            </button>
          )}
        </fieldset>
      )}

      {/* Campo trampa: invisible para las personas; si llega lleno, es un bot. */}
      <div className="sa-trampa" aria-hidden="true">
        <label htmlFor="sa-sitio">No llenar</label>
        <input id="sa-sitio" type="text" tabIndex={-1} autoComplete="off" value={form.sitio_web} onChange={set('sitio_web')} />
      </div>

      <label className="sa-acepta">
        <input type="checkbox" checked={acepta} onChange={(e) => { setAcepta(e.target.checked); setError(''); }} />
        Leí y acepto el aviso de privacidad del club
      </label>
      <details className="sa-aviso">
        <summary className="sa-aviso-resumen">Ver aviso de privacidad</summary>
        <div className="sa-aviso-texto" tabIndex={0} role="region" aria-label="Aviso de privacidad">
          {SECCIONES_AVISO.map((s) => <p key={s.titulo}><strong>{s.titulo}.</strong> {s.texto}</p>)}
        </div>
      </details>

      {error && <p className="sa-error" role="alert">{error}</p>}
      <button type="submit" className="btn-electric mt-20" disabled={enviando}>{enviando ? 'Enviando…' : 'Enviar solicitud'}</button>
      <button type="button" className="btn-volver-texto" onClick={onVolver}><ChevronLeft size={16} /> Volver al ingreso</button>
    </form>
  );
}
