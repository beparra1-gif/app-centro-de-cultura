// Ausencias de un deportista por tipo (misma lista en backend/lib/ausencias.js).
// Vacaciones y licencia vuelven solas al terminar el período; la lesión
// deportiva sigue bloqueando hasta que el staff confirma el alta.

export const TIPOS_AUSENCIA = { vacaciones: 'Vacaciones', lesion: 'Lesión deportiva', licencia: 'Licencia médica' };
export const TIPOS_LICENCIA = ['Enfermedad común', 'Accidente no deportivo', 'Cirugía o procedimiento', 'Embarazo o maternal', 'Otra'];
export const DOCUMENTOS_AUSENCIA = {
  certificado: 'Certificado de reposo',
  indicaciones: 'Indicaciones deportivas',
  alta: 'Alta deportiva',
  licencia: 'Licencia médica',
};

const dia = (v) => String(v || '').slice(0, 10);
export const fechaCorta = (v) => dia(v).split('-').reverse().join('-');
export const tieneDocumento = (a, clase) => (a?.documentos || []).some((d) => d.clase === clase);

// Vigente hoy (fecha 'AAAA-MM-DD' local) = bloquea citaciones y Pasar Lista.
export const ausenciaVigente = (a, hoy) => {
  const inicio = dia(a?.fecha_inicio);
  if (!inicio || hoy < inicio) return false;
  return a.tipo === 'lesion' ? !a.confirmada_vuelta : hoy <= dia(a.fecha_fin);
};

export const progresoAusencia = (a, hoy) => {
  const inicio = dia(a?.fecha_inicio);
  const fin = dia(a?.fecha_fin);
  if (!inicio || !fin) return null;
  const total = Math.round((Date.parse(fin) - Date.parse(inicio)) / 86400000) + 1;
  const transcurridos = Math.min(total, Math.round((Date.parse(hoy) - Date.parse(inicio)) / 86400000) + 1);
  return { total, transcurridos };
};

// Lo que falta en una lesión, en el orden en que se pide.
export const pendientesLesion = (a) => (a?.tipo !== 'lesion' ? [] : [
  !tieneDocumento(a, 'certificado') && 'certificado',
  !(a.indicaciones || tieneDocumento(a, 'indicaciones')) && 'indicaciones',
  !tieneDocumento(a, 'alta') && 'alta',
].filter(Boolean));

// Estado corto para listas (staff y Pasar Lista).
export const estadoAusencia = (a, hoy) => {
  if (a?.tipo === 'lesion') {
    if (tieneDocumento(a, 'alta')) return 'alta subida, falta confirmarla';
    if (hoy > dia(a.fecha_fin)) return 'esperando el alta';
    if (!tieneDocumento(a, 'certificado')) return 'falta el certificado';
  }
  const p = progresoAusencia(a, hoy);
  return p ? `día ${p.transcurridos} de ${p.total}` : '';
};
