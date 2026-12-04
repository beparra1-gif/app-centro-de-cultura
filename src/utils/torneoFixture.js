import * as api from '../api/client';

// Lee la hoja "Fixture" de la planilla del torneo (mismo formato que la
// planilla de ejemplo: N°, Inicio, Categoría, Fase, Equipo A, Pts A, Pts B,
// Equipo B, con filas "DÍA n" separando los días). Columnas opcionales:
// Fecha (si no está, DÍA n = fecha de inicio + n-1), Cancha y Transmisión.
const sinTilde = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

const horaDesdeCelda = (v) => {
  const t = String(v || '').trim();
  if (/^\d{1,2}:\d{2}/.test(t)) return t.slice(0, 5).padStart(5, '0');
  const n = Number(t);
  if (!t || !Number.isFinite(n)) return '';
  const minutos = Math.round((n % 1) * 1440);
  return `${String(Math.floor(minutos / 60)).padStart(2, '0')}:${String(minutos % 60).padStart(2, '0')}`;
};

const fechaDesdeCelda = (v) => {
  const t = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  const m = t.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const n = Number(t);
  if (Number.isFinite(n) && n > 20000) {
    // Serial de Excel (días desde 1899-12-30), en UTC para no correr el día.
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000).toISOString().slice(0, 10);
  }
  return '';
};

const sumarDias = (iso, dias) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
};

export function leerFixtureDesdeFilas(filas = [], fechaInicio = '') {
  const idxEncabezado = filas.findIndex((f) => {
    const cols = f.map(sinTilde);
    return cols.includes('equipo a') && cols.includes('equipo b');
  });
  if (idxEncabezado < 0) throw new Error('No encontré las columnas "Equipo A" y "Equipo B" en la primera hoja.');
  const cols = filas[idxEncabezado].map(sinTilde);
  const col = (...nombres) => cols.findIndex((c) => nombres.includes(c));
  const c = {
    inicio: col('inicio', 'hora'),
    fecha: col('fecha', 'dia'),
    categoria: col('categoria'),
    jornada: col('fase', 'jornada'),
    local: col('equipo a'),
    ptsLocal: col('pts a'),
    ptsVisita: col('pts b'),
    visita: col('equipo b'),
    cancha: col('cancha', 'lugar'),
    link: col('transmision', 'youtube', 'link'),
  };

  let dia = 1;
  const partidos = [];
  for (const fila of filas.slice(idxEncabezado + 1)) {
    const primera = sinTilde(fila.find((v) => String(v || '').trim()) || '');
    const marcaDia = primera.match(/^dia\s*(\d+)/);
    if (marcaDia) { dia = Number(marcaDia[1]); continue; }
    const local = String(fila[c.local] || '').trim();
    const visita = String(fila[c.visita] || '').trim();
    if (!local || !visita) continue;
    const fecha = (c.fecha >= 0 && fechaDesdeCelda(fila[c.fecha])) || (fechaInicio ? sumarDias(fechaInicio, dia - 1) : '');
    const hora = c.inicio >= 0 ? horaDesdeCelda(fila[c.inicio]) : '';
    const pts = (i) => (i >= 0 && String(fila[i] ?? '').trim() !== '' ? Number(fila[i]) : null);
    partidos.push({
      dia,
      fecha,
      hora_partido: hora || null,
      fecha_hora: fecha ? `${fecha}T${hora || '00:00'}:00` : null,
      categoria: c.categoria >= 0 ? String(fila[c.categoria] || '').trim() : '',
      jornada: c.jornada >= 0 ? String(fila[c.jornada] || '').trim() : `Día ${dia}`,
      equipo_local: local,
      equipo_visitante: visita,
      pts_local: pts(c.ptsLocal),
      pts_visitante: pts(c.ptsVisita),
      cancha_sede: c.cancha >= 0 ? String(fila[c.cancha] || '').trim() || null : null,
      link_transmision_vivo: c.link >= 0 ? String(fila[c.link] || '').trim() || null : null,
    });
  }
  return partidos;
}

// Costos del torneo, igual que las hojas "Costos" y "Costos 2 - sin cultura":
// cada partido paga mesa + árbitros; la premiación se reparte entre todos;
// si los equipos del club no pagan, el total se reparte entre los que pagan.
export const COSTOS_POR_DEFECTO = {
  mesa: { cantidad: 1, valor: 15000 },
  arbitros: { cantidad: 2, valor: 25000 },
  copas: { cantidad: 3, valor: 30000 }, // por categoría
  medallas: { cantidad: 15, valor: 1200 }, // por equipo
  galvanos: { cantidad: 1, valor: 10000 }, // por categoría
  poleras: { cantidad: 5, valor: 5000 }, // por categoría
  clubNoPaga: true,
};

export function calcularCostosTorneo({ costos, equipos = [], partidos = [] }) {
  const k = { ...COSTOS_POR_DEFECTO, ...(costos || {}) };
  const v = (item) => (Number(item?.cantidad) || 0) * (Number(item?.valor) || 0);
  const categorias = new Set(equipos.map((e) => String(e.categoria || '').trim())).size || 0;
  const nPartidos = partidos.length;
  const costoPorPartido = v(k.mesa) + v(k.arbitros);
  const totalPartidos = costoPorPartido * nPartidos;
  const premiacion = categorias * (v(k.copas) + v(k.galvanos) + v(k.poleras)) + equipos.length * v(k.medallas);
  const total = totalPartidos + premiacion;
  const pagan = k.clubNoPaga ? equipos.filter((e) => !e.es_del_club).length : equipos.length;
  return {
    categorias,
    equipos: equipos.length,
    partidos: nPartidos,
    costoPorPartido,
    totalPartidos,
    premiacion,
    total,
    pagan,
    aportePorEquipo: pagan ? Math.round(total / pagan) : 0,
  };
}

// Sube una imagen del torneo (logo o foto) y devuelve su URL.
export const subirImagenTorneo = async (archivo, idTorneo) => {
  const formData = new FormData();
  formData.append('nombre', `torneo-${idTorneo || 'nuevo'}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  formData.append('tipo', 'torneo');
  formData.append('archivo', archivo);
  const resultado = await api.assetsAPI.uploadLogo(formData);
  return resultado?.url || '';
};

// Planilla de participantes (plantilla-participantes-torneo.xlsx): una hoja
// por categoría (el nombre de la hoja es la categoría) con columnas Equipo,
// Tipo (Jugador/Staff), RUT, Nombre completo, N° camiseta, Posición, Cargo.
// Una columna "Categoría" en la fila manda sobre el nombre de la hoja.
export function leerParticipantesDesdeHojas(hojas = []) {
  const filas = [];
  const errores = [];
  for (const hoja of hojas) {
    if (/instruc/i.test(hoja.nombre)) continue;
    const idx = hoja.filas.findIndex((f) => {
      const cols = f.map(sinTilde);
      return cols.includes('equipo') && cols.includes('rut');
    });
    if (idx < 0) continue;
    const cols = hoja.filas[idx].map(sinTilde);
    const col = (...prefijos) => cols.findIndex((c) => prefijos.some((p) => c.startsWith(p)));
    const c = {
      categoria: col('categoria'), equipo: col('equipo'), tipo: col('tipo'), rut: col('rut'),
      nombre: col('nombre'), numero: col('n°', 'numero', 'nro', 'camiseta', 'dorsal'), posicion: col('posicion'), cargo: col('cargo'),
    };
    hoja.filas.slice(idx + 1).forEach((f, i) => {
      const valor = (k) => (c[k] >= 0 ? String(f[c[k]] ?? '').trim() : '');
      if (!valor('rut') && !valor('nombre')) return;
      const fila = idx + i + 2;
      const rut = valor('rut');
      if (!api.validarRutChileno(rut)) {
        errores.push(`${hoja.nombre} fila ${fila}: RUT inválido "${rut || '(vacío)'}" (${valor('nombre') || 'sin nombre'}).`);
        return;
      }
      if (!valor('equipo')) {
        errores.push(`${hoja.nombre} fila ${fila}: falta el equipo.`);
        return;
      }
      filas.push({
        hoja: hoja.nombre, fila,
        categoria: valor('categoria') || hoja.nombre.trim(),
        equipo: valor('equipo'),
        tipo: /staff|entren|asist|deleg|kine|cuerpo/i.test(valor('tipo')) ? 'staff' : 'jugador',
        rut, nombre: valor('nombre'), numero: valor('numero'), posicion: valor('posicion'), cargo: valor('cargo'),
      });
    });
  }
  return { filas, errores };
}

export const CAMPOS_QUINTETO = [
  ['base', 'Base'], ['escolta', 'Escolta'], ['alero', 'Alero'], ['ala_pivot', 'Ala-pívot'], ['pivot', 'Pívot'],
];
export const ETIQUETA_POSICION = Object.fromEntries([...CAMPOS_QUINTETO, ['mvp', 'MVP']]);
