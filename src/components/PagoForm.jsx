import { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, Upload, Search, ClipboardList, Check, Pin, Lightbulb } from 'lucide-react';
import * as api from '../api/client.js';
import { calcularCuotaDeportistasFamilia, calcularCuotaFinal, obtenerCuotaJugador } from '../utils/beca';
import { hermanosDe } from '../utils/hermanos';
import { asignarAbonoEnOrden, esPagoMatricula, resumirAbonosMes } from '../utils/abonosMes';
import { confirmAction } from '../utils/confirmDialog';
import { partesFechaCalendario } from '../utils/fechas';
import { ANIO_COBRO, claveMesAnio, primerMesMensualidad } from '../utils/anioCobro';

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const MESES_ABREV = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

const normalizarRutPago = (rut = '') => String(rut || '').replace(/\./g, '').replace(/-/g, '').trim().toUpperCase();
// Mismo criterio que PerfilTesoreriaPanel/App.jsx: la cuota de socio es el
// concepto "Mensualidad Socio"; todo lo demás es del deportista.
const esPagoCuotaSocio = (pago = {}) => String(pago.concepto_pago || '').trim().toLowerCase().startsWith('mensualidad socio');

const DIACRITICOS_REGEX = new RegExp('[̀-ͯ]', 'g');
const getMesNumeroDesdeTexto = (texto = '') => {
  const token = String(texto || '').trim().toLowerCase().normalize('NFD').replace(DIACRITICOS_REGEX, '').slice(0, 3);
  const idx = MESES_ABREV.findIndex((m) => m.toLowerCase() === token);
  return idx >= 0 ? idx + 1 : null;
};

// Igual que parseMesesDePago (App.jsx): expande rangos de texto legacy
// ("Enero-Marzo 2026") a la lista de meses que cubren — un pago manual
// nuevo nunca vuelve a guardar un rango (ver handleSubmit), pero pagos ya
// existentes (migrados o de antes de este fix) sí pueden traerlo, y no
// queremos que esos meses se vean como "sin pagar" solo porque el texto
// no es un mes único.
const expandirMesesDePago = (textoMeses = '', anioObjetivo) => {
  const texto = String(textoMeses || '').trim();
  if (!texto) return [];
  const anioMatch = texto.match(/(20\d{2})/);
  const anio = anioMatch ? Number(anioMatch[1]) : anioObjetivo;
  if (anio !== anioObjetivo) return [];

  const partes = texto.replace(/20\d{2}/g, '').replace(/[,]/g, ' ').split(/\s+/).map((p) => p.trim()).filter(Boolean);
  const candidatos = [];
  partes.forEach((parte) => {
    if (parte.includes('-')) {
      const [inicio, fin] = parte.split('-');
      const mIni = getMesNumeroDesdeTexto(inicio);
      const mFin = getMesNumeroDesdeTexto(fin);
      if (mIni && mFin && mIni <= mFin) {
        for (let m = mIni; m <= mFin; m += 1) candidatos.push(m);
        return;
      }
    }
    const mes = getMesNumeroDesdeTexto(parte);
    if (mes) candidatos.push(mes);
  });
  return [...new Set(candidatos)];
};

export default function PagoForm({ pago = null, jugadores = [], cuentas = [], pagosExistentes = [], onClose, onSave, autoAprobar = false, objetivoInicial = null, utmVigente = null, utmHistorico = {}, utmAnterior = {} }) {
  const [formData, setFormData] = useState({
    rut_jugador: pago?.rut_jugador || (objetivoInicial?.modoPago === 'deportista' ? objetivoInicial.rut : ''),
    correo_apoderado: pago?.correo_apoderado || '',
    concepto_pago: pago?.concepto_pago || (objetivoInicial?.modoPago === 'socio' ? 'Mensualidad Socio' : 'Mensualidad'),
    cantidad_meses_pagados: pago?.cantidad_meses_pagados || 1,
    meses_correspondientes: pago?.meses_correspondientes || '',
    monto_total_pagado: pago?.monto_total_pagado || '',
    comprobante_url: pago?.comprobante_url || '',
    notas_tesoreria: pago?.notas_tesoreria || ''
  });

  const [archivo, setArchivo] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [showSearchResults, setShowSearchResults] = useState(false);
  // Al editar, el año del propio pago (antes el actual: tocar un mes lo movía de año).
  const [anioSeleccionado, setAnioSeleccionado] = useState(objetivoInicial?.anio || Number(String(pago?.meses_correspondientes || '').match(/20\d{2}/)?.[0]) || new Date().getFullYear());
  const [mesesSeleccionados, setMesesSeleccionados] = useState([]);
  // Monto propio por cada mes seleccionado (rut_mes -> monto). Antes un pago de
  // varios meses guardaba UN solo registro con meses_correspondientes como
  // rango de texto ("Junio-Julio 2026") y un monto total — pero el cálculo de
  // morosidad de Tesorería (monthFromPago en PerfilTesoreriaPanel) solo lee el
  // PRIMER mes de ese texto, así que el segundo mes seguía apareciendo impago
  // aunque el dinero ya estuviera registrado. Ahora cada mes se guarda como su
  // propio registro (ver handleSubmit), así ningún cálculo aguas abajo necesita
  // parsear rangos.
  const [montosPorMes, setMontosPorMes] = useState({});
  const [apoderadoAsignado, setApoderadoAsignado] = useState(null);
  // Condonar: el club perdona la deuda de los meses elegidos. Se registra
  // como pago aprobado de $0 (= mes eximido, ver resumirAbonosMes) con nota
  // "Deuda condonada", para que se distinga de un pago real.
  const [condonar, setCondonar] = useState(false);
  // Pago manual: "completo" = cada mes queda con su cuota (lo que falta);
  // "monto" = se ingresa lo que realmente pagaron y se reparte en orden,
  // completando primero el mes más antiguo (como un abono).
  const [modoRegistro, setModoRegistro] = useState('completo');
  const [montoPagadoTotal, setMontoPagadoTotal] = useState('');
  // "Registrar pago" + abono: los meses marcados quedan completos y además se
  // abona un monto a los meses adeudados anteriores o a los próximos.
  const [abonoExtra, setAbonoExtra] = useState('');
  const [sentidoAbonoExtra, setSentidoAbonoExtra] = useState('adeudado');

  // Modo "socio": permite registrar la cuota de un socio que no tiene ningún
  // deportista asociado — hoy ese socio es invisible para el sistema de
  // pagos porque todo el flujo exige elegir un deportista primero.
  // Una cuota de socio se edita con su socio ya elegido (antes pedía un deportista y no guardaba).
  const editaCuotaSocio = Boolean(pago?.id) && esPagoCuotaSocio(pago);
  const [modoPago, setModoPago] = useState(objetivoInicial?.modoPago || (editaCuotaSocio ? 'socio' : 'deportista')); // 'deportista' | 'socio'
  const [rutCuentaSocio, setRutCuentaSocio] = useState(objetivoInicial?.modoPago === 'socio' ? objetivoInicial.rut : (editaCuotaSocio ? pago.rut_pagos || '' : ''));
  const [searchTermSocio, setSearchTermSocio] = useState('');
  const [showSocioResults, setShowSocioResults] = useState(false);
  
  // Datos del jugador seleccionado
  const [valorMensualidad, setValorMensualidad] = useState(0);

  // Sugerencia de cuota socio para UN mes específico (1=enero..12=diciembre):
  // override manual de la cuenta si existe, si no 0,3 UTM del corte de ESE
  // mes (la UTM varía mes a mes — antes acá se sugería siempre $15.000 fijo,
  // sin relación con la UTM real). Es solo el valor INICIAL sugerido: el
  // admin igual puede editarlo a mano por mes vía montosPorMes.
  const obtenerCuotaSocioSugeridaDelMes = (mesNum, cuentaSocio = null, anio = anioSeleccionado) => {
    const cuotaBaseOverride = Number(cuentaSocio?.monto_mensual_base || 0);
    if (cuotaBaseOverride > 0) return cuotaBaseOverride;
    const utmOverrideCuenta = Number(cuentaSocio?.utm_valor_referencia || 0);
    if (utmOverrideCuenta > 0) return Math.round(utmOverrideCuenta * 0.3);
    // UTM del año elegido (el anterior se carga para lo que quedó adeudado).
    const utmDelAnio = anio === ANIO_COBRO ? utmHistorico : (anio === ANIO_COBRO - 1 ? utmAnterior : {});
    const utmDelMes = Number(utmDelAnio?.[mesNum]) || Number(utmVigente?.valor) || 71649;
    return Math.round(utmDelMes * 0.3);
  };

  // Filtrar deportistas según búsqueda
  const deportistasFiltrados = searchTerm.trim() ? jugadores.filter(j => {
    const rut = (j.rut_jugador || '').toLowerCase();
    const nombres = (j.nombres || '').toLowerCase();
    const apellidos = `${j.apellido_paterno || ''} ${j.apellido_materno || ''}`.toLowerCase();
    const search = searchTerm.toLowerCase();
    return rut.includes(search) || nombres.includes(search) || apellidos.includes(search);
  }) : [];

  // Cuentas con membresía de socio, para el modo "solo cuota de socio"
  const cuentasSocias = cuentas.filter(c => c.es_socio);
  const sociosFiltrados = searchTermSocio.trim() ? cuentasSocias.filter(c => {
    const rut = (c.rut || '').toLowerCase();
    const nombres = (c.nombres || '').toLowerCase();
    const apellidos = `${c.apellido_paterno || ''} ${c.apellido_materno || ''}`.toLowerCase();
    const search = searchTermSocio.toLowerCase();
    return rut.includes(search) || nombres.includes(search) || apellidos.includes(search);
  }) : [];

  const puedeContinuar = modoPago === 'deportista' ? Boolean(formData.rut_jugador) : Boolean(rutCuentaSocio);
  const montoTotalMeses = mesesSeleccionados.reduce((acc, idx) => acc + (Number(montosPorMes[idx]) || 0), 0);

  // Estado de cada mes (1..12) del deportista o socio elegido, para el año
  // en pantalla, sumando abonos hasta la cuota (resumirAbonosMes). Un mes
  // completo queda bloqueado en verde; uno con abono parcial se puede
  // completar (se sugiere lo que falta). Cada concepto se controla aparte:
  // antes se mezclaban — si la socia había pagado la mensualidad de su hijo
  // (rut_pagos = ella), su cuota de socio de ese mes aparecía pagada.
  const rutParaVerificarPagos = modoPago === 'socio' ? rutCuentaSocio : formData.rut_jugador;
  const cuentaSocioElegida = modoPago === 'socio' ? cuentas.find((c) => c.rut === rutCuentaSocio) : null;
  const jugadorElegido = modoPago === 'deportista' ? jugadores.find((j) => j.rut_jugador === formData.rut_jugador) : null;
  const familiaElegida = useMemo(() => {
    if (!jugadorElegido) return [];
    // Mismo criterio que Tesorería: apoderado, correo o grupo_familiar.
    return [jugadorElegido, ...hermanosDe(jugadorElegido, jugadores)];
  }, [jugadorElegido, jugadores]);
  const cuotaDeportistaDelMes = (mesNum, jugador = jugadorElegido, anio = anioSeleccionado) => {
    if (!jugador) return valorMensualidad;
    const esSocioFamilia = Boolean(apoderadoAsignado?.es_socio) || familiaElegida.some((j) => Boolean(j.apoderado_socio));
    const { cuotaReferencial } = calcularCuotaDeportistasFamilia({
      pupilosFamilia: familiaElegida,
      esSocioApoderado: esSocioFamilia,
      montoAcordado: Number(apoderadoAsignado?.monto_mensual_override || 0),
      mes: claveMesAnio(anio, mesNum),
    });
    return obtenerCuotaJugador(jugador, cuotaReferencial, claveMesAnio(anio, mesNum));
  };
  const cuotaSugeridaDelMes = (mesNum, anio = anioSeleccionado) => (
    modoPago === 'socio' ? obtenerCuotaSocioSugeridaDelMes(mesNum, cuentaSocioElegida, anio) : cuotaDeportistaDelMes(mesNum, jugadorElegido, anio)
  );
  const estadoMesesDelAnio = (anio) => {
    const rutNormalizado = normalizarRutPago(rutParaVerificarPagos);
    const porMes = new Map();
    const resultado = new Map();
    if (!rutNormalizado) return resultado;
    (pagosExistentes || []).forEach((p) => {
      if (pago?.id && p.id === pago.id) return; // editando: no contarse a sí mismo
      if (esPagoMatricula(p)) return;
      const deSocio = esPagoCuotaSocio(p);
      let corresponde;
      if (modoPago === 'socio') {
        corresponde = deSocio && normalizarRutPago(p.rut_pagos) === rutNormalizado;
      } else {
        const rutJugadorPago = normalizarRutPago(p.rut_jugador);
        corresponde = !deSocio && (rutJugadorPago
          ? rutJugadorPago === rutNormalizado
          : normalizarRutPago(p.rut_pagos) === rutNormalizado);
      }
      if (!corresponde) return;
      const meses = expandirMesesDePago(p.meses_correspondientes, anio);
      const montoPorMes = (Number(p.monto_total_pagado) || 0) / Math.max(1, meses.length);
      meses.forEach((mes) => {
        if (!porMes.has(mes)) porMes.set(mes, []);
        porMes.get(mes).push({ estado: p.estado_pago, monto: montoPorMes });
      });
    });
    for (let mes = 1; mes <= 12; mes += 1) {
      resultado.set(mes, resumirAbonosMes(porMes.get(mes) || [], cuotaSugeridaDelMes(mes, anio)));
    }
    return resultado;
  };
  const estadoMeses = useMemo(() => estadoMesesDelAnio(anioSeleccionado),
    // cuotaSugeridaDelMes depende de modoPago/valorMensualidad/cuenta/UTM (ya en deps).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pagosExistentes, rutParaVerificarPagos, anioSeleccionado, modoPago, valorMensualidad, cuentaSocioElegida, utmHistorico, utmVigente, pago?.id, familiaElegida, apoderadoAsignado]);
  // Año siguiente: adonde pasa el excedente de "Registrar monto pagado".
  const estadoMesesSiguiente = useMemo(() => estadoMesesDelAnio(anioSeleccionado + 1),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pagosExistentes, rutParaVerificarPagos, anioSeleccionado, modoPago, valorMensualidad, cuentaSocioElegida, utmHistorico, utmVigente, pago?.id, familiaElegida, apoderadoAsignado]);
  // Monto sugerido al marcar un mes: lo que falta (cuota completa si no hay abonos).
  const montoSugeridoMes = (mesNum, anio = anioSeleccionado) => {
    const resumen = (anio === anioSeleccionado ? estadoMeses : estadoMesesSiguiente).get(mesNum);
    return resumen && resumen.parcial ? resumen.faltante : cuotaSugeridaDelMes(mesNum, anio);
  };

  // Hermanos y cuota de socio del apoderado que se pueden registrar en el
  // MISMO pago (mismos meses, mismo comprobante): antes había que repetir el
  // formulario deportista por deportista. Cada uno se paga por lo que le
  // falta en cada mes; un mes que ya tiene completo se omite.
  const [extrasIncluidos, setExtrasIncluidos] = useState([]);
  const resumenMesExtra = (opcion, mesNum, anio = anioSeleccionado) => resumirAbonosMes((pagosExistentes || []).flatMap((p) => {
    if (esPagoMatricula(p) || !opcion.filtro(p)) return [];
    const meses = expandirMesesDePago(p.meses_correspondientes, anio);
    return meses.includes(mesNum) ? [{ estado: p.estado_pago, monto: (Number(p.monto_total_pagado) || 0) / Math.max(1, meses.length) }] : [];
  }), opcion.cuota(mesNum, anio));
  const nombreDe = (x = {}) => `${x.nombres || ''} ${x.apellido_paterno || ''}`.trim() || x.rut_jugador || x.rut || '';
  const opcionesExtra = (!pago?.id && modoPago === 'deportista' && formData.concepto_pago === 'Mensualidad' && jugadorElegido) ? [
    ...familiaElegida.slice(1).map((h) => ({
      clave: `dep-${h.rut_jugador}`,
      nombre: `Mensualidad de ${nombreDe(h)}`,
      filtro: (p) => !esPagoCuotaSocio(p) && normalizarRutPago(p.rut_jugador || p.rut_pagos) === normalizarRutPago(h.rut_jugador),
      cuota: (mesNum, anio) => cuotaDeportistaDelMes(mesNum, h, anio),
      inicio: (anio) => inicioCobroPersona(anio, h.fecha_ingreso, false),
      datos: { rut_jugador: h.rut_jugador, concepto_pago: 'Mensualidad', correo_apoderado: h.correo_apoderado || formData.correo_apoderado },
    })),
    ...(apoderadoAsignado?.es_socio ? [{
      clave: `socio-${apoderadoAsignado.rut}`,
      nombre: `Cuota de socio de ${nombreDe(apoderadoAsignado)}`,
      filtro: (p) => esPagoCuotaSocio(p) && normalizarRutPago(p.rut_pagos) === normalizarRutPago(apoderadoAsignado.rut),
      cuota: (mesNum, anio) => obtenerCuotaSocioSugeridaDelMes(mesNum, apoderadoAsignado, anio),
      inicio: (anio) => inicioCobroPersona(anio, apoderadoAsignado.fecha_ingreso_socio, true),
      // La cuota de socio es de la cuenta, no de un hijo: sin rut_jugador.
      datos: { rut_jugador: null, concepto_pago: 'Mensualidad Socio', correo_apoderado: apoderadoAsignado.correo || formData.correo_apoderado },
    }] : []),
  ] : [];

  // La app refresca jugadores/cuentas cada pocos segundos: la selección de
  // meses solo se reinicia cuando cambia de verdad el deportista o el socio.
  const rutJugadorPrevio = useRef(formData.rut_jugador);
  const socioPrevio = useRef(`${modoPago}|${rutCuentaSocio}`);

  // Actualizar cuando se selecciona un deportista
  useEffect(() => {
    const cambioJugador = rutJugadorPrevio.current !== formData.rut_jugador;
    rutJugadorPrevio.current = formData.rut_jugador;
    if (formData.rut_jugador) {
      const jugador = jugadores.find(j => j.rut_jugador === formData.rut_jugador);
      if (jugador) {
        // Traer valor de mensualidad (descontando % de beca o $0 si está exento)
        const mensualidad = calcularCuotaFinal(jugador.valor_mensualidad || 25000, jugador);
        setValorMensualidad(mensualidad);
        
        // Traer correo apoderado
        setFormData(prev => ({
          ...prev,
          correo_apoderado: jugador.correo_apoderado || ''
        }));

        // Quién paga: la cuenta del apoderado (por RUT o correo) o, si no
        // tiene, la del propio deportista (mayor de edad que se autogestiona).
        // Antes solo se buscaba por correo y el pago quedaba sin pagador.
        const rutApoderado = normalizarRutPago(jugador.rut_apoderado);
        const correoApoderado = String(jugador.correo_apoderado || '').trim().toLowerCase();
        const apoderado = (rutApoderado && cuentas.find(c => normalizarRutPago(c.rut) === rutApoderado))
          || (correoApoderado && cuentas.find(c => String(c.correo || '').trim().toLowerCase() === correoApoderado))
          || cuentas.find(c => normalizarRutPago(c.rut) === normalizarRutPago(jugador.rut_jugador));
        setApoderadoAsignado(apoderado || null);

        // Concepto automático. Antes, si el apoderado era socio, la
        // mensualidad del HIJO se guardaba como "Mensualidad Socio": se
        // contaba como cuota de socio del apoderado y el deportista seguía
        // moroso. La cuota de socio se registra aparte (modo "Socio").
        // La matrícula (una vez al año) se elige a mano: por defecto, Mensualidad.
        if (cambioJugador) {
          setFormData(prev => ({ ...prev, concepto_pago: 'Mensualidad' }));
          setMesesSeleccionados([]);
          setMontosPorMes({});
          setExtrasIncluidos([]);
        }
      }
    }
  }, [formData.rut_jugador, jugadores, cuentas]);

  // Actualizar cuando se selecciona un socio sin deportista asociado (modo
  // "solo cuota de socio") — mismo patrón que el efecto de arriba, pero sin
  // depender de una ficha de jugador (no existe valor_mensualidad propio).
  useEffect(() => {
    const claveSocio = `${modoPago}|${rutCuentaSocio}`;
    const cambioSocio = socioPrevio.current !== claveSocio;
    socioPrevio.current = claveSocio;
    if (modoPago !== 'socio' || !rutCuentaSocio) return;
    const cuentaSocio = cuentas.find(c => c.rut === rutCuentaSocio);
    if (!cuentaSocio) return;

    const mesActual = new Date().getMonth() + 1;
    setValorMensualidad(obtenerCuotaSocioSugeridaDelMes(mesActual, cuentaSocio));
    setFormData(prev => ({ ...prev, correo_apoderado: cuentaSocio.correo || '' }));
    if (!cambioSocio) return;
    setFormData(prev => ({ ...prev, concepto_pago: 'Mensualidad Socio' }));
    setMesesSeleccionados([]);
    setMontosPorMes({});
    // obtenerCuotaSocioSugeridaDelMes se redefine cada render (lee utmVigente/
    // utmHistorico por closure) — agregarla a deps dispararía el efecto en
    // cada render sin ningún cambio real de entrada.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modoPago, rutCuentaSocio, cuentas]);

  // Actualizar meses_correspondientes cuando cambian meses seleccionados
  useEffect(() => {
    if (mesesSeleccionados.length > 0) {
      if (mesesSeleccionados.length === 1) {
        setFormData(prev => ({
          ...prev,
          meses_correspondientes: `${MESES[mesesSeleccionados[0]]} ${anioSeleccionado}`
        }));
      } else {
        const primerMes = MESES[mesesSeleccionados[0]];
        const ultimoMes = MESES[mesesSeleccionados[mesesSeleccionados.length - 1]];
        setFormData(prev => ({
          ...prev,
          meses_correspondientes: `${primerMes}-${ultimoMes} ${anioSeleccionado}`
        }));
      }
    }
  }, [mesesSeleccionados, anioSeleccionado]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({
      ...prev,
      [name]: name === 'cantidad_meses_pagados' || name === 'monto_total_pagado'
        ? value ? Number(value) : ''
        : value
    }));
    setError('');
  };

  const actualizarMontoMes = (idx, valor) => {
    const numero = valor === '' ? '' : Number(valor);
    setMontosPorMes(prev => ({ ...prev, [idx]: numero }));
    if (mesesSeleccionados.length === 1) {
      setFormData(prev => ({ ...prev, monto_total_pagado: numero }));
    }
  };

  // Pago manual nuevo (super admin): se elige el modo en vez de tipear cada mes.
  const usaModosRegistro = autoAprobar && !pago?.id && !condonar;
  const ordenMeses = [...mesesSeleccionados].sort((a, b) => a - b);
  // Abono extra (solo en "Registrar pago"): a la misma persona, en los meses NO
  // marcados que no estén completos. "Lo adeudado" = meses ya vencidos, del más
  // antiguo (y lo que sobre sigue adelantando); "Próximos" = desde el mes en curso.
  const hoy = new Date();
  const ultimoMesVencido = anioSeleccionado < hoy.getFullYear() ? 12 : (anioSeleccionado > hoy.getFullYear() ? 0 : hoy.getMonth());
  function inicioCobroPersona(anio, fechaIngreso, esSocio) {
    const partes = partesFechaCalendario(fechaIngreso);
    // Desde 2027 la mensualidad del deportista parte en febrero (enero = matrícula).
    const minimo = esSocio ? 1 : primerMesMensualidad(anio);
    if (!partes || partes.anio < anio) return minimo;
    return partes.anio > anio ? 13 : Math.max(partes.mes, minimo);
  }
  const inicioCobroDe = (anio) => inicioCobroPersona(
    anio, modoPago === 'socio' ? cuentaSocioElegida?.fecha_ingreso_socio : jugadorElegido?.fecha_ingreso, modoPago === 'socio',
  );
  const inicioCobro = inicioCobroDe(anioSeleccionado);
  const mesesLibresAbono = Array.from({ length: 12 }, (_, i) => i + 1).filter((mesNum) => {
    const resumen = estadoMeses.get(mesNum);
    return mesNum >= inicioCobro && !mesesSeleccionados.includes(mesNum - 1) && !resumen?.completo && !resumen?.hayRevision;
  });
  const extrasElegidos = opcionesExtra.filter((o) => extrasIncluidos.includes(o.clave));
  // Abonos de los familiares marcados: sus meses no marcados que no estén
  // completos ni en revisión (clave "abono|mes|familiar" / "sig|mes|familiar").
  const itemsAbonoFamilia = (anio, filtroMes) => extrasElegidos.flatMap((o) => Array.from({ length: 12 }, (_, i) => i + 1)
    .filter((m) => m >= o.inicio(anio) && filtroMes(m) && !(anio === anioSeleccionado && mesesSeleccionados.includes(m - 1)))
    .map((m) => ({ m, resumen: resumenMesExtra(o, m, anio) }))
    .filter(({ resumen }) => !resumen.completo && !resumen.hayRevision)
    .map(({ m, resumen }) => ({
      clave: `${anio === anioSeleccionado ? 'abono' : 'sig'}|${m - 1}|${o.clave}`, idx: m - 1, anio, opcion: o, faltante: resumen.faltante,
    })));
  // Mes más antiguo primero; dentro del mes, el deportista elegido y luego los familiares.
  const porMesYFamilia = (items) => [...items].sort((a, b) => ((a.anio || anioSeleccionado) - (b.anio || anioSeleccionado)) || (a.idx - b.idx) || ((a.opcion ? 1 : 0) - (b.opcion ? 1 : 0)));
  const itemsExtra = extrasElegidos.flatMap((o) => ordenMeses
    .map((idx) => ({ clave: `${o.clave}|${idx}`, idx, opcion: o, faltante: resumenMesExtra(o, idx + 1).faltante }))
    .filter((item) => item.faltante > 0));
  // Orden del abono: mes más antiguo primero; dentro del mes, el deportista elegido y luego los extras.
  const itemsReparto = [...ordenMeses.map((idx) => ({ clave: idx, idx, faltante: montoSugeridoMes(idx + 1) })), ...itemsExtra]
    .sort((a, b) => a.idx - b.idx);
  // "Registrar monto pagado": lo que sobra tras completar los meses marcados (o,
  // sin meses marcados, desde el más antiguo adeudado) sigue a los meses
  // siguientes; el último que alcanza queda con el saldo como abono parcial.
  const ultimoMarcado = ordenMeses.length ? ordenMeses[ordenMeses.length - 1] + 1 : 0;
  // Si sobra después de diciembre, pasa como abono a los meses del año siguiente.
  const anioSiguiente = anioSeleccionado + 1;
  const itemsSaldo = modoRegistro !== 'monto' ? [] : [
    ...porMesYFamilia([
      ...mesesLibresAbono.filter((m) => m > ultimoMarcado)
        .map((mesNum) => ({ clave: `abono|${mesNum - 1}`, idx: mesNum - 1, faltante: montoSugeridoMes(mesNum) })),
      ...itemsAbonoFamilia(anioSeleccionado, (m) => m > ultimoMarcado),
    ]),
    ...porMesYFamilia([
      ...Array.from({ length: 12 }, (_, i) => i + 1)
        .filter((m) => m >= inicioCobroDe(anioSiguiente) && !estadoMesesSiguiente.get(m)?.completo && !estadoMesesSiguiente.get(m)?.hayRevision)
        .map((mesNum) => ({ clave: `sig|${mesNum - 1}`, idx: mesNum - 1, anio: anioSiguiente, faltante: montoSugeridoMes(mesNum, anioSiguiente) })),
      ...itemsAbonoFamilia(anioSiguiente, () => true),
    ]),
  ];
  const repartoMonto = modoRegistro === 'monto'
    ? new Map(asignarAbonoEnOrden(Number(montoPagadoTotal) || 0, [...itemsReparto, ...itemsSaldo]).map((a) => [a.clave, a.monto]))
    : new Map();
  // Lo que sobra de un monto mayor a lo adeudado queda en el último mes.
  const totalAsignado = [...repartoMonto.values()].reduce((s, v) => s + v, 0);
  const sobrante = Math.max(0, (Number(montoPagadoTotal) || 0) - totalAsignado);
  const montoSegunModo = (idx) => {
    if (modoRegistro === 'completo') return montoSugeridoMes(idx + 1);
    const base = repartoMonto.get(idx) || 0;
    return idx === ordenMeses[ordenMeses.length - 1] ? base + sobrante : base;
  };
  const montoExtra = (item) => {
    if (condonar) return 0;
    return usaModosRegistro && modoRegistro === 'monto' ? (repartoMonto.get(item.clave) || 0) : item.faltante;
  };
  const totalExtras = itemsExtra.reduce((s, item) => s + montoExtra(item), 0);

  const abonoExtraNum = usaModosRegistro && modoRegistro === 'completo' ? Math.max(0, Math.round(Number(abonoExtra) || 0)) : 0;
  const atrasadosAbono = mesesLibresAbono.filter((m) => m <= ultimoMesVencido);
  const proximosAbono = mesesLibresAbono.filter((m) => m > ultimoMesVencido);
  const itemsDe = (meses, filtroMes) => porMesYFamilia([
    ...meses.map((mesNum) => ({ clave: `abono|${mesNum - 1}`, idx: mesNum - 1, faltante: montoSugeridoMes(mesNum) })),
    ...(abonoExtraNum > 0 ? itemsAbonoFamilia(anioSeleccionado, filtroMes) : []),
  ]);
  const itemsAbonoExtra = [
    ...(sentidoAbonoExtra === 'proximo' ? [] : itemsDe(atrasadosAbono, (m) => m <= ultimoMesVencido)),
    ...itemsDe(proximosAbono, (m) => m > ultimoMesVencido),
  ];
  const repartoAbonoExtra = usaModosRegistro && modoRegistro === 'monto'
    ? [...repartoMonto].filter(([clave]) => /^(abono|sig)\|/.test(String(clave))).map(([clave, monto]) => ({ clave, monto }))
    : (abonoExtraNum > 0 ? asignarAbonoEnOrden(abonoExtraNum, itemsAbonoExtra) : []);
  const totalAbonoExtra = repartoAbonoExtra.reduce((s, a) => s + a.monto, 0);
  const totalSegunModo = ordenMeses.reduce((s, idx) => s + montoSegunModo(idx), 0) + totalExtras + totalAbonoExtra;

  const handleArchivoChange = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.size > 5 * 1024 * 1024) {
        setError('Archivo muy grande. Máximo 5 MB');
        return;
      }
      setArchivo(file);
      setError('');
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setCargando(true);

    try {
      // Validar campos requeridos
      if (modoPago === 'deportista' && !formData.rut_jugador) throw new Error('Selecciona un deportista');
      if (modoPago === 'socio' && !rutCuentaSocio) throw new Error('Selecciona un socio');
      // Al editar no hace falta: el pago ya tiene su mes.
      if (!pago?.id && mesesSeleccionados.length === 0 && !(usaModosRegistro && (modoRegistro === 'monto' || abonoExtraNum > 0))) throw new Error('Selecciona al menos un mes para pagar');
      if (usaModosRegistro && modoRegistro === 'monto' && Number(montoPagadoTotal) > 0 && repartoMonto.size === 0) throw new Error('No hay meses pendientes para abonar en este año.');
      if (abonoExtraNum > 0 && repartoAbonoExtra.length === 0) throw new Error('No hay meses disponibles para el abono: prueba con "Próximos meses".');

      // $0 es válido a propósito (ej. un mes que el club decide dejar sin
      // cobro puntual) — lo que se rechaza es vacío/negativo/no numérico, mes
      // por mes cuando hay más de uno seleccionado.
      if (usaModosRegistro && modoRegistro === 'monto' && !(Number(montoPagadoTotal) > 0)) {
        throw new Error('Ingresa el monto pagado.');
      }
      for (const idx of (usaModosRegistro ? [] : mesesSeleccionados)) {
        const montoMes = mesesSeleccionados.length === 1 ? formData.monto_total_pagado : montosPorMes[idx];
        if (montoMes === '' || montoMes === undefined || !Number.isFinite(Number(montoMes)) || Number(montoMes) < 0) {
          throw new Error(`Ingresa un monto válido para ${MESES[idx]} (puede ser $0)`);
        }
      }

      // rut_pagos identifica quién realmente paga (la cuenta), independiente
      // de si el pago va ligado a un deportista puntual o no — sin esto, un
      // pago de "solo cuota de socio" (rut_jugador vacío) queda huérfano y
      // ningún cálculo de morosidad puede atribuírselo a nadie.
      const rutPagosResuelto = modoPago === 'socio' ? rutCuentaSocio : (apoderadoAsignado?.rut || '');

      // Si hay archivo, subirlo una sola vez — el mismo comprobante respalda
      // cada mes creado a continuación (un solo depósito puede cubrir varios
      // meses). Antes se guardaba como base64 dentro de CADA pago: inflaba la
      // BD/auditoría y una celda >50.000 caracteres rompía el sync al Sheet.
      let comprobanteUrlFinal = formData.comprobante_url;
      if (archivo) {
        const archivoForm = new FormData();
        archivoForm.append('nombre', 'comprobante-manual');
        archivoForm.append('tipo', 'comprobante');
        archivoForm.append('archivo', archivo);
        const uploadRes = await api.assetsAPI.uploadLogo(archivoForm);
        comprobanteUrlFinal = uploadRes?.url || '';
        if (!comprobanteUrlFinal) throw new Error('No se pudo subir el comprobante. Intenta de nuevo.');
      }

      const sinEtiqueta = (d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== 'etiqueta'));
      let mensajeFinal = '';
      // Pagos nuevos de este registro, para poder ofrecer "Deshacer".
      const idsCreados = [];
      if (pago?.id) {
        // Actualizar (siempre un único registro existente)
        await api.pagosMensualidadesAPI.update(pago.id, {
          ...formData,
          // Sin apoderado vinculado no se borra quién pagó (la familia dejaría de ver el pago).
          rut_pagos: rutPagosResuelto || (formData.rut_jugador === pago.rut_jugador ? pago.rut_pagos : ''),
          comprobante_url: comprobanteUrlFinal,
        });
        mensajeFinal = 'Pago actualizado exitosamente';
      } else {
        // Crear: un registro POR CADA mes seleccionado, cada uno con su propio
        // monto y su propio mes en meses_correspondientes (nunca un rango de
        // texto) — así el cálculo de morosidad y el calendario de Tesorería,
        // que solo entienden un mes por registro, ven correctamente TODOS los
        // meses pagados y no solo el primero.
        const notaCondonacion = condonar ? `Deuda condonada${formData.notas_tesoreria ? ` · ${formData.notas_tesoreria}` : ''}` : null;
        const pagosACrear = mesesSeleccionados.filter((idx) => !usaModosRegistro || montoSegunModo(idx) > 0).map((idx) => ({
          rut_jugador: formData.rut_jugador,
          rut_pagos: rutPagosResuelto,
          correo_apoderado: formData.correo_apoderado,
          concepto_pago: formData.concepto_pago,
          cantidad_meses_pagados: 1,
          meses_correspondientes: `${MESES[idx]} ${anioSeleccionado}`,
          monto_total_pagado: condonar ? 0 : (usaModosRegistro ? montoSegunModo(idx) : Number(mesesSeleccionados.length === 1 ? formData.monto_total_pagado : montosPorMes[idx])),
          comprobante_url: comprobanteUrlFinal,
          notas_tesoreria: notaCondonacion || formData.notas_tesoreria,
          etiqueta: `${MESES[idx]} ${anioSeleccionado}`,
        }));
        repartoAbonoExtra.forEach(({ clave, monto }) => {
          const idx = Number(clave.split('|')[1]);
          const anioAbono = clave.startsWith('sig|') ? anioSeleccionado + 1 : anioSeleccionado;
          const familiar = [...itemsAbonoExtra, ...itemsSaldo].find((i) => i.clave === clave)?.opcion;
          pagosACrear.push({
            rut_jugador: formData.rut_jugador,
            correo_apoderado: formData.correo_apoderado,
            concepto_pago: formData.concepto_pago,
            ...(familiar ? familiar.datos : {}),
            rut_pagos: rutPagosResuelto,
            cantidad_meses_pagados: 1,
            meses_correspondientes: `${MESES[idx]} ${anioAbono}`,
            monto_total_pagado: monto,
            comprobante_url: comprobanteUrlFinal,
            notas_tesoreria: formData.notas_tesoreria,
            etiqueta: `${MESES[idx]} ${anioAbono} (abono${familiar ? ` · ${familiar.nombre}` : ''})`,
          });
        });
        itemsExtra.forEach((item) => {
          const monto = montoExtra(item);
          if (!condonar && monto <= 0) return; // $0 = mes eximido: solo al condonar
          pagosACrear.push({
            ...item.opcion.datos,
            rut_pagos: rutPagosResuelto,
            cantidad_meses_pagados: 1,
            meses_correspondientes: `${MESES[item.idx]} ${anioSeleccionado}`,
            monto_total_pagado: monto,
            comprobante_url: comprobanteUrlFinal,
            notas_tesoreria: notaCondonacion || formData.notas_tesoreria,
            etiqueta: `${MESES[item.idx]} ${anioSeleccionado} (${item.opcion.nombre})`,
          });
        });

        if (autoAprobar) {
          // Pago manual del superadmin: se salta la bandeja de validación, así
          // que pide confirmación explícita antes de dejarlo marcado como pagado.
          const totalConfirmar = pagosACrear.reduce((acc, p) => acc + p.monto_total_pagado, 0);
          const listaMeses = pagosACrear.map((p) => p.etiqueta).join(', ');
          const confirmado = await confirmAction({
            title: condonar ? 'Confirmar condonación' : 'Confirmar pago manual',
            message: condonar
              ? `¿Confirmas CONDONAR la deuda de ${listaMeses}? Esos meses quedan al día sin cobro ($0) y con la nota "Deuda condonada".`
              : `¿Confirmas registrar ${pagosACrear.length > 1 ? `estos ${pagosACrear.length} meses` : 'este pago'} como YA PAGADO por un total de $${totalConfirmar.toLocaleString('es-CL')} (${listaMeses})? Queda${pagosACrear.length > 1 ? 'n' : ''} aprobado${pagosACrear.length > 1 ? 's' : ''} de inmediato, sin pasar por la bandeja de validación.`,
            confirmText: condonar ? 'Condonar' : 'Registrar y confirmar',
          });
          if (!confirmado) {
            setCargando(false);
            return;
          }
          for (const datosGuardar of pagosACrear) {
            const nuevoPago = await api.pagosMensualidadesAPI.create(sinEtiqueta(datosGuardar));
            if (nuevoPago?.id) {
              idsCreados.push(nuevoPago.id);
              await api.pagosMensualidadesAPI.validar(nuevoPago.id, 'aprobado');
            }
          }
          mensajeFinal = condonar
            ? `Deuda condonada (${pagosACrear.length} ${pagosACrear.length === 1 ? 'mes' : 'meses'}).`
            : (pagosACrear.length > 1 ? `Cargo de pago listo: ${pagosACrear.length} meses registrados y confirmados.` : 'Cargo de pago listo: pago registrado y confirmado.');
        } else {
          for (const datosGuardar of pagosACrear) {
            const nuevoPago = await api.pagosMensualidadesAPI.create(sinEtiqueta(datosGuardar));
            if (nuevoPago?.id) idsCreados.push(nuevoPago.id);
          }
          mensajeFinal = pagosACrear.length > 1 ? `${pagosACrear.length} meses creados exitosamente` : 'Pago creado exitosamente';
        }
      }

      setSuccess(mensajeFinal);
      setTimeout(() => {
        onSave(mensajeFinal, idsCreados);
      }, 900);
    } catch (err) {
      setError(err.message);
    } finally {
      setCargando(false);
    }
  };

  // .ios-main tiene una transform permanente (clase screen-ready, ver
  // MesaControlPanel.jsx) que lo convierte en containing block de los
  // descendientes position:fixed, atrapando este overlay dentro del alto
  // scrolleable de la pestaña en vez de centrarlo en el viewport real. El
  // portal evita ese problema sin tocar la animacion global de .ios-main.
  return createPortal(
    <div style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      background: 'rgba(0,0,0,0.5)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 1000,
      padding: '20px'
    }}>
      <div style={{
        background: 'white',
        borderRadius: 'var(--radius-md)',
        padding: '24px',
        maxWidth: '500px',
        width: '100%',
        maxHeight: '90vh',
        overflowY: 'auto',
        boxShadow: '0 20px 60px rgba(0,0,0,0.3)'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
          <h3 style={{ margin: 0, color: 'var(--texto-heading)' }}>
            {pago?.id ? 'Editar Pago' : autoAprobar ? 'Pago Manual (Confirmado)' : 'Nuevo Pago'}
          </h3>
          <button
            onClick={onClose}
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              padding: '4px'
            }}
          >
            <X size={24} color="var(--gris-secundario)" strokeWidth={1.5} />
          </button>
        </div>

        {!pago?.id && autoAprobar && (
          <div style={{
            background: 'rgba(0,122,255,0.08)',
            color: 'var(--azul-electrico)',
            padding: '12px',
            borderRadius: 'var(--radius-sm)',
            marginBottom: '16px',
            fontSize: '12px',
            fontWeight: '600'
          }}>
            Este pago queda aprobado de inmediato, sin pasar por la bandeja de validación.
          </div>
        )}

        {error && (
          <div style={{
            background: '#FFE5E5',
            color: '#CC0000',
            padding: '12px',
            borderRadius: 'var(--radius-sm)',
            marginBottom: '16px',
            fontSize: '13px'
          }}>
            {error}
          </div>
        )}

        {success && (
          <div style={{
            background: '#E5FFE5',
            color: '#00CC00',
            padding: '12px',
            borderRadius: 'var(--radius-sm)',
            marginBottom: '16px',
            fontSize: '13px'
          }}>
            {success}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* Modo: deportista (comportamiento de siempre) o solo cuota de socio
              (sin deportista asociado — ej. directiva o socio sin hijos) */}
          <div className="form-group">
            <label style={{ fontWeight: '600', fontSize: '13px' }}>Tipo de pago</label>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                onClick={() => { setModoPago('deportista'); setRutCuentaSocio(''); setSearchTermSocio(''); }}
                style={{
                  flex: 1, padding: '10px', borderRadius: 'var(--radius-sm)', cursor: 'pointer', fontSize: '13px', fontWeight: '600',
                  border: modoPago === 'deportista' ? '2px solid var(--azul-electrico)' : '1px solid var(--borde)',
                  background: modoPago === 'deportista' ? 'rgba(0,122,255,0.08)' : 'white',
                  color: modoPago === 'deportista' ? 'var(--azul-electrico)' : 'var(--texto-primario)',
                }}
              >
                Deportista
              </button>
              <button
                type="button"
                onClick={() => { setModoPago('socio'); setFormData(prev => ({ ...prev, rut_jugador: '' })); setSearchTerm(''); }}
                style={{
                  flex: 1, padding: '10px', borderRadius: 'var(--radius-sm)', cursor: 'pointer', fontSize: '13px', fontWeight: '600',
                  border: modoPago === 'socio' ? '2px solid var(--azul-electrico)' : '1px solid var(--borde)',
                  background: modoPago === 'socio' ? 'rgba(0,122,255,0.08)' : 'white',
                  color: modoPago === 'socio' ? 'var(--azul-electrico)' : 'var(--texto-primario)',
                }}
              >
                Solo cuota de socio
              </button>
            </div>
          </div>

          {/* Buscador Deportista */}
          {modoPago === 'deportista' && (
          <div className="form-group">
            <label style={{ fontWeight: '600', fontSize: '13px' }}>Deportista *</label>
            <div style={{ position: 'relative' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', position: 'relative' }}>
                <Search size={16} color="var(--gris-secundario)" strokeWidth={1.5} />
                <input
                  type="text"
                  placeholder="Busca por nombre o RUT..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  onFocus={() => setShowSearchResults(true)}
                  style={{
                    width: '100%',
                    padding: '10px',
                    paddingLeft: '12px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--borde)',
                    fontSize: '13px',
                    boxSizing: 'border-box'
                  }}
                />
              </div>
              
              {showSearchResults && deportistasFiltrados.length > 0 && (
                <div style={{
                  position: 'absolute',
                  top: '100%',
                  left: 0,
                  right: 0,
                  background: 'white',
                  border: '1px solid var(--borde)',
                  borderTopWidth: 0,
                  borderBottomLeftRadius: '8px',
                  borderBottomRightRadius: '8px',
                  maxHeight: '200px',
                  overflowY: 'auto',
                  zIndex: 1001,
                  boxShadow: '0 4px 12px rgba(0,0,0,0.1)'
                }}>
                  {deportistasFiltrados.map(j => (
                    <button
                      type="button"
                      key={j.rut_jugador}
                      onClick={() => {
                        setFormData(prev => ({ ...prev, rut_jugador: j.rut_jugador }));
                        setSearchTerm('');
                        setShowSearchResults(false);
                      }}
                      style={{
                        display: 'block',
                        width: '100%',
                        textAlign: 'left',
                        border: 'none',
                        fontFamily: 'inherit',
                        padding: '10px 12px',
                        borderBottom: '1px solid var(--gris-fondo)',
                        cursor: 'pointer',
                        transition: 'background 0.2s',
                        background: formData.rut_jugador === j.rut_jugador ? 'var(--gris-fondo)' : 'transparent'
                      }}
                      onMouseEnter={(e) => e.target.style.background = 'var(--gris-fondo)'}
                      onMouseLeave={(e) => e.target.style.background = formData.rut_jugador === j.rut_jugador ? 'var(--gris-fondo)' : 'transparent'}
                    >
                      <div style={{ fontWeight: '600', fontSize: '13px' }}>
                        {j.nombres} {j.apellido_paterno || ''}
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--gris-secundario)' }}>
                        {j.rut_jugador}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {formData.rut_jugador && (
              <div style={{
                marginTop: '8px',
                padding: '10px',
                background: 'var(--gris-fondo)',
                borderRadius: 'var(--radius-sm)',
                fontSize: '12px'
              }}>
                <div style={{ color: 'var(--gris-secundario)', marginBottom: '4px' }}>Deportista seleccionado:</div>
                <div style={{ fontWeight: '600', marginBottom: '4px' }}>
                  {jugadores.find(j => j.rut_jugador === formData.rut_jugador)?.nombres} ({formData.rut_jugador})
                </div>
                {apoderadoAsignado && (
                  <div style={{ fontSize: '11px', color: 'var(--azul-electrico)', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <ClipboardList size={12} />
                    {normalizarRutPago(apoderadoAsignado.rut) === normalizarRutPago(formData.rut_jugador)
                      ? 'Paga él mismo (deportista que se autogestiona)'
                      : `Paga: ${`${apoderadoAsignado.nombres || ''} ${apoderadoAsignado.apellido_paterno || ''}`.trim() || 'Sin nombre'}${apoderadoAsignado.correo ? ` (${apoderadoAsignado.correo})` : ''}`}
                  </div>
                )}
              </div>
            )}

            {opcionesExtra.length > 0 && (
              <div style={{ marginTop: '10px' }} role="group" aria-label="Pagar también en este registro">
                <div style={{ fontWeight: '600', fontSize: '13px', marginBottom: '6px' }}>¿Pagar o abonar también a otros de la familia? (marca todos o algunos)</div>
                {opcionesExtra.map((o) => {
                  const subtotal = itemsExtra.filter((item) => item.opcion.clave === o.clave).reduce((s, item) => s + montoExtra(item), 0);
                  const incluido = extrasIncluidos.includes(o.clave);
                  return (
                    <label key={o.clave} className="pf-condonar" style={{ marginBottom: '6px' }}>
                      <input
                        type="checkbox"
                        checked={incluido}
                        onChange={(e) => setExtrasIncluidos((prev) => (e.target.checked ? [...prev, o.clave] : prev.filter((c) => c !== o.clave)))}
                      />
                      <span>
                        <strong>{o.nombre}</strong>
                        <small>
                          {incluido && mesesSeleccionados.length > 0
                            ? `Mismos meses: $${subtotal.toLocaleString('es-CL')}${subtotal === 0 && !condonar ? ' (ya pagados)' : ''}`
                            : 'Se incluye en los meses que marques abajo y también en el abono o el monto pagado.'}
                        </small>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
          )}

          {/* Buscador Socio (modo "solo cuota de socio") */}
          {modoPago === 'socio' && (
          <div className="form-group">
            <label style={{ fontWeight: '600', fontSize: '13px' }}>Socio *</label>
            <div style={{ position: 'relative' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', position: 'relative' }}>
                <Search size={16} color="var(--gris-secundario)" strokeWidth={1.5} />
                <input
                  type="text"
                  placeholder="Busca por nombre o RUT..."
                  value={searchTermSocio}
                  onChange={(e) => setSearchTermSocio(e.target.value)}
                  onFocus={() => setShowSocioResults(true)}
                  style={{
                    width: '100%',
                    padding: '10px',
                    paddingLeft: '12px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--borde)',
                    fontSize: '13px',
                    boxSizing: 'border-box'
                  }}
                />
              </div>

              {showSocioResults && sociosFiltrados.length > 0 && (
                <div style={{
                  position: 'absolute',
                  top: '100%',
                  left: 0,
                  right: 0,
                  background: 'white',
                  border: '1px solid var(--borde)',
                  borderTopWidth: 0,
                  borderBottomLeftRadius: '8px',
                  borderBottomRightRadius: '8px',
                  maxHeight: '200px',
                  overflowY: 'auto',
                  zIndex: 1001,
                  boxShadow: '0 4px 12px rgba(0,0,0,0.1)'
                }}>
                  {sociosFiltrados.map(c => (
                    <button
                      type="button"
                      key={c.rut}
                      onClick={() => {
                        setRutCuentaSocio(c.rut);
                        setSearchTermSocio('');
                        setShowSocioResults(false);
                      }}
                      style={{
                        display: 'block',
                        width: '100%',
                        textAlign: 'left',
                        border: 'none',
                        fontFamily: 'inherit',
                        padding: '10px 12px',
                        borderBottom: '1px solid var(--gris-fondo)',
                        cursor: 'pointer',
                        background: rutCuentaSocio === c.rut ? 'var(--gris-fondo)' : 'transparent'
                      }}
                    >
                      <div style={{ fontWeight: '600', fontSize: '13px' }}>
                        {c.nombres} {c.apellido_paterno || ''}
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--gris-secundario)' }}>
                        {c.rut}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {rutCuentaSocio && (
              <div style={{
                marginTop: '8px',
                padding: '10px',
                background: 'var(--gris-fondo)',
                borderRadius: 'var(--radius-sm)',
                fontSize: '12px'
              }}>
                <div style={{ color: 'var(--gris-secundario)', marginBottom: '4px' }}>Socio seleccionado:</div>
                <div style={{ fontWeight: '600' }}>
                  {cuentasSocias.find(c => c.rut === rutCuentaSocio)?.nombres} ({rutCuentaSocio})
                </div>
              </div>
            )}
          </div>
          )}

          {/* Año y Meses */}
          {puedeContinuar && (
            <div className="form-group">
              <label style={{ fontWeight: '600', fontSize: '13px' }}>Período a pagar{pago?.id ? '' : ' *'}</label>
              {pago?.id && (
                <small className="pf-ayuda">Este pago es de {formData.meses_correspondientes || 'un mes sin indicar'}. Toca otro mes solo si quieres cambiarlo.</small>
              )}

              {/* Selector de año */}
              <div style={{ marginBottom: '10px' }}>
                <label style={{ fontSize: '12px', color: 'var(--gris-secundario)' }}>Año:</label>
                <select
                  value={anioSeleccionado}
                  onChange={(e) => {
                    setAnioSeleccionado(Number(e.target.value));
                    setMesesSeleccionados([]);
                  }}
                  style={{
                    width: '100%',
                    padding: '8px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--borde)',
                    fontSize: '13px',
                    marginTop: '4px'
                  }}
                >
                  {[...new Set([new Date().getFullYear() - 1, new Date().getFullYear(), new Date().getFullYear() + 1, anioSeleccionado])].sort((a, b) => a - b).map(año => (
                    <option key={año} value={año}>{año}</option>
                  ))}
                </select>
              </div>

              {/* Botones de meses — verde y bloqueado si ya está pagado, rojo si
                  está pendiente/moroso o es un mes futuro aún sin pagar (solo
                  esos dos casos se pueden seleccionar para registrar). */}
              <div>
                <label style={{ fontSize: '12px', color: 'var(--gris-secundario)', display: 'block', marginBottom: '6px' }}>Selecciona meses:</label>
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, 1fr)',
                  gap: '6px'
                }}>
                  {MESES_ABREV.map((mesAbrev, idx) => {
                    const resumenMes = estadoMeses.get(idx + 1);
                    const pagado = Boolean(resumenMes?.completo);
                    const parcial = Boolean(resumenMes?.parcial);
                    const seleccionado = mesesSeleccionados.includes(idx);
                    return (
                    <button
                      key={idx}
                      type="button"
                      disabled={pagado}
                      title={pagado ? 'Ya pagado — no se puede volver a registrar' : (parcial ? `Abonado $${resumenMes.abonado.toLocaleString('es-CL')}, faltan $${resumenMes.faltante.toLocaleString('es-CL')}` : undefined)}
                      onClick={() => {
                        if (pagado) return;
                        const yaSeleccionado = mesesSeleccionados.includes(idx);
                        // Al editar es un solo registro: tocar un mes lo cambia a ese mes, sin tocar el monto.
                        const nuevosMeses = pago?.id
                          ? [idx]
                          : yaSeleccionado
                            ? mesesSeleccionados.filter(m => m !== idx)
                            : [...mesesSeleccionados, idx].sort((a, b) => a - b);

                        setMesesSeleccionados(nuevosMeses);
                        if (pago?.id) return;

                        setMontosPorMes(prev => {
                          const siguiente = { ...prev };
                          if (yaSeleccionado) {
                            delete siguiente[idx];
                          } else {
                            // En modo socio, cada mes sugiere su propia cuota
                            // (la UTM varía mes a mes) en vez de repetir el
                            // mismo valorMensualidad para todos los meses.
                            siguiente[idx] = condonar ? 0 : montoSugeridoMes(idx + 1);
                          }
                          return siguiente;
                        });

                        if (nuevosMeses.length === 1) {
                          const soloMes = nuevosMeses[0];
                          const sugeridoMesSolo = condonar ? 0 : montoSugeridoMes(soloMes + 1);
                          setFormData(prev => ({
                            ...prev,
                            monto_total_pagado: soloMes === idx && !yaSeleccionado ? sugeridoMesSolo : (montosPorMes[soloMes] ?? sugeridoMesSolo)
                          }));
                        } else if (nuevosMeses.length === 0) {
                          setFormData(prev => ({ ...prev, monto_total_pagado: '' }));
                        }
                      }}
                      style={{
                        padding: '8px',
                        borderRadius: 'var(--radius-sm)',
                        border: pagado
                          ? '2px solid var(--verde-victoria)'
                          : seleccionado
                            ? '2px solid var(--azul-electrico)'
                            : '1px solid rgba(255,59,48,0.35)',
                        background: pagado
                          ? 'rgba(52,199,89,0.12)'
                          : seleccionado
                            ? 'rgba(0, 122, 255, 0.1)'
                            : 'rgba(255,59,48,0.05)',
                        color: pagado
                          ? 'var(--verde-victoria)'
                          : seleccionado
                            ? 'var(--azul-electrico)'
                            : 'var(--rojo-alerta)',
                        fontWeight: (seleccionado || pagado) ? '600' : '500',
                        fontSize: '12px',
                        cursor: pagado ? 'not-allowed' : 'pointer',
                        opacity: pagado ? 0.85 : 1,
                        display: 'flex',
                        flexDirection: parcial ? 'column' : 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: parcial ? '1px' : '4px',
                        transition: 'all 0.2s'
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        {pagado && <Check size={11} />}
                        {mesAbrev}
                      </span>
                      {parcial && (
                        <span style={{ fontSize: '10px', fontWeight: '800', color: '#B26A00' }}>
                          falta ${resumenMes.faltante.toLocaleString('es-CL')}
                        </span>
                      )}
                    </button>
                    );
                  })}
                </div>
              </div>

              {mesesSeleccionados.length > 0 && (
                <div style={{
                  marginTop: '8px',
                  padding: '8px',
                  background: 'var(--verde-victoria)',
                  borderRadius: 'var(--radius-sm)',
                  fontSize: '12px',
                  fontWeight: '600',
                  color: 'white',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px'
                }}>
                  <Check size={13} /> {mesesSeleccionados.length} mes{mesesSeleccionados.length > 1 ? 'es' : ''} seleccionado{mesesSeleccionados.length > 1 ? 's' : ''}
                </div>
              )}
            </div>
          )}

          {/* Concepto de pago con valor editable */}
          {puedeContinuar && (
            <div className="form-group">
              <label style={{ fontWeight: '600', fontSize: '13px' }}>Concepto de pago *</label>
              <select
                name="concepto_pago"
                value={formData.concepto_pago}
                onChange={handleChange}
                style={{
                  width: '100%',
                  padding: '10px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--borde)',
                  fontSize: '13px',
                  fontFamily: 'inherit',
                  marginBottom: '10px'
                }}
              >
                <option value="Mensualidad">Mensualidad</option>
                <option value="Mensualidad Socio">Mensualidad Socio</option>
                <option value="Matrícula">Matrícula</option>
              </select>

              {/* Valor editable — solo tiene sentido con UN mes seleccionado.
                  Con varios meses cada uno puede valer distinto (ej. cuota
                  socio real por mes, ver obtenerCuotaSocioSugeridaDelMes) y
                  el monto real de cada uno se edita más abajo en "Monto
                  pagado por mes"; mostrar acá un "valor unitario" único
                  invitaba a asumir que todos los meses valen lo mismo y a
                  pisarlos sin querer. */}
              {mesesSeleccionados.length <= 1 ? (() => {
                // Cuota vigente del mes elegido (o del mes actual), no la
                // valor_mensualidad antigua de la ficha: así cuadra con el resumen.
                const mesNum = mesesSeleccionados.length === 1 ? mesesSeleccionados[0] + 1 : (pago?.id && getMesNumeroDesdeTexto(formData.meses_correspondientes)) || new Date().getMonth() + 1;
                const resumenMes = estadoMeses.get(mesNum);
                const cuotaMes = resumenMes?.cuota ?? cuotaSugeridaDelMes(mesNum);
                return (
                  <div className="pf-cuota-mes">
                    <span>Cuota de {MESES[mesNum - 1]} {anioSeleccionado}</span>
                    <strong>${Number(cuotaMes || 0).toLocaleString('es-CL')}</strong>
                    {resumenMes?.parcial && (
                      <small>Ya abonado ${resumenMes.abonado.toLocaleString('es-CL')} · falta <b>${resumenMes.faltante.toLocaleString('es-CL')}</b></small>
                    )}
                  </div>
                );
              })() : (
                <div style={{
                  fontSize: '12px',
                  color: 'var(--gris-secundario)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px'
                }}>
                  <Pin size={12} />
                  Cada uno de los {mesesSeleccionados.length} meses puede valer distinto — ajusta el monto de cada uno en
                  "Monto pagado por mes" más abajo. Suma real: <strong style={{ color: 'var(--verde-victoria)' }}>${montoTotalMeses.toLocaleString()}</strong>
                </div>
              )}
            </div>
          )}

          {autoAprobar && !pago?.id && puedeContinuar && mesesSeleccionados.length > 0 && (
            <label className="pf-condonar">
              <input
                type="checkbox"
                checked={condonar}
                onChange={(e) => {
                  const activo = e.target.checked;
                  setCondonar(activo);
                  if (activo) {
                    setMontosPorMes(Object.fromEntries(mesesSeleccionados.map((idx) => [idx, 0])));
                    setFormData((prev) => ({ ...prev, monto_total_pagado: 0 }));
                  } else {
                    setMontosPorMes(Object.fromEntries(mesesSeleccionados.map((idx) => [idx, montoSugeridoMes(idx + 1)])));
                    if (mesesSeleccionados.length === 1) setFormData((prev) => ({ ...prev, monto_total_pagado: montoSugeridoMes(mesesSeleccionados[0] + 1) }));
                  }
                }}
              />
              <span>
                <strong>Condonar la deuda de {mesesSeleccionados.length === 1 ? 'este mes' : `estos ${mesesSeleccionados.length} meses`}</strong>
                <small>El club perdona lo adeudado: queda al día, con monto $0 y nota “Deuda condonada”.</small>
              </span>
            </label>
          )}

          {/* Monto pagado — un solo campo si es un mes, uno por mes si son varios
              (cada mes seleccionado queda como su propio registro al guardar,
              con su propio monto — ver handleSubmit). */}
          {usaModosRegistro && puedeContinuar && (
            <div className="form-group pf-modos">
              <div className="segment-control" role="radiogroup" aria-label="Cómo registrar el pago">
                <button type="button" role="radio" aria-checked={modoRegistro === 'completo'} className={`segment-btn ${modoRegistro === 'completo' ? 'active' : ''}`} onClick={() => setModoRegistro('completo')}>
                  Registrar pago
                </button>
                <button type="button" role="radio" aria-checked={modoRegistro === 'monto'} className={`segment-btn ${modoRegistro === 'monto' ? 'active' : ''}`} onClick={() => setModoRegistro('monto')}>
                  Registrar monto pagado
                </button>
              </div>
              {modoRegistro === 'completo' && (
                <div className="abono-extra mb-10">
                  <label htmlFor="pf-abono-extra"><strong>Agregar un abono</strong> <span>(opcional, a otros meses)</span></label>
                  <input id="pf-abono-extra" type="number" min="0" step="1" inputMode="numeric" className="form-input" value={abonoExtra} onChange={(e) => setAbonoExtra(e.target.value)} placeholder="Ej: 15000" />
                  {abonoExtraNum > 0 && (
                    <div className="segment-control" role="radiogroup" aria-label="Hacia dónde va el abono">
                      <button type="button" role="radio" aria-checked={sentidoAbonoExtra === 'adeudado'} className={`segment-btn ${sentidoAbonoExtra === 'adeudado' ? 'active' : ''}`} onClick={() => setSentidoAbonoExtra('adeudado')}>Meses anteriores</button>
                      <button type="button" role="radio" aria-checked={sentidoAbonoExtra === 'proximo'} className={`segment-btn ${sentidoAbonoExtra === 'proximo' ? 'active' : ''}`} onClick={() => setSentidoAbonoExtra('proximo')}>Próximos meses</button>
                    </div>
                  )}
                  {abonoExtraNum > 0 && repartoAbonoExtra.length === 0 && (
                    <small className="pf-ayuda">No hay meses disponibles para ese abono.</small>
                  )}
                </div>
              )}
              {modoRegistro === 'monto' && (
                <label className="pf-monto-total">
                  Monto pagado ($)
                  <input type="number" min="1" step="1" className="form-input" value={montoPagadoTotal} onChange={(e) => setMontoPagadoTotal(e.target.value)} placeholder="Ej: 45000" aria-label="Monto pagado" />
                </label>
              )}
              <ul className="pf-reparto">
                {ordenMeses.map((idx) => {
                  const cuota = montoSugeridoMes(idx + 1);
                  const monto = montoSegunModo(idx);
                  return (
                    <li key={idx}>
                      <span>{MESES[idx]} {anioSeleccionado}</span>
                      <span>{monto > 0 ? `$${monto.toLocaleString('es-CL')}` : '—'}{monto > 0 && monto < cuota ? ` (faltan $${(cuota - monto).toLocaleString('es-CL')})` : ''}</span>
                    </li>
                  );
                })}
                {itemsExtra.map((item) => {
                  const monto = montoExtra(item);
                  return (
                    <li key={item.clave}>
                      <span>{MESES[item.idx]} · {item.opcion.nombre}</span>
                      <span>{monto > 0 ? `$${monto.toLocaleString('es-CL')}` : '—'}{monto > 0 && monto < item.faltante ? ` (faltan $${(item.faltante - monto).toLocaleString('es-CL')})` : ''}</span>
                    </li>
                  );
                })}
                {repartoAbonoExtra.map(({ clave, monto }) => {
                  const item = [...itemsAbonoExtra, ...itemsSaldo].find((i) => i.clave === clave);
                  return (
                    <li key={clave}>
                      <span>{MESES[item.idx]} {item.anio || anioSeleccionado}{item.opcion ? ` · ${item.opcion.nombre}` : ''}{monto < item.faltante ? ' · abono' : ''}</span>
                      <span>${monto.toLocaleString('es-CL')}{monto < item.faltante ? ` (faltan $${(item.faltante - monto).toLocaleString('es-CL')})` : ''}</span>
                    </li>
                  );
                })}
                <li className="pf-reparto-total"><span>Total</span><span>${totalSegunModo.toLocaleString('es-CL')}</span></li>
              </ul>
              <small className="pf-ayuda">
                {modoRegistro === 'completo'
                  ? 'Cada mes queda pagado con su cuota (o con lo que le faltaba, si tenía abonos).'
                  : 'El monto completa los meses en orden, del más antiguo al más nuevo; lo que sobre pasa al mes siguiente (y al año siguiente después de diciembre); el último queda como abono parcial. No hace falta marcar meses.'}
              </small>
            </div>
          )}

          {!usaModosRegistro && puedeContinuar && mesesSeleccionados.length === 1 && (
            <div className="form-group">
              <label style={{ fontWeight: '600', fontSize: '13px' }}>Monto pagado ($) *</label>
              <input
                type="number"
                name="monto_total_pagado"
                value={formData.monto_total_pagado}
                onChange={(e) => { handleChange(e); actualizarMontoMes(mesesSeleccionados[0], e.target.value); }}
                placeholder="0"
                required
                min="0"
                step="1"
                style={{
                  width: '100%',
                  padding: '10px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--borde)',
                  fontSize: '13px',
                  boxSizing: 'border-box',
                  marginBottom: '10px',
                  fontWeight: '600',
                  color: 'var(--verde-victoria)'
                }}
              />
              <div style={{
                fontSize: '11px',
                color: 'var(--gris-secundario)',
                display: 'flex',
                alignItems: 'center',
                gap: '4px'
              }}>
                <Lightbulb size={12} /> Sugerencia: ${montoSugeridoMes(mesesSeleccionados[0] + 1).toLocaleString('es-CL')}
              </div>
            </div>
          )}

          {!usaModosRegistro && !condonar && puedeContinuar && mesesSeleccionados.length > 1 && (
            <div className="form-group">
              <label style={{ fontWeight: '600', fontSize: '13px' }}>Monto pagado por mes ($) *</label>
              <div style={{
                fontSize: '11px',
                color: 'var(--gris-secundario)',
                marginBottom: '8px',
                display: 'flex',
                alignItems: 'center',
                gap: '4px'
              }}>
                <Lightbulb size={12} /> Ajusta el monto de cada mes si no todos se pagan igual (ej. un mes parcial o $0).
              </div>
              <div style={{
                padding: '10px',
                background: 'var(--gris-fondo)',
                borderRadius: 'var(--radius-sm)',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px'
              }}>
                {mesesSeleccionados.map((idx) => (
                  <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div style={{ width: '90px', fontSize: '13px', fontWeight: '600' }}>
                      {MESES[idx]} {anioSeleccionado}
                    </div>
                    <input
                      type="number"
                      value={montosPorMes[idx] ?? ''}
                      onChange={(e) => actualizarMontoMes(idx, e.target.value)}
                      placeholder="0"
                      required
                      min="0"
                      step="1"
                      style={{
                        flex: 1,
                        padding: '8px 10px',
                        borderRadius: 'var(--radius-sm)',
                        border: '1px solid var(--borde)',
                        fontSize: '13px',
                        boxSizing: 'border-box',
                        fontWeight: '600',
                        color: 'var(--verde-victoria)'
                      }}
                    />
                  </div>
                ))}
                <div style={{
                  marginTop: '4px',
                  paddingTop: '8px',
                  borderTop: '2px solid var(--borde)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontWeight: '600',
                  fontSize: '13px'
                }}>
                  <div>Total ({mesesSeleccionados.length} meses):</div>
                  <div style={{ color: 'var(--verde-victoria)' }}>${montoTotalMeses.toLocaleString()}</div>
                </div>
              </div>
            </div>
          )}

          {/* Monto simple si no hay deportista/socio o meses seleccionados */}
          {/* Con los modos de registro el monto ya se ingresa arriba (este campo obligatorio bloqueaba "Registrar monto pagado" sin meses). */}
          {(!puedeContinuar || mesesSeleccionados.length === 0) && !(usaModosRegistro && puedeContinuar) && (
            <div className="form-group">
              <label style={{ fontWeight: '600', fontSize: '13px' }}>Monto pagado ($) *</label>
              <input
                type="number"
                name="monto_total_pagado"
                value={formData.monto_total_pagado}
                onChange={handleChange}
                placeholder="0"
                required
                min="0"
                step="1"
                style={{
                  width: '100%',
                  padding: '10px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--borde)',
                  fontSize: '13px',
                  boxSizing: 'border-box'
                }}
              />
            </div>
          )}

          {/* Upload comprobante */}
          <div className="form-group">
            <label style={{ fontWeight: '600', fontSize: '13px' }}>Comprobante (imagen o PDF)</label>
            <div style={{
              border: '2px dashed var(--borde)',
              borderRadius: 'var(--radius-sm)',
              padding: '16px',
              textAlign: 'center',
              cursor: 'pointer',
              transition: 'all 0.2s',
              background: archivo ? 'rgba(0,122,255,0.05)' : 'transparent'
            }}>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,application/pdf"
                onChange={handleArchivoChange}
                style={{ display: 'none' }}
                id="archivo-input"
              />
              <label htmlFor="archivo-input" style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
                <Upload size={20} color="var(--gris-secundario)" strokeWidth={1.5} />
                <span style={{ fontSize: '12px', fontWeight: '600' }}>
                  {archivo ? archivo.name : 'Toca para elegir una foto o PDF'}
                </span>
              </label>
            </div>
            {formData.comprobante_url && !archivo && (
              <p style={{ fontSize: '11px', color: 'var(--verde-victoria)', marginTop: '6px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                <Check size={12} /> Comprobante ya cargado
              </p>
            )}
          </div>

          {/* Notas */}
          <div className="form-group">
            <label style={{ fontWeight: '600', fontSize: '13px' }}>Notas</label>
            <textarea
              name="notas_tesoreria"
              value={formData.notas_tesoreria}
              onChange={handleChange}
              placeholder="Notas adicionales..."
              rows="3"
              style={{
                width: '100%',
                padding: '10px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--borde)',
                fontSize: '13px',
                boxSizing: 'border-box',
                fontFamily: 'inherit'
              }}
            />
          </div>

          {/* Botones */}
          <div style={{ display: 'flex', gap: '10px', marginTop: '16px' }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                flex: 1,
                padding: '12px',
                background: 'var(--gris-fondo)',
                border: '1px solid var(--borde)',
                borderRadius: 'var(--radius-sm)',
                cursor: 'pointer',
                fontWeight: '600',
                fontSize: '13px'
              }}
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={cargando}
              style={{
                flex: 1,
                padding: '12px',
                background: cargando ? 'var(--gris-deshabilitado)' : 'var(--azul-electrico)',
                color: 'white',
                border: 'none',
                borderRadius: 'var(--radius-sm)',
                cursor: cargando ? 'not-allowed' : 'pointer',
                fontWeight: '600',
                fontSize: '13px',
                opacity: cargando ? 0.6 : 1
              }}
            >
              {cargando ? 'Guardando...' : (!pago?.id && autoAprobar) ? 'Registrar y Confirmar' : 'Guardar Pago'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}
