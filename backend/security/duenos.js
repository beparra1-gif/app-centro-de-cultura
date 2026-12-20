// Cuentas dueñas del sistema: las ÚNICAS que cambian tipos de cuenta (rol /
// perfil), permisos individuales, y administran cuentas admin/super admin.
// Un super admin designado o un admin no pueden hacerlo (antes cualquier
// cuenta con el Panel podía hacerse super admin a sí misma o cambiarle la
// clave a un super admin).
const { normalizarRol } = require('./accessControl');

const normRut = (rut = '') => String(rut || '').replace(/\./g, '').replace(/-/g, '').trim().toUpperCase();
const RUTS_DUENOS = new Set(['111111111', '173403097']);
// Solo fuera de producción: el super admin de las pruebas E2E actúa como dueño (ver .claude/launch.json).
if (process.env.NODE_ENV !== 'production') {
  String(process.env.RUTS_DUENOS_PRUEBA || '').split(',').map(normRut).filter(Boolean).forEach((r) => RUTS_DUENOS.add(r));
}

const esDuenoSistema = (actorOrRut) => RUTS_DUENOS.has(normRut(typeof actorOrRut === 'string' ? actorOrRut : actorOrRut?.rut));
const esRolPrivilegiado = (rol) => ['admin', 'super_admin', 'superadmin'].includes(normalizarRol(rol));

const ordenarJson = (valor) => {
  let v = valor;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return v; } }
  if (Array.isArray(v)) return v.map(ordenarJson);
  if (v && typeof v === 'object') return Object.keys(v).sort().reduce((a, k) => { a[k] = ordenarJson(v[k]); return a; }, {});
  return v ?? {};
};
const mismoOverride = (a, b) => JSON.stringify(ordenarJson(a)) === JSON.stringify(ordenarJson(b));

// Campos de identidad/acceso que nadie salvo un dueño (o la misma persona,
// por sus flujos propios) toca en una cuenta admin/super admin ajena.
const CAMPOS_ACCESO = ['password', 'forzar_clave', 'estado', 'rut', 'correo'];

// Revisa el body de PUT /api/cuentas/:id para un actor que NO es dueño.
// Devuelve { error } si intenta un cambio prohibido; si solo reenvía los
// mismos valores (el formulario siempre manda rol/perfil), los quita del body.
const revisarEdicionCuenta = ({ actor, objetivo, body }) => {
  if (esDuenoSistema(actor) || !objetivo || !body || typeof body !== 'object') return {};
  const mismo = (campo) => normalizarRol(body[campo]) === normalizarRol(objetivo[campo]);
  for (const campo of ['rol', 'perfil_principal']) {
    if (body[campo] === undefined || body[campo] === null || body[campo] === '') { delete body[campo]; continue; }
    if (!mismo(campo)) return { error: 'Solo las cuentas dueñas del sistema pueden cambiar el tipo de cuenta.' };
    delete body[campo];
  }
  if (body.permisos_override !== undefined) {
    // "Autogestionable" de un deportista (override perfil) es parte de su ficha, no un permiso administrativo.
    const sinPerfil = (o) => { const x = { ...ordenarJson(o) }; if (normalizarRol(objetivo.rol || 'jugador') === 'jugador') delete x.perfil; return x; };
    if (!mismoOverride(sinPerfil(body.permisos_override), sinPerfil(objetivo.permisos_override))) {
      return { error: 'Solo las cuentas dueñas del sistema pueden cambiar permisos.' };
    }
    // Si solo cambió "autogestionable" se deja pasar para que se guarde; si no cambió nada, fuera.
    if (mismoOverride(body.permisos_override, objetivo.permisos_override)) delete body.permisos_override;
  }
  const esPropia = String(actor?.id) === String(objetivo.id);
  if (!esPropia && esRolPrivilegiado(objetivo.rol) && CAMPOS_ACCESO.some((c) => body[c] !== undefined && body[c] !== null && body[c] !== '')) {
    return { error: 'Solo las cuentas dueñas del sistema pueden cambiar clave, estado, RUT o correo de un administrador.' };
  }
  return {};
};

// POST /api/cuentas: quien no es dueño solo crea cuentas no administrativas y sin permisos individuales.
const revisarCreacionCuenta = ({ actor, body }) => {
  if (esDuenoSistema(actor)) return {};
  if (esRolPrivilegiado(body?.rol) || esRolPrivilegiado(body?.perfil_principal)) {
    return { error: 'Solo las cuentas dueñas del sistema pueden crear administradores.' };
  }
  if (body?.permisos_override && Object.keys(ordenarJson(body.permisos_override)).length) {
    return { error: 'Solo las cuentas dueñas del sistema pueden asignar permisos.' };
  }
  return {};
};

module.exports = { esDuenoSistema, esRolPrivilegiado, revisarEdicionCuenta, revisarCreacionCuenta, RUTS_DUENOS };
