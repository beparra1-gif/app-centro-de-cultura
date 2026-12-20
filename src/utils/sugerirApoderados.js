// ¿El deportista ya tiene cuenta de apoderado vinculada (por RUT o correo)?
// Lo usan Vincular apoderados y Agrupar hermanos. (Las sugerencias automáticas
// de familiares que vivían aquí se quitaron a pedido: eran confusas.)

const sinTildes = (t = '') => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
const norm = (rut = '') => String(rut || '').replace(/[.\s-]/g, '').trim().toUpperCase();

export const estaVinculado = (jugador = {}, cuentas = []) => {
  const rut = norm(jugador.rut_apoderado);
  const correo = sinTildes(jugador.correo_apoderado);
  return cuentas.some((c) => (rut && norm(c.rut) === rut) || (correo.includes('@') && sinTildes(c.correo) === correo));
};
