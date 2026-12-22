import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bandage, CalendarOff, Check, FileText, Loader2, ShieldCheck, Stethoscope, TreePalm, Upload, X } from 'lucide-react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import { confirmAction } from '../utils/confirmDialog';
import { hoyLocalISO } from '../utils/fechas';
import { normalizarRutTesoreria as normalizarRut } from '../utils/tesoreriaCuentas';
import useModalAccesible from '../utils/useModalAccesible';
import {
  DOCUMENTOS_AUSENCIA, TIPOS_AUSENCIA, TIPOS_LICENCIA,
  ausenciaVigente, fechaCorta, progresoAusencia, tieneDocumento,
} from '../utils/ausencias';

const ICONOS = { vacaciones: TreePalm, lesion: Bandage, licencia: Stethoscope };
const FORM_VACIO = { tipo: '', fecha_inicio: '', fecha_fin: '', tipo_licencia: '', indicaciones: '', comentario: '' };
const ACEPTA = 'image/jpeg,image/png,image/webp,application/pdf';
const MAX_BYTES = 5 * 1024 * 1024;
const VUELTA = {
  vacaciones: 'Vuelve sola/o a citaciones y Pasar Lista al terminar el período.',
  licencia: 'Vuelve sola/o al terminar el período. Queda en el historial con su tipo.',
  lesion: 'Queda bloqueada/o aunque pase la fecha del reposo, hasta que el staff revise y confirme el alta deportiva.',
};

const muyPesado = (archivo) => {
  if (archivo && archivo.size > MAX_BYTES) {
    showToast({ message: 'El archivo pesa más de 5 MB. Prueba con una foto más liviana o un PDF.', type: 'error' });
    return true;
  }
  return false;
};

// Datos de salud: se bajan con sesión. La pestaña se abre antes del await o
// el navegador la bloquea como ventana emergente.
const abrirDocumento = async (rut, ausencia, documento) => {
  const ventana = window.open('', '_blank');
  try {
    const url = URL.createObjectURL(await api.ausenciasAPI.documento(rut, ausencia.id, documento.id));
    if (ventana) ventana.location.href = url; else window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) {
    ventana?.close();
    showToast({ message: err.message, type: 'error' });
  }
};

function ElegirArchivo({ etiqueta, archivo, onCambio }) {
  return (
    <div className="aus-archivo-fila">
      <label className={`aus-archivo ${archivo ? 'elegido' : ''}`}>
        {archivo ? <Check size={16} aria-hidden="true" /> : <Upload size={16} aria-hidden="true" />}
        <span>{archivo ? archivo.name : etiqueta}</span>
        <input type="file" accept={ACEPTA} className="aus-input-archivo" aria-label={etiqueta}
          onChange={(e) => { const f = e.target.files?.[0] || null; e.target.value = ''; if (!muyPesado(f)) onCambio(f); }} />
      </label>
      {archivo && (
        <button type="button" className="aus-quitar" onClick={() => onCambio(null)} aria-label={`Quitar ${etiqueta}`}>
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function LinksDocumentos({ rut, ausencia, clase }) {
  return (ausencia.documentos || []).filter((d) => !clase || d.clase === clase).map((d) => (
    <button key={d.id} type="button" className="aus-link" onClick={() => abrirDocumento(rut, ausencia, d)}>
      <FileText size={14} aria-hidden="true" /> {clase ? 'Ver' : DOCUMENTOS_AUSENCIA[d.clase]}{d.nombre ? `: ${d.nombre}` : ''}
    </button>
  ));
}

// Ausencias de un deportista en su ficha: informar (vacaciones, lesión o
// licencia), documentos de la lesión, confirmar el alta e historial. La ven
// la familia, el staff y la administración (el servidor valida cada acción).
export default function AusenciasDeportista({ rut, nombre, rol, rutUsuario }) {
  const [historial, setHistorial] = useState([]);
  const [recargar, setRecargar] = useState(0);
  const [abierto, setAbierto] = useState(false);
  const [form, setForm] = useState(FORM_VACIO);
  const [archivos, setArchivos] = useState({});
  const [guardando, setGuardando] = useState(false);
  const [subiendo, setSubiendo] = useState('');
  const esGestion = ['admin', 'super_admin', 'staff'].includes(rol);

  useEffect(() => {
    let cancelado = false;
    if (!rut) return undefined;
    api.jugadoresAPI.getAusencias(rut)
      .then((d) => { if (!cancelado) setHistorial(Array.isArray(d) ? d : []); })
      .catch(() => { if (!cancelado) setHistorial([]); });
    return () => { cancelado = true; };
  }, [rut, recargar]);

  const cerrar = () => {
    setAbierto(false);
    setForm(FORM_VACIO);
    setArchivos({});
  };
  useModalAccesible(abierto, cerrar);

  const hoy = hoyLocalISO();
  const activa = historial.find((a) => ausenciaVigente(a, hoy)) || null;
  const anteriores = historial.filter((a) => a !== activa);
  const campo = (nombreCampo) => (e) => setForm((prev) => ({ ...prev, [nombreCampo]: e.target.value }));
  const archivo = (nombreCampo) => (f) => setArchivos((prev) => ({ ...prev, [nombreCampo]: f }));

  const informar = async (e) => {
    e.preventDefault();
    const error = !form.tipo ? 'Elige el tipo de ausencia.'
      : (!form.fecha_inicio || !form.fecha_fin) ? 'Completa las dos fechas.'
        : form.fecha_fin < form.fecha_inicio ? 'La fecha de término no puede ser anterior a la de inicio.'
          : (form.tipo === 'licencia' && !form.tipo_licencia) ? 'Elige el tipo de licencia.' : '';
    if (error) {
      showToast({ message: error, type: 'error' });
      return;
    }
    setGuardando(true);
    try {
      const { tipo, fecha_inicio: fechaInicio, fecha_fin: fechaFin, comentario } = form;
      await api.jugadoresAPI.reportarAusencia(rut, {
        tipo, fecha_inicio: fechaInicio, fecha_fin: fechaFin, comentario,
        tipo_licencia: tipo === 'licencia' ? form.tipo_licencia : '',
        indicaciones: tipo === 'lesion' ? form.indicaciones : '',
      }, tipo === 'lesion'
        ? { certificado: archivos.certificado, indicaciones: archivos.indicaciones }
        : tipo === 'licencia' ? { licencia: archivos.licencia } : {});
      showToast({
        message: tipo === 'lesion'
          ? 'Lesión informada. El staff ya recibió el aviso; queda fuera de citaciones hasta que confirmen el alta.'
          : 'Ausencia informada. El staff ya recibió el aviso.',
        type: 'success',
      });
      cerrar();
      setRecargar((n) => n + 1);
    } catch (err) {
      showToast({ message: err.message || 'No se pudo informar la ausencia.', type: 'error' });
    } finally {
      setGuardando(false);
    }
  };

  const subirDocumento = async (ausencia, clase, f) => {
    if (!f || muyPesado(f)) return;
    setSubiendo(clase);
    try {
      await api.ausenciasAPI.subirDocumento(rut, ausencia.id, clase, f);
      showToast({
        message: clase === 'alta' ? 'Alta subida. Le avisamos al staff para que la revise y la confirme.' : `${DOCUMENTOS_AUSENCIA[clase]}: listo.`,
        type: 'success',
      });
      setRecargar((n) => n + 1);
    } catch (err) {
      showToast({ message: err.message || 'No se pudo subir el documento.', type: 'error' });
    } finally {
      setSubiendo('');
    }
  };

  const confirmarRegreso = async () => {
    if (activa.tipo === 'lesion' && !(await confirmAction({
      title: 'Confirmar alta deportiva',
      message: `¿Revisaste el alta de ${nombre}? Vuelve de inmediato a citaciones y Pasar Lista.`,
      confirmText: 'Sí, confirmar alta',
    }))) return;
    try {
      await api.ausenciasAPI.confirmarRegreso(activa.id);
      showToast({ message: `${nombre} vuelve a citaciones y Pasar Lista.`, type: 'success' });
      setRecargar((n) => n + 1);
    } catch (err) {
      showToast({ message: err.message || 'No se pudo confirmar.', type: 'error' });
    }
  };

  const cancelar = async () => {
    if (!(await confirmAction({
      title: 'Cancelar ausencia',
      message: `¿Cancelar la ausencia de ${nombre}? Vuelve de inmediato a citaciones y Pasar Lista, y se borran sus documentos.`,
      confirmText: 'Sí, cancelar',
    }))) return;
    try {
      await api.ausenciasAPI.cancelar(activa.id);
      showToast({ message: 'Ausencia cancelada.', type: 'success' });
      setRecargar((n) => n + 1);
    } catch (err) {
      showToast({ message: err.message || 'No se pudo cancelar la ausencia.', type: 'error' });
    }
  };

  const botonSubir = (ausencia, clase, texto) => (
    <label className="aus-subir">
      {subiendo === clase ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Upload size={14} aria-hidden="true" />}
      {texto}
      <input type="file" accept={ACEPTA} className="aus-input-archivo" disabled={Boolean(subiendo)} aria-label={`${texto}: ${DOCUMENTOS_AUSENCIA[clase]}`}
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void subirDocumento(ausencia, clase, f); }} />
    </label>
  );

  const renderActiva = () => {
    const Icono = ICONOS[activa.tipo] || CalendarOff;
    const lesion = activa.tipo === 'lesion';
    const reposoTerminado = lesion && hoy > String(activa.fecha_fin).slice(0, 10);
    const progreso = progresoAusencia(activa, hoy);
    const confirmable = lesion ? tieneDocumento(activa, 'alta') : !activa.tipo && !activa.confirmada_vuelta;
    // El servidor solo deja cancelar a quien la informó o a la administración.
    const puedeCancelar = ['admin', 'super_admin'].includes(rol) || (Boolean(rutUsuario) && normalizarRut(activa.reportado_por_rut) === normalizarRut(rutUsuario));
    return (
      <div data-testid="ausencia-activa">
        <div className="aus-cabecera">
          <Icono size={18} aria-hidden="true" />
          <strong>{activa.tipo ? TIPOS_AUSENCIA[activa.tipo] : 'Ausencia prolongada'}</strong>
        </div>
        <p className="aus-texto">
          <strong>{nombre}</strong>{' '}
          {lesion
            ? (reposoTerminado
              ? `terminó el reposo el ${fechaCorta(activa.fecha_fin)}. Falta el alta deportiva para volver a citaciones y Pasar Lista.`
              : `está con reposo desde el ${fechaCorta(activa.fecha_inicio)}, estimado hasta el ${fechaCorta(activa.fecha_fin)}. Vuelve cuando el staff confirme el alta deportiva.`)
            : `está ausente del ${fechaCorta(activa.fecha_inicio)} al ${fechaCorta(activa.fecha_fin)}. Mientras dure, no se cita ni se le pasa lista.`}
        </p>
        <p className="aus-motivo">{activa.motivo} · informó {activa.reportado_por_nombre || 'el club'}</p>
        {progreso && !reposoTerminado && (
          <div className="aus-progreso">
            <div className="aus-barra"><span style={{ width: `${Math.round((progreso.transcurridos / Math.max(1, progreso.total)) * 100)}%` }} /></div>
            <small>Día {progreso.transcurridos} de {progreso.total}</small>
          </div>
        )}

        {lesion && (
          <ul className="aus-docs" aria-label="Documentos de la lesión">
            {['certificado', 'indicaciones', 'alta'].map((clase) => {
              const subidos = (activa.documentos || []).some((d) => d.clase === clase);
              const listo = subidos || (clase === 'indicaciones' && Boolean(activa.indicaciones));
              return (
                <li key={clase} className={listo ? 'listo' : 'falta'}>
                  <span className="aus-doc-marca" aria-hidden="true">{listo ? <Check size={14} /> : null}</span>
                  <div className="aus-doc-cuerpo">
                    <strong>{DOCUMENTOS_AUSENCIA[clase]}</strong>
                    {!listo && <span className="aus-falta">{clase === 'alta' ? 'Pendiente: súbelo cuando el médico dé el alta' : 'Falta'}</span>}
                    {clase === 'indicaciones' && activa.indicaciones && <p className="aus-indicaciones">{activa.indicaciones}</p>}
                    <LinksDocumentos rut={rut} ausencia={activa} clase={clase} />
                  </div>
                  {botonSubir(activa, clase, subidos ? 'Otro' : 'Subir')}
                </li>
              );
            })}
          </ul>
        )}
        {activa.tipo === 'licencia' && (
          <div className="aus-docs-linea">
            <LinksDocumentos rut={rut} ausencia={activa} clase="licencia" />
            {botonSubir(activa, 'licencia', tieneDocumento(activa, 'licencia') ? 'Subir otra' : 'Subir licencia (opcional)')}
          </div>
        )}

        <div className="aus-acciones">
          {esGestion && confirmable && (
            <button type="button" className="aus-btn-confirmar" onClick={confirmarRegreso}>
              <ShieldCheck size={16} aria-hidden="true" /> {lesion ? 'Confirmar alta' : 'Confirmar apta para volver a jugar'}
            </button>
          )}
          {esGestion && lesion && !confirmable && <span className="aus-ayuda">Podrás confirmar el alta cuando esté subida.</span>}
          {!activa.tipo && activa.confirmada_vuelta && (
            <span className="aus-confirmada"><ShieldCheck size={14} aria-hidden="true" /> Confirmada apta para volver</span>
          )}
          {puedeCancelar && <button type="button" className="aus-btn-cancelar" onClick={cancelar}>Cancelar ausencia</button>}
        </div>
      </div>
    );
  };

  return (
    <div className={`card aus-card ${activa ? 'activa' : ''}`}>
      {activa ? renderActiva() : (
        <div className="aus-vacia">
          <span><CalendarOff size={16} aria-hidden="true" /> Sin ausencias vigentes</span>
          <button type="button" className="aus-btn-informar" onClick={() => setAbierto(true)}>Informar ausencia</button>
        </div>
      )}

      {anteriores.length > 0 && (
        <details className="aus-historial">
          <summary>Historial de ausencias ({anteriores.length})</summary>
          <ul>
            {anteriores.map((a) => (
              <li key={a.id}>
                <strong>{fechaCorta(a.fecha_inicio)} al {fechaCorta(a.fecha_fin)}</strong> · {a.motivo}
                {a.tipo === 'lesion' && a.confirmada_vuelta && ` · alta confirmada por ${a.confirmada_por_nombre || 'el staff'}`}
                {(a.documentos || []).length > 0 && <span className="aus-docs-linea"><LinksDocumentos rut={rut} ausencia={a} /></span>}
              </li>
            ))}
          </ul>
        </details>
      )}

      {abierto && createPortal(
        <div className="aus-modal-fondo modal-animado-fondo" onClick={(e) => { if (e.target === e.currentTarget) cerrar(); }}>
          <form className="aus-modal modal-animado" role="dialog" aria-modal="true" aria-labelledby="aus-modal-titulo" onSubmit={informar}>
            <div className="aus-modal-cabecera">
              <h3 id="aus-modal-titulo">Informar ausencia</h3>
              <button type="button" className="aus-quitar" onClick={cerrar} aria-label="Cerrar"><X size={22} aria-hidden="true" /></button>
            </div>
            <p className="aus-nota">De {nombre}. Le llega un aviso al staff de su categoría.</p>

            <div className="aus-tipos" role="radiogroup" aria-label="Tipo de ausencia">
              {Object.entries(TIPOS_AUSENCIA).map(([id, etiqueta]) => {
                const Icono = ICONOS[id];
                return (
                  <button key={id} type="button" role="radio" aria-checked={form.tipo === id}
                    className={`aus-tipo ${form.tipo === id ? 'activo' : ''}`}
                    onClick={() => setForm((prev) => ({ ...prev, tipo: id }))}>
                    <Icono size={18} aria-hidden="true" /> {etiqueta}
                  </button>
                );
              })}
            </div>

            {form.tipo && (
              <>
                {form.tipo === 'licencia' && (
                  <label className="aus-campo">Tipo de licencia
                    <select className="form-input" value={form.tipo_licencia} onChange={campo('tipo_licencia')}>
                      <option value="">Elige el tipo…</option>
                      {TIPOS_LICENCIA.map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </label>
                )}
                <div className="aus-fechas">
                  <label className="aus-campo">{form.tipo === 'lesion' ? 'Fecha de la lesión' : 'Desde'}
                    <input type="date" className="form-input" value={form.fecha_inicio} onChange={campo('fecha_inicio')} />
                  </label>
                  <label className="aus-campo">{form.tipo === 'lesion' ? 'Reposo hasta' : 'Hasta'}
                    <input type="date" className="form-input" value={form.fecha_fin} min={form.fecha_inicio || undefined} onChange={campo('fecha_fin')} />
                  </label>
                </div>

                {form.tipo === 'lesion' && (
                  <>
                    <ElegirArchivo etiqueta="Certificado de reposo (foto o PDF)" archivo={archivos.certificado} onCambio={archivo('certificado')} />
                    <label className="aus-campo">Indicaciones deportivas y de recuperación
                      <textarea className="form-input" rows={3} value={form.indicaciones} onChange={campo('indicaciones')}
                        placeholder="Ej: sin saltos por 3 semanas, kinesiología 2 veces por semana" />
                    </label>
                    <ElegirArchivo etiqueta="Indicaciones en foto o PDF (opcional)" archivo={archivos.indicaciones} onCambio={archivo('indicaciones')} />
                    <p className="aus-nota">¿Aún no tienes el certificado o las indicaciones? Infórmala igual y súbelos después desde su ficha.</p>
                  </>
                )}
                {form.tipo === 'licencia' && (
                  <ElegirArchivo etiqueta="Licencia en foto o PDF (opcional)" archivo={archivos.licencia} onCambio={archivo('licencia')} />
                )}

                <label className="aus-campo">Comentario (opcional)
                  <input type="text" className="form-input" maxLength={500} value={form.comentario} onChange={campo('comentario')}
                    placeholder={form.tipo === 'lesion' ? 'Ej: esguince de tobillo derecho' : form.tipo === 'vacaciones' ? 'Ej: viaje familiar' : 'Ej: reposo en casa'} />
                </label>
                <p className="aus-vuelta">{VUELTA[form.tipo]}</p>
              </>
            )}

            <div className="aus-modal-botones">
              <button type="button" className="btn-secondary" onClick={cerrar} disabled={guardando}>Cancelar</button>
              <button type="submit" className="btn-electric" disabled={guardando}>
                {guardando && <Loader2 size={14} className="spin" aria-hidden="true" />} {guardando ? 'Enviando…' : 'Informar ausencia'}
              </button>
            </div>
          </form>
        </div>,
        document.body,
      )}
    </div>
  );
}
