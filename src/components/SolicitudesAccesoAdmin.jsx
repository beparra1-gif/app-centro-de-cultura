import { useCallback, useEffect, useState } from 'react';
import { KeyRound, X } from 'lucide-react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import { confirmAction } from '../utils/confirmDialog';
import { mensajeCodigoActivacion, telefonoParaWhatsApp } from '../utils/codigoActivacion';

// Bandeja de las solicitudes de acceso enviadas desde la portada
// (SolicitudAcceso.jsx). Cada una llega cruzada con el padrón: el admin marca a
// qué deportistas vincular y, al aprobar, queda el código listo para WhatsApp.
const TIPO = { apoderado: 'Apoderado/a', jugador: 'Deportista adulto', socio: 'Socio/a' };
const PERFIL = {
  apoderado: 'Apoderado', socio: 'Socio', socio_apoderado: 'Socio y apoderado', jugador: 'Deportista',
  staff: 'Staff', admin: 'Admin', super_admin: 'Super admin', directiva: 'Directiva',
};
const VISIBLES = 5;

const ultimos9 = (t) => String(t || '').replace(/\D/g, '').slice(-9);
const telefonoVisible = (t) => { const d = ultimos9(t); return d.length === 9 ? `+56 ${d[0]} ${d.slice(1, 5)} ${d.slice(5)}` : '—'; };
const fechaCorta = (f) => (f ? new Date(f).toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit' }) : '');

// Qué se muestra de cada deportista y si se puede marcar para vincular.
const estadoDeportista = (s, d) => {
  if (!d.padron) return { tono: 'neutro', texto: 'No está en el padrón' };
  const ficha = [d.padron.categoria, d.padron.rama].filter(Boolean).join(' ') || 'sin categoría';
  const inactivo = d.padron.activo ? '' : ' · inactivo';
  if (s.tipo === 'jugador') {
    return d.padron.edad !== null && d.padron.edad < 18
      ? { tono: 'aviso', texto: `En el padrón (${ficha}${inactivo}) · tiene ${d.padron.edad} años` }
      : { tono: 'ok', texto: `En el padrón (${ficha}${inactivo})` };
  }
  if (d.apoderado === 'mismo') return { tono: 'ok', texto: `Ya está vinculado (${ficha}${inactivo})`, vinculable: true, marcado: true };
  if (d.apoderado === 'otro') {
    return d.apoderado_con_cuenta
      ? { tono: 'aviso', texto: `Ya tiene apoderado: ${d.apoderado_nombre}. Si lo marcas, quedan como familia.`, vinculable: true, marcado: false }
      : { tono: 'aviso', texto: 'Ya tiene otro apoderado sin cuenta: vincúlalo desde su ficha.' };
  }
  return { tono: 'ok', texto: `En el padrón (${ficha}${inactivo}) · sin apoderado`, vinculable: true, marcado: true };
};

// Avisos sobre la cuenta que ya existe con ese RUT.
const avisosCuenta = (s) => {
  const c = s.cuenta;
  if (!c) return s.tipo === 'socio' ? ['La cuota de socio no se activa sola: márcala en su ficha si corresponde.'] : [];
  const avisos = [];
  if (c.privilegiada) avisos.push('Es una cuenta de administrador: solo una cuenta dueña puede aprobarla.');
  if (!c.activa) avisos.push('Su cuenta está inactiva: actívala desde su ficha antes de aprobar.');
  if (!ultimos9(c.telefono)) avisos.push('Su cuenta no tiene teléfono: confirma que es la persona antes de enviar el código.');
  else if (ultimos9(c.telefono) !== ultimos9(s.telefono)) avisos.push('El WhatsApp de la solicitud no coincide con el de su cuenta: el código irá al de la cuenta.');
  return avisos;
};

export default function SolicitudesAccesoAdmin({ onAprobada }) {
  const [lista, setLista] = useState([]);
  const [marcas, setMarcas] = useState({});
  const [resolviendoId, setResolviendoId] = useState(null);
  const [aprobadas, setAprobadas] = useState([]);
  const [verTodas, setVerTodas] = useState(false);

  const cargar = useCallback(async () => {
    try { setLista(await api.solicitudesAccesoAPI.listar('pendiente')); } catch { setLista([]); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial desde la API
  useEffect(() => { void cargar(); }, [cargar]);

  const marcado = (s, d) => marcas[`${s.id}|${d.rut}`] ?? Boolean(estadoDeportista(s, d).marcado);

  const aprobar = async (s) => {
    const vincular = s.tipo === 'apoderado'
      ? s.deportistas.filter((d) => estadoDeportista(s, d).vinculable && marcado(s, d)).map((d) => d.rut)
      : [];
    const detalle = s.cuenta ? 'Ya tiene cuenta: se le genera un código nuevo.' : 'Se crea su cuenta sin contraseña.';
    const vinculo = vincular.length ? ` Queda vinculado a ${vincular.length} deportista${vincular.length === 1 ? '' : 's'}.` : '';
    if (!await confirmAction({ title: 'Aprobar acceso', message: `${s.nombre}. ${detalle}${vinculo}`, confirmText: 'Aprobar' })) return;
    setResolviendoId(s.id);
    try {
      const r = await api.solicitudesAccesoAPI.resolver(s.id, { aprobar: true, vincular });
      setAprobadas((prev) => [{ ...r, id: s.id }, ...prev]);
      showToast({ message: `Acceso aprobado para ${s.nombre}. Envíale el código por WhatsApp.`, type: 'success' });
      await cargar();
      await onAprobada?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo aprobar la solicitud.', type: 'error' });
    } finally {
      setResolviendoId(null);
    }
  };

  const rechazar = async (s) => {
    const motivo = await confirmAction({
      title: 'Rechazar solicitud',
      message: `${s.nombre} no recibirá código.`,
      confirmText: 'Rechazar',
      danger: true,
      pedirTexto: { etiqueta: 'Motivo (opcional)', placeholder: 'Ej: no es del club' },
    });
    if (motivo === false) return;
    setResolviendoId(s.id);
    try {
      await api.solicitudesAccesoAPI.resolver(s.id, { aprobar: false, motivo });
      showToast({ message: 'Solicitud rechazada.', type: 'info' });
      await cargar();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo rechazar la solicitud.', type: 'error' });
    } finally {
      setResolviendoId(null);
    }
  };

  const codigos = aprobadas.length > 0 && (
    <div className="card card-estatica" data-testid="accesos-aprobados" style={{ borderLeft: '4px solid var(--verde-victoria)' }}>
      <h3 style={{ marginTop: 0 }}>Envía el código por WhatsApp</h3>
      <p className="pf-ayuda" style={{ marginTop: 0 }}>Vence en 48 horas y sirve una sola vez. Solo se muestra ahora.</p>
      {aprobadas.map((a) => {
        const numero = telefonoParaWhatsApp(a.telefono);
        return (
          <div key={a.id} className="sa-aprobada">
            <div><b>{a.nombre}</b> · código <b className="sa-codigo">{a.codigo}</b></div>
            {a.vinculados?.length > 0 && <div className="pf-ayuda">Vinculado a: {a.vinculados.join(', ')}</div>}
            {a.omitidos?.length > 0 && <div className="pf-ayuda sa-texto-aviso">Sin vincular: {a.omitidos.join(' · ')}</div>}
            {a.telefono_distinto && <div className="pf-ayuda sa-texto-aviso">Por seguridad se envía al WhatsApp que ya tenía su cuenta, no al de la solicitud.</div>}
            {numero ? (
              <a className="btn-electric tc-btn sa-wsp" href={`https://wa.me/${numero}?text=${encodeURIComponent(mensajeCodigoActivacion(a))}`} target="_blank" rel="noopener noreferrer">
                Enviar por WhatsApp (+{numero})
              </a>
            ) : (
              <span className="pf-ayuda">Sin teléfono válido: entrégalo en persona.</span>
            )}
          </div>
        );
      })}
    </div>
  );

  if (lista.length === 0) return codigos || null;
  const mostradas = verTodas ? lista : lista.slice(0, VISIBLES);
  return (
    <>
      {codigos}
      <div className="card card-estatica" data-testid="solicitudes-acceso-admin" style={{ borderLeft: '4px solid var(--azul-electrico)' }}>
        <h3 style={{ marginTop: 0 }}>Solicitudes de acceso ({lista.length})</h3>
        <p className="pf-ayuda" style={{ marginTop: 0 }}>Personas que pidieron su código desde la app. Revisa los avisos antes de vincular a un deportista.</p>
        {mostradas.map((s) => (
          <div key={s.id} className="sa-solicitud" data-testid="solicitud-acceso">
            <div><b>{s.nombre}</b><span className="sa-chip">{TIPO[s.tipo] || s.tipo}</span></div>
            <div className="pf-ayuda">{s.rut} · {telefonoVisible(s.telefono)}{s.correo ? ` · ${s.correo}` : ''} · {fechaCorta(s.created_at)}</div>
            <div className="pf-ayuda">
              {s.cuenta
                ? `Ya tiene cuenta (${PERFIL[s.cuenta.rol] || s.cuenta.rol}): se le genera un código nuevo.`
                : `Sin cuenta: se crea al aprobar con perfil ${TIPO[s.tipo] || s.tipo}.`}
            </div>
            {avisosCuenta(s).map((t) => <div key={t} className="pf-ayuda sa-texto-aviso">{t}</div>)}
            {s.deportistas.length > 0 && (
              <ul className="sa-deportistas">
                {s.deportistas.map((d) => {
                  const e = estadoDeportista(s, d);
                  const nombre = d.padron?.nombre || d.nombre || d.rut;
                  return (
                    <li key={d.rut}>
                      {e.vinculable ? (
                        <label className="sa-check">
                          <input
                            type="checkbox"
                            checked={marcado(s, d)}
                            onChange={(ev) => setMarcas((m) => ({ ...m, [`${s.id}|${d.rut}`]: ev.target.checked }))}
                          />
                          Vincular a {nombre} <span className="sa-rut">{d.rut}</span>
                        </label>
                      ) : (
                        <span className="sa-check">{nombre} <span className="sa-rut">{d.rut}</span></span>
                      )}
                      <span className={`sa-tag ${e.tono}`}>{e.texto}</span>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="sa-acciones">
              <button type="button" className="btn-electric tc-btn" disabled={resolviendoId === s.id} onClick={() => aprobar(s)}>
                <KeyRound size={14} aria-hidden="true" /> Aprobar y generar código
              </button>
              <button type="button" className="btn-secondary tc-btn" disabled={resolviendoId === s.id} onClick={() => rechazar(s)}>
                <X size={14} aria-hidden="true" /> Rechazar
              </button>
            </div>
          </div>
        ))}
        {lista.length > VISIBLES && (
          <button type="button" className="btn-secondary tc-btn" onClick={() => setVerTodas((v) => !v)}>
            {verTodas ? 'Ver menos' : `Ver las ${lista.length - VISIBLES} restantes`}
          </button>
        )}
      </div>
    </>
  );
}
