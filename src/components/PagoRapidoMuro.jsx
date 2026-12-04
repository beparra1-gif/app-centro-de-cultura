import { AlertCircle, ChevronRight } from 'lucide-react';

// Muro: solo un aviso pequeño si hay meses pendientes (el detalle de lo
// adeudado vive en Mi Cuenta). Al tocarlo deja marcados los meses adeudados
// en Mi Cuenta, así solo falta adjuntar el comprobante.
// El resumen de deuda se arma en utils/deudaFamilia.js.
export default function PagoRapidoMuro({ resumen, onPagar }) {
  if (!(resumen.total > 0)) return null;
  return (
    <button type="button" className="prm-aviso" onClick={() => onPagar(resumen.lineas)}>
      <AlertCircle size={18} aria-hidden="true" />
      <span>Tienes meses pendientes de registro y pago</span>
      <ChevronRight size={18} aria-hidden="true" />
    </button>
  );
}
