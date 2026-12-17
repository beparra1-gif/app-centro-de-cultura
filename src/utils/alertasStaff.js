// Alertas del listado del entrenador: faltas seguidas, ficha incompleta y cumpleaños próximos.

const SIN_ALERGIA = /^(no|ninguna?|sin alergias?|n\/a|-)?\.?$/i;
export const tieneAlergias = (texto) => !SIN_ALERGIA.test(String(texto || '').trim());

export const FALTAS_PARA_ALERTA = 3;

// Días hasta el próximo cumpleaños (0 = hoy). fechaNac 'AAAA-MM-DD'; hoy Date local.
export const diasParaCumple = (fechaNac, hoy = new Date()) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(fechaNac || ''));
  if (!m) return null;
  const base = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  let cumple = new Date(base.getFullYear(), Number(m[2]) - 1, Number(m[3]));
  if (cumple < base) cumple = new Date(base.getFullYear() + 1, Number(m[2]) - 1, Number(m[3]));
  return Math.round((cumple - base) / 86400000);
};

// jugador = fila de jugadores; faltasSeguidas = número desde /api/staff/seguimiento.
export const alertasDeportista = (jugador, faltasSeguidas = 0, hoy = new Date()) => {
  const alertas = [];
  if (faltasSeguidas >= FALTAS_PARA_ALERTA) alertas.push({ tipo: 'faltas', texto: `${faltasSeguidas} faltas seguidas` });
  const faltan = [
    !String(jugador?.rut_apoderado || '').trim() && 'apoderado',
    !String(jugador?.num_emergencia || '').trim() && 'contacto de emergencia',
    !jugador?.fecha_nacimiento && 'fecha de nacimiento',
  ].filter(Boolean);
  if (faltan.length) alertas.push({ tipo: 'ficha', texto: `Falta ${faltan.join(', ')}` });
  const dias = diasParaCumple(jugador?.fecha_nacimiento, hoy);
  if (dias !== null && dias <= 7) alertas.push({ tipo: 'cumple', texto: dias === 0 ? 'Cumple hoy' : `Cumple en ${dias} día${dias === 1 ? '' : 's'}` });
  return alertas;
};
