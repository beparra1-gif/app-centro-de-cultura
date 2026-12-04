// Año de cobro y matrícula. La app empezó a cobrar en 2026; desde 2027 cada
// año parte con la MATRÍCULA en enero y la mensualidad se cobra de febrero a
// diciembre. Lo adeudado de años anteriores sigue pendiente (y se paga
// primero) hasta quedar en cero.
import { esPagoMatricula, resumirAbonosMes } from './abonosMes';

export const ANIO_INICIO_COBRO = 2026;
export const ANIO_MATRICULA_DESDE = 2027;

export const anioCobroActual = (hoy = new Date()) => Math.max(ANIO_INICIO_COBRO, hoy.getFullYear());
// Se fija al cargar la app (al pasar de año, la próxima apertura toma el nuevo).
export const ANIO_COBRO = anioCobroActual();

// [2026, …, año actual]
export const aniosConCobro = (hoy = new Date()) => (
  Array.from({ length: anioCobroActual(hoy) - ANIO_INICIO_COBRO + 1 }, (_, i) => ANIO_INICIO_COBRO + i)
);

// Último mes vencido de ese año (el mes en curso aún no vence): 12 para años pasados.
export const limiteMesDeudaDe = (anio, hoy = new Date()) => {
  if (anio < hoy.getFullYear()) return 12;
  if (anio > hoy.getFullYear()) return 0;
  return hoy.getMonth();
};

// Enero es solo matrícula desde 2027.
export const primerMesMensualidad = (anio) => (anio >= ANIO_MATRICULA_DESDE ? 2 : 1);

// Clave "AAAA-MM" para tarifas y cuotas personalizadas de un mes de un año.
export const claveMesAnio = (anio, mes) => `${anio}-${String(mes).padStart(2, '0')}`;

// Valor de la matrícula por año (Tesorería → Tarifas). Sin valor = no se cobra.
let valoresMatricula = {};
export const setValoresMatricula = (valores) => {
  valoresMatricula = valores && typeof valores === 'object' ? valores : {};
};
export const valorMatricula = (anio) => Math.max(0, Math.round(Number(valoresMatricula?.[anio]) || 0));

const normalizarRut = (rut = '') => String(rut || '').replace(/[.\s-]/g, '').trim().toUpperCase();
const anioDePago = (pago = {}) => Number((String(pago.meses_correspondientes || '').match(/(20\d{2})/) || [])[1])
  || Number(String(pago.fecha_pago || pago.created_at || '').slice(0, 4)) || null;

// Matrícula de un deportista en un año: { cuota, abonado, faltante, completo, hayRevision, vencida }
// o null si ese año no se cobra (sin valor, antes de 2027, o ingresó después).
export const resumenMatricula = ({ pagos = [], rutJugador, anio, anioIngreso = ANIO_INICIO_COBRO, hoy = new Date() }) => {
  const cuota = valorMatricula(anio);
  if (anio < ANIO_MATRICULA_DESDE || cuota <= 0 || anioIngreso > anio) return null;
  const rut = normalizarRut(rutJugador);
  const delAnio = (pagos || [])
    .filter((p) => esPagoMatricula(p) && normalizarRut(p.rut_jugador) === rut && anioDePago(p) === anio)
    .map((p) => ({ estado: p.estado_pago, monto: p.monto_total_pagado }));
  // Vence como cualquier mes: al terminar enero.
  return { ...resumirAbonosMes(delAnio, cuota), vencida: limiteMesDeudaDe(anio, hoy) >= 1 };
};
