// Deuda de la familia para el acceso directo de pago del Muro (PagoRapidoMuro).

import { ANIO_COBRO } from './anioCobro';

const MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const norm = (rut = '') => String(rut || '').replace(/[.\s-]/g, '').trim().toUpperCase();

export const resumirDeudaFamilia = ({ pupilos = [], morosos = [], sociosMorosos = [], cuentaPropia = null } = {}) => {
  const rutsPupilos = new Set(pupilos.map((p) => norm(p.rut)));
  const lineas = morosos
    .filter((m) => rutsPupilos.has(norm(m.rut)))
    .map((m) => ({
      clave: `p-${norm(m.rut)}`,
      rut: m.rut,
      nombre: pupilos.find((p) => norm(p.rut) === norm(m.rut))?.nombre || m.nombre,
      meses: m.mesesMorosos || [],
      monto: Number(m.montoDeuda) || 0,
      tipo: 'pupilo',
    }));
  const socio = cuentaPropia ? sociosMorosos.find((s) => norm(s.rut) === norm(cuentaPropia.rut)) : null;
  if (socio) {
    lineas.unshift({ clave: 'socio', nombre: 'Cuota de socio', meses: socio.mesesMorosos || [], monto: Number(socio.montoDeuda) || 0, tipo: 'socio' });
  }
  return { lineas, total: lineas.reduce((s, l) => s + l.monto, 0) };
};

// Etiquetas de morosos: "Mar" (año en curso), "Nov 2026" (año anterior) o "Matrícula 2027".
const esMatricula = (m) => String(m).startsWith('Matrícula');
const anioDeEtiqueta = (m) => Number((String(m).match(/(20\d{2})$/) || [])[1]) || ANIO_COBRO;

// Meses (1..12) de un año: los del año en curso por defecto.
export const mesesANumeros = (meses = [], anio = ANIO_COBRO) => meses
  .filter((m) => !esMatricula(m) && anioDeEtiqueta(m) === anio)
  .map((m) => MESES.indexOf(String(m).slice(0, 3)) + 1)
  .filter((n) => n > 0);

// Año más antiguo con meses adeudados: es el que Mi Cuenta muestra para pagar.
export const anioMasAntiguo = (lineas = []) => Math.min(ANIO_COBRO, ...lineas.flatMap((l) => (l.meses || []).filter((m) => !esMatricula(m)).map(anioDeEtiqueta)));

// Ruts de los deportistas con matrícula vencida en el aviso.
export const matriculasDeLineas = (lineas = []) => lineas.filter((l) => l.tipo === 'pupilo' && (l.meses || []).some(esMatricula)).map((l) => l.rut);
