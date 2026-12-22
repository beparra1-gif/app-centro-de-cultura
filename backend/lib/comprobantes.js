// Comprobantes de un pago: el principal va en comprobante_url y, si la
// transferencia se hizo en varias partes, el resto en comprobantes_adicionales.
// Lo que manda una familia solo puede ser un archivo subido a la propia app
// (POST /api/logo-assets con tipo 'comprobante'), nunca un enlace externo.
const PATRON_COMPROBANTE_PROPIO = /^\/api\/logo-assets\/file\/comprobante-[A-Za-z0-9._%-]+$/;
const MAX_COMPROBANTES_ADICIONALES = 5;
const LARGO_MAXIMO_URL = 255;

const esComprobantePropio = (url) => typeof url === 'string'
  && url.length <= LARGO_MAXIMO_URL
  && PATRON_COMPROBANTE_PROPIO.test(url);

// exigirPropio: la familia (no Tesorería, que puede registrar pagos con un
// enlace de la planilla) solo puede adjuntar archivos subidos a la app.
const prepararComprobantes = ({ principal, adicionales, exigirPropio }) => {
  if (exigirPropio && principal && !esComprobantePropio(principal)) {
    return { error: 'El comprobante debe subirse desde la app.' };
  }
  if (adicionales === undefined || adicionales === null) return { adicionales: [] };
  if (!Array.isArray(adicionales)) return { error: 'Los comprobantes adicionales deben ir en una lista.' };
  if (adicionales.length > MAX_COMPROBANTES_ADICIONALES) {
    return { error: `Puedes adjuntar hasta ${MAX_COMPROBANTES_ADICIONALES + 1} comprobantes por cuenta.` };
  }
  if (adicionales.length > 0 && !principal) return { error: 'Falta el comprobante principal.' };
  if (!adicionales.every(esComprobantePropio)) return { error: 'Cada comprobante debe subirse desde la app.' };
  return { adicionales };
};

const pesos = (n) => `$${Number(n || 0).toLocaleString('es-CL')}`;
const LARGO_MAXIMO_AVISO = 500;

// Un solo aviso para todos los pagos que Tesorería valida juntos (antes uno por mes).
const avisoValidacion = (pagos, estado) => {
  const aprobado = estado === 'aprobado';
  const total = pagos.reduce((suma, p) => suma + Number(p.monto_total_pagado || 0), 0);
  const porConcepto = new Map();
  for (const p of pagos) {
    // 'Mensualidad Socio' es el nombre interno; la familia lo ve como en la app.
    const concepto = p.concepto_pago === 'Mensualidad Socio' ? 'Cuota de socio' : (p.concepto_pago || 'Pago');
    if (!porConcepto.has(concepto)) porConcepto.set(concepto, new Set());
    if (p.meses_correspondientes) porConcepto.get(concepto).add(p.meses_correspondientes);
  }
  const resumen = [...porConcepto].map(([concepto, meses]) => (meses.size ? `${concepto}: ${[...meses].join(', ')}` : concepto)).join(' · ');
  const uno = pagos.length === 1;
  const cuerpo = aprobado
    // Sin "N pagos": socio + hijo en oct y nov son 4 registros, pero la familia pagó 2 meses.
    ? (uno ? `Se registró y aprobó tu pago: ${resumen} · ${pesos(total)}.` : `Se aprobaron tus pagos por ${pesos(total)}: ${resumen}.`)
    : `${uno ? 'Tu pago fue rechazado' : `Se rechazaron tus pagos por ${pesos(total)}`}: ${resumen}${uno ? ` · ${pesos(total)}` : ''}. Revisa el comprobante o contacta a tesorería.`;
  return {
    titulo: `${uno ? 'Pago' : 'Pagos'} ${aprobado ? (uno ? 'aprobado' : 'aprobados') : (uno ? 'rechazado' : 'rechazados')}`,
    cuerpo: cuerpo.length > LARGO_MAXIMO_AVISO ? `${cuerpo.slice(0, LARGO_MAXIMO_AVISO - 1)}…` : cuerpo,
  };
};

// Registros antiguos de la hoja de migración (misma marca que usa la bandeja):
// se validan sin avisar a la familia.
const esPagoMigrado = (pago) => /Migrado desde|Legacy ID:/.test(String(pago?.notas_tesoreria || ''));

// Al editar un pago migrado, si la nota nueva perdió la marca se le vuelve a
// poner adelante (como la dejó la migración): sin ella el pago saldría de
// "Pagos migrados" y validarlo avisaría a la familia por un registro antiguo.
const conservarMarcaMigrado = (notaAnterior, notaNueva) => {
  if (!esPagoMigrado({ notas_tesoreria: notaAnterior }) || esPagoMigrado({ notas_tesoreria: notaNueva })) return notaNueva;
  const marca = String(notaAnterior).match(/Migrado desde\s*[^\s|]*|Legacy ID:\s*[^\s|]*/g).join(' | ');
  return [marca, String(notaNueva || '').trim()].filter(Boolean).join(' | ');
};

module.exports = { prepararComprobantes, esComprobantePropio, avisoValidacion, esPagoMigrado, conservarMarcaMigrado, MAX_COMPROBANTES_ADICIONALES };
