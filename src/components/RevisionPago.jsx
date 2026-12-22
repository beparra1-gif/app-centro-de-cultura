import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { Building2, Camera, FileText, Image as ImageIcon, Loader2, Plus, X } from 'lucide-react';
import useModalAccesible from '../utils/useModalAccesible';
import { showToast } from '../utils/toast';
import CuentaTransferencia from './CuentaTransferencia';

const TIPOS_COMPROBANTE = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'application/pdf'];
const MAX_BYTES = 5 * 1024 * 1024; // mismo límite que POST /api/logo-assets
// 1 principal + 5 adicionales (backend/lib/comprobantes.js).
export const MAX_COMPROBANTES_POR_CUENTA = 6;
const pesos = (n) => `$${Math.round(Number(n) || 0).toLocaleString('es-CL')}`;

// Hoja para revisar el pago antes de enviarlo. Un bloque por cuenta bancaria
// (mensualidad y cuota de socio se transfieren a cuentas distintas), con lo
// que paga, el monto y uno o más comprobantes de esa transferencia. Nada se
// registra hasta "Enviar a Tesorería".
export default function RevisionPago({ bloques, comprobantes, cuentasSinComprobante, error, enviando, onAgregar, onQuitarComprobante, onEnviar, onCerrar }) {
  useModalAccesible(true, () => { if (!enviando) onCerrar(); });
  // Meses de calendario (oct y nov en dos cuentas son 2 meses, no 4); el detalle por cuenta va en cada bloque.
  const totalMeses = new Set(bloques.flatMap((b) => b.lineas.flatMap((l) => (l.meses || []).map((m) => m.etiqueta ?? m)))).size;
  const totalComprobantes = bloques.reduce((s, b) => s + (comprobantes[b.id] || []).length, 0);

  const agregar = (bloque, lista) => {
    const actuales = (comprobantes[bloque.id] || []).length;
    const validos = lista.filter((f) => TIPOS_COMPROBANTE.includes(f.type) && f.size <= MAX_BYTES);
    if (validos.length < lista.length) showToast({ message: 'Solo fotos (JPG, PNG, WEBP) o PDF de hasta 5 MB.', type: 'error' });
    const caben = validos.slice(0, MAX_COMPROBANTES_POR_CUENTA - actuales);
    if (caben.length < validos.length) showToast({ message: `Hasta ${MAX_COMPROBANTES_POR_CUENTA} comprobantes por cuenta.`, type: 'error' });
    if (caben.length) onAgregar(bloque.id, caben);
  };

  const hojaRef = useRef(null);
  // El aviso de la cuenta sin comprobante puede quedar arriba, fuera de la vista: se lleva hasta él.
  const enviar = () => {
    const falta = bloques.find((b) => !(comprobantes[b.id] || []).length);
    if (falta) hojaRef.current?.querySelector(`[data-cuenta="${falta.id}"]`)?.scrollIntoView({ block: 'nearest' });
    onEnviar();
  };

  return createPortal(
    <div className="rev-fondo" onClick={(e) => { if (e.target === e.currentTarget && !enviando) onCerrar(); }}>
      <div ref={hojaRef} className="rev-hoja" role="dialog" aria-modal="true" aria-labelledby="rev-titulo">
        <div className="rev-cabecera">
          <h3 id="rev-titulo">Revisa y envía tu pago</h3>
          <button type="button" className="rev-cerrar" onClick={onCerrar} disabled={enviando} aria-label="Cerrar"><X size={20} /></button>
        </div>
        <p className="rev-ayuda">Revisa que estos sean los meses que pagaste: toca un mes para quitarlo, o «Quitar del pago» para dejar a esa persona para otra vez. Adjunta un comprobante por cada transferencia.</p>

        {bloques.map((b) => {
          const archivos = comprobantes[b.id] || [];
          const falta = cuentasSinComprobante.includes(b.id) && archivos.length === 0;
          return (
            <section key={b.id} data-cuenta={b.id} className={`rev-bloque ${falta ? 'falta' : ''}`} aria-label={`Cuenta ${b.nombre}`}>
              <header className="rev-bloque-cabecera">
                <span><Building2 size={16} aria-hidden="true" /> Cuenta {b.nombre}</span>
                <strong>{pesos(b.monto)}</strong>
              </header>
              {b.lineas.map((l) => (
                <div key={l.clave} className="rev-linea">
                  <div className="rev-linea-titulo">
                    <span>{l.titulo}{l.detalle ? <small> · {l.detalle}</small> : null}</span>
                    <span>{pesos(l.monto)}</span>
                  </div>
                  {l.meses?.length > 0 && (
                    <ul className="rev-meses" aria-label={`Meses de ${l.titulo}${l.detalle ? ` (${l.detalle})` : ''}`}>
                      {l.meses.map((m) => (
                        <li key={m.clave}>
                          <button type="button" className="rev-mes" onClick={m.onQuitar} disabled={enviando} aria-label={`Quitar ${m.etiqueta} de ${l.titulo}${l.detalle ? ` (${l.detalle})` : ''}`}>
                            {m.etiqueta} <X size={12} aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {l.onQuitar && (
                    <button type="button" className="rev-quitar-linea" onClick={l.onQuitar} disabled={enviando} aria-label={`Quitar del pago: ${l.titulo}${l.detalle ? ` · ${l.detalle}` : ''}`}>Quitar del pago</button>
                  )}
                </div>
              ))}
              <details className="rev-datos">
                <summary>Ver datos de la cuenta</summary>
                <CuentaTransferencia cuenta={b.cuenta} monto={b.monto} />
              </details>
              {archivos.length > 0 && (
                <ul className="rev-archivos" aria-label={`Comprobantes de la cuenta ${b.nombre}`}>
                  {archivos.map((f, i) => (
                    <li key={`${f.name}-${f.size}-${i}`}>
                      {f.type === 'application/pdf' ? <FileText size={18} aria-hidden="true" /> : <ImageIcon size={18} aria-hidden="true" />}
                      <span>{f.name}</span>
                      <button type="button" onClick={() => onQuitarComprobante(b.id, i)} disabled={enviando} aria-label={`Quitar ${f.name}`}>Quitar</button>
                    </li>
                  ))}
                </ul>
              )}
              {archivos.length < MAX_COMPROBANTES_POR_CUENTA && (
                <label className={`rev-adjuntar ${archivos.length ? 'otro' : ''} ${falta ? 'falta' : ''}`}>
                  <input
                    type="file"
                    multiple
                    accept={TIPOS_COMPROBANTE.join(',')}
                    className="rev-input-archivo"
                    disabled={enviando}
                    onChange={(e) => { agregar(b, Array.from(e.target.files || [])); e.target.value = ''; }}
                  />
                  {archivos.length
                    ? <><Plus size={16} aria-hidden="true" /> Agregar otro comprobante</>
                    : <><Camera size={18} aria-hidden="true" /> Adjuntar comprobante</>}
                </label>
              )}
              {falta && <p className="rev-falta" role="alert">Falta el comprobante de la transferencia a la cuenta de {b.nombre}.</p>}
            </section>
          );
        })}

        <div className="rev-total">
          <span>Total · {totalMeses > 0 ? `${totalMeses} ${totalMeses === 1 ? 'mes' : 'meses'} · ` : ''}{totalComprobantes} {totalComprobantes === 1 ? 'comprobante' : 'comprobantes'}</span>
          <strong>{pesos(bloques.reduce((s, b) => s + b.monto, 0))}</strong>
        </div>
        {error && <p className="rev-error" role="alert">{error}</p>}
        <div className="rev-botones">
          <button type="button" className="btn-secondary" onClick={onCerrar} disabled={enviando}>Corregir meses</button>
          <button type="button" className="btn-electric" onClick={enviar} disabled={enviando}>
            {enviando ? <><Loader2 size={16} className="spin" aria-hidden="true" /> Enviando…</> : 'Enviar a Tesorería'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
