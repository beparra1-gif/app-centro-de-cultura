// Ausencias de un deportista por tipo. Vacaciones y licencia médica vuelven
// solas al terminar el período; la lesión deportiva sigue bloqueando
// citaciones y Pasar Lista hasta que el staff confirma el alta deportiva.
// Misma lista en src/utils/ausencias.js.

const TIPOS_AUSENCIA = { vacaciones: 'Vacaciones', lesion: 'Lesión deportiva', licencia: 'Licencia médica' };
const TIPOS_LICENCIA = ['Enfermedad común', 'Accidente no deportivo', 'Cirugía o procedimiento', 'Embarazo o maternal', 'Otra'];
const DOCUMENTOS_AUSENCIA = {
  certificado: 'Certificado de reposo',
  indicaciones: 'Indicaciones deportivas',
  alta: 'Alta deportiva',
  licencia: 'Licencia médica',
};
// Qué documentos se pueden adjuntar según el tipo (vacaciones no lleva).
const DOCUMENTOS_POR_TIPO = { lesion: ['certificado', 'indicaciones', 'alta'], licencia: ['licencia'], vacaciones: [] };

const texto = (v, max) => String(v ?? '').trim().slice(0, max);
const esFecha = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

// Valida lo que llega del formulario. Devuelve { error } o { datos } listos
// para guardar; motivo queda legible ("Licencia médica (Otra): …") porque
// Pasar Lista, Citaciones y el historial lo muestran tal cual.
const prepararAusencia = (body = {}) => {
  const tipo = texto(body.tipo, 20).toLowerCase();
  if (!TIPOS_AUSENCIA[tipo]) {
    return { error: 'Elige el tipo de ausencia: vacaciones, lesión o licencia médica. Si no ves esa opción, actualiza la app.' };
  }
  const fechaInicio = texto(body.fecha_inicio, 10);
  const fechaFin = texto(body.fecha_fin, 10);
  if (!esFecha(fechaInicio) || !esFecha(fechaFin)) {
    return { error: tipo === 'lesion' ? 'Indica la fecha de la lesión y hasta cuándo es el reposo.' : 'Indica el período: desde y hasta.' };
  }
  if (fechaFin < fechaInicio) return { error: 'La fecha de término no puede ser anterior a la de inicio.' };

  const tipoLicencia = tipo === 'licencia' ? texto(body.tipo_licencia, 60) : '';
  if (tipo === 'licencia' && !TIPOS_LICENCIA.includes(tipoLicencia)) return { error: 'Elige el tipo de licencia.' };

  const comentario = texto(body.comentario, 500);
  const etiqueta = tipo === 'licencia' ? `${TIPOS_AUSENCIA.licencia} (${tipoLicencia})` : TIPOS_AUSENCIA[tipo];
  return {
    datos: {
      tipo,
      fecha_inicio: fechaInicio,
      fecha_fin: fechaFin,
      tipo_licencia: tipoLicencia || null,
      indicaciones: tipo === 'lesion' ? (texto(body.indicaciones, 2000) || null) : null,
      motivo: comentario ? `${etiqueta}: ${comentario}` : etiqueta,
    },
  };
};

const documentosPermitidos = (tipo) => DOCUMENTOS_POR_TIPO[tipo] || [];

module.exports = { TIPOS_AUSENCIA, TIPOS_LICENCIA, DOCUMENTOS_AUSENCIA, prepararAusencia, documentosPermitidos };
