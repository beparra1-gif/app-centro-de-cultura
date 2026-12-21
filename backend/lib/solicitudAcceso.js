// Solicitud de acceso desde la portada (sin sesión): apoderados, deportistas
// mayores de edad y socios dejan sus datos y el club la aprueba en Usuarios y
// Cuentas. Aquí solo se valida y normaliza (sin BD) para poder probarlo.
const { rutValido, normalizarRut, dividirNombre } = require('./importarPagosPlanilla');
const { normalizarTelefonoChile } = require('./telefonoChile');

const TIPOS_SOLICITUD_ACCESO = ['apoderado', 'jugador', 'socio'];
const MAX_DEPORTISTAS = 6;

const formatearRut = (rut = '') => { const l = normalizarRut(rut); return l ? `${l.slice(0, -1)}-${l.slice(-1)}` : ''; };
const texto = (valor, max) => String(valor ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// Devuelve { error } o { datos } listos para guardar.
const prepararSolicitudAcceso = (body = {}) => {
  const tipo = TIPOS_SOLICITUD_ACCESO.includes(body.tipo) ? body.tipo : null;
  if (!tipo) return { error: 'Elige si eres apoderado, deportista o socio.' };
  if (!rutValido(body.rut)) return { error: 'Revisa tu RUT: el dígito verificador no coincide.' };
  const nombre = texto(body.nombre, 120).toUpperCase();
  if (nombre.split(' ').length < 2) return { error: 'Escribe tu nombre y al menos un apellido.' };
  const telefono = normalizarTelefonoChile(texto(body.telefono, 30));
  if (!/^9\d{8}$/.test(telefono || '')) return { error: 'Escribe tu celular de 9 dígitos (9 1234 5678).' };
  const correo = texto(body.correo, 120).toLowerCase();
  if (correo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) return { error: 'El correo no es válido.' };
  if (body.acepta_aviso !== true) return { error: 'Debes aceptar el aviso de privacidad.' };

  const rut = formatearRut(body.rut);
  const deportistas = [];
  if (tipo === 'apoderado') {
    const vistos = new Set();
    for (const d of (Array.isArray(body.deportistas) ? body.deportistas : []).slice(0, MAX_DEPORTISTAS)) {
      const nombreDep = texto(d?.nombre, 120).toUpperCase();
      if (!texto(d?.rut, 20) && !nombreDep) continue; // fila vacía del formulario
      if (!rutValido(d?.rut)) return { error: `Revisa el RUT del deportista${nombreDep ? ` ${nombreDep}` : ''}.` };
      const rutDep = formatearRut(d.rut);
      if (rutDep === rut) return { error: 'El RUT del deportista no puede ser el tuyo.' };
      if (vistos.has(rutDep)) continue;
      vistos.add(rutDep);
      deportistas.push({ rut: rutDep, nombre: nombreDep });
    }
    if (!deportistas.length) return { error: 'Agrega al menos un deportista con su RUT.' };
  }
  return {
    datos: {
      tipo, rut, nombre, ...dividirNombre(nombre), telefono, correo: correo || null, deportistas,
      aviso_version: texto(body.aviso_version, 30) || null,
    },
  };
};

module.exports = { TIPOS_SOLICITUD_ACCESO, prepararSolicitudAcceso, formatearRut };
