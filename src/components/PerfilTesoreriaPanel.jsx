import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Award, Camera, Check, ChevronDown, ChevronUp, Clock, FileText, LayoutGrid, List, Plus, Search, Upload, User, Wallet, X } from 'lucide-react';
import { armarCertificado, generarPdfCertificado } from '../utils/certificadoPagos';
import { calcularCuotaDeportistasFamilia, noDebeMensualidad, obtenerCuotaJugador } from '../utils/beca';
import { showToast } from '../utils/toast';
import * as api from '../api/client';
import LogoAvatar from './LogoAvatar';
import CuentaTransferencia from './CuentaTransferencia';
import RevisionPago from './RevisionPago';
import { CUENTA_DEPORTISTAS, CUENTA_SOCIOS } from '../legal/cuentasBancarias';
import { CertificadosFamilia } from './Certificados';
import { normalizarRol } from '../security/accessControl';
import { partesFechaCalendario } from '../utils/fechas';
import { asignarAbonoEnOrden, esPagoMatricula, resumirAbonosMes } from '../utils/abonosMes';
import { ANIO_COBRO, claveMesAnio, limiteMesDeudaDe, primerMesMensualidad, resumenMatricula } from '../utils/anioCobro';
import { estaActivo } from '../utils/estadoActivo';

// Pago de cuota de socio (concepto "Mensualidad Socio"); todo lo demás es
// mensualidad de deportista. Mismo criterio que App.jsx y SuperAdminPanel.
const esPagoCuotaSocio = (pago = {}) => String(pago.concepto_pago || '').trim().toLowerCase().startsWith('mensualidad socio');

// Estado visual de un mes en la grilla de pagos (a partir de lo ABONADO vs
// la cuota del mes, ver utils/abonosMes.js). 'en-revision' = hay un
// comprobante enviado que Tesorería aún no valida: antes se pintaba igual
// que un mes impago ('pendiente'), así la familia no veía que ya lo había
// informado y podía pagarlo dos veces. Un comprobante rechazado vuelve a
// 'pendiente' (hay que pagarlo de nuevo).
const resolverEstadoMes = ({ resumen, sinCargo, mesNumero, inicioCobro, limiteMesDeuda }) => {
  if (resumen.completo) return 'pagado';
  if (sinCargo && mesNumero <= limiteMesDeuda) return 'pagado';
  if (mesNumero < inicioCobro) return 'futuro-preingreso';
  if (resumen.hayRevision) return 'en-revision';
  // Abonado pero sin completar la cuota: muestra cuánto falta y se puede
  // seleccionar para pagar solo el saldo.
  if (resumen.parcial) return 'parcial';
  if (mesNumero > limiteMesDeuda) return 'futuro-calendario';
  return 'pendiente';
};

const NOMBRES_MESES_COMPLETOS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const TEXTO_ESTADO_MES = {
  pagado: 'pagado',
  'en-revision': 'comprobante en revisión',
  pendiente: 'por pagar',
  parcial: 'abono parcial',
  'futuro-calendario': 'próximo',
  'futuro-preingreso': 'anterior a la fecha de ingreso',
};

// Casilla de un mes. Además del color: ícono (✓ pagado, reloj en revisión)
// para quien no distingue colores o ve la pantalla al sol, marca del mes
// actual y etiqueta accesible ("Marzo: por pagar").
function MesBox({ mesNumero, nombre, estado, seleccionado, esActual, onClick, faltante = 0 }) {
  const Icono = estado === 'pagado' ? Check : (estado === 'en-revision' ? Clock : null);
  const textoEstado = esActual && estado === 'futuro-calendario' ? 'en curso, por pagar' : (TEXTO_ESTADO_MES[estado] || estado);
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={seleccionado}
      aria-label={`${NOMBRES_MESES_COMPLETOS[mesNumero - 1]}: ${textoEstado}${estado === 'parcial' ? `, faltan $${Number(faltante).toLocaleString('es-CL')}` : ''}${esActual ? ' (mes actual)' : ''}${seleccionado ? ', seleccionado' : ''}`}
      className={`mes-box mes-${estado} ${seleccionado ? 'seleccionado' : ''} ${esActual ? 'mes-actual' : ''}`}
      style={{ cursor: (estado === 'pagado' || estado === 'futuro-preingreso' || estado === 'en-revision') ? 'not-allowed' : 'pointer' }}
    >
      {esActual && <span className="mes-actual-marca" aria-hidden="true">Hoy</span>}
      <span className="mes-box-nombre">{nombre}</span>
      {Icono && <Icono size={14} strokeWidth={3} className="mes-box-icono" aria-hidden="true" />}
      {seleccionado && !Icono && <Check size={14} strokeWidth={3} className="mes-box-icono" aria-hidden="true" />}
      {estado === 'parcial' && (
        <span className="mes-box-faltante" aria-hidden="true"><span>falta</span><span>${Number(faltante).toLocaleString('es-CL')}</span></span>
      )}
    </button>
  );
}

// "Este mes": cuánto se ha abonado de la cuota del mes en curso y cuánto falta.
function ResumenMesActual({ nombreMes, resumen }) {
  if (!resumen || resumen.estado === 'futuro-preingreso') return null;
  if (resumen.estado === 'pagado') {
    return <p className="resumen-mes-actual resumen-mes-actual-completo"><Check size={14} strokeWidth={3} aria-hidden="true" /> {nombreMes}: pagado</p>;
  }
  const porcentaje = resumen.cuota > 0 ? Math.min(100, Math.round((resumen.abonado / resumen.cuota) * 100)) : 0;
  return (
    <div className="resumen-mes-actual" role="status">
      <div className="resumen-mes-actual-fila">
        <span>{nombreMes}: abonado <strong>${resumen.abonado.toLocaleString('es-CL')}</strong> de ${resumen.cuota.toLocaleString('es-CL')}</span>
        <strong className="resumen-mes-actual-falta">Faltan ${resumen.faltante.toLocaleString('es-CL')}</strong>
      </div>
      <div className="resumen-mes-actual-barra" aria-hidden="true"><span style={{ width: `${porcentaje}%` }} /></div>
      {resumen.enRevision > 0 && (
        <small>En revisión: ${resumen.enRevision.toLocaleString('es-CL')} (se descuenta cuando Tesorería lo apruebe)</small>
      )}
    </div>
  );
}

function PerfilTesoreriaPanel({
  pupiloActivo,
  setPupiloActivo,
  rolUsuario,
  pupilosDisponibles,
  cuentasAdmin,
  cuentaPropia = null,
  pagosMensualidadesAdmin,
  morososAdmin,
  sociosMorosos,
  mesesSeleccionados,
  setMesesSeleccionados,
  setTipoPago,
  montoAbono,
  setMontoAbono,
  comprobanteSubido,
  setComprobanteSubido,
  setPagosPendientesAdmin,
  // Recarga los pagos del servidor tras enviar (la grilla y "Pagar todo" se calculan con ellos).
  onPagosEnviados,
  pagoViewMode,
  setPageViewMode,
  onIrAPagoManual,
  onIrABecas,
  // Opcional (Tesorería admin): cuenta elegida desde la lista "Por cobrar".
  // Si se pasa el setter, la cuenta activa queda controlada por el padre.
  cuentaActivaAdmin,
  setCuentaActivaAdmin,
  // Meses de cuota socio a dejar marcados al abrir (desde el Muro).
  mesesSocioIniciales = [],
  utmVigente,
  utmHistorico,
  utmAnterior = {},
  matriculasIniciales = [],
}) {
  const [mostrarDetalleCuotaSocio, setMostrarDetalleCuotaSocio] = useState(false);
  const checkoutRef = useRef(null);
  const [subiendoComprobante, setSubiendoComprobante] = useState(false);
  const [errorComprobante, setErrorComprobante] = useState('');
  // Revisión antes de enviar: comprobantes elegidos por cuenta bancaria
  // ({ deportistas: File[], socios: File[] }), que se suben recién al enviar.
  const [revisionAbierta, setRevisionAbierta] = useState(false);
  const [comprobantesPorCuenta, setComprobantesPorCuenta] = useState({});
  const [cuentasSinComprobante, setCuentasSinComprobante] = useState([]);
  // Lo que se informó en el último envío, para "Pago en revisión".
  const [resumenEnvio, setResumenEnvio] = useState(null);
  // Abono extra (opcional): a qué cuotas va (todas salvo las desmarcadas) y si completa lo adeudado o adelanta meses.
  const [abonoExcluidos, setAbonoExcluidos] = useState([]);
  const [sentidoAbono, setSentidoAbono] = useState('adeudado');
  const [busquedaCuenta, setBusquedaCuenta] = useState('');
  // Cuenta seleccionada directo (sin pasar por un jugador) — necesario para
  // poder revisar la Tesorería de un socio que no tiene ningún deportista
  // asociado, caso que "cuentaActual" antes no contemplaba en absoluto.
  const [cuentaSocioActivaLocal, setCuentaSocioActivaLocal] = useState(null);
  const cuentaControlada = typeof setCuentaActivaAdmin === 'function';
  const cuentaSocioActiva = cuentaControlada ? (cuentaActivaAdmin || null) : cuentaSocioActivaLocal;
  const setCuentaSocioActiva = cuentaControlada ? setCuentaActivaAdmin : setCuentaSocioActivaLocal;
  // mesesSeleccionados (prop, { [rutPupilo]: number[] }) representa la
  // grilla de Mensualidad Deportista, con selección independiente por
  // pupilo; la de Cuota Socio es independiente para que el socio/apoderado
  // pueda pagar solo una, solo la otra, o ambas.
  const [mesesSocioSeleccionados, setMesesSocioSeleccionados] = useState(() => mesesSocioIniciales);
  // Matrícula del año (desde 2027): ruts de los deportistas cuya matrícula se paga ahora.
  const [matriculasSeleccionadas, setMatriculasSeleccionadas] = useState(() => matriculasIniciales);
  // Cuota de socio de las otras cuentas de la familia vinculada: { [rut]: number[] }.
  const [mesesOtrosSocios, setMesesOtrosSocios] = useState({});
  // Año que la familia eligió pagar (null = el más antiguo con deuda).
  const [anioElegido, setAnioElegido] = useState(null);

  const esVistaAdmin = rolUsuario === 'admin' || rolUsuario === 'super_admin';
  // La familia ve primero su estado (al día / debe) y abre el detalle con un toque.
  // Abierto de entrada si es Tesorería, si viene del Muro con meses ya marcados
  // o si hay un comprobante recién enviado.
  const [contableAbierto, setContableAbierto] = useState(() => esVistaAdmin
    || mesesSocioIniciales.length > 0
    || Object.values(mesesSeleccionados || {}).some((m) => m?.length > 0)
    || Boolean(comprobanteSubido));
  const [certificadosAbierto, setCertificadosAbierto] = useState(false);

  const normalizarTextoBusqueda = (texto = '') => String(texto || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const normalizarRutCuenta = (rut = '') => String(rut || '').replace(/\./g, '').replace(/-/g, '').trim().toUpperCase();

  const resultadosBusqueda = useMemo(() => {
    const termino = normalizarTextoBusqueda(busquedaCuenta);
    if (!esVistaAdmin || termino.length < 2) return [];

    const cuentasPorCorreo = new Map(
      (Array.isArray(cuentasAdmin) ? cuentasAdmin : []).map((c) => [String(c.correo || '').trim().toLowerCase(), c])
    );

    const resultadosJugador = (Array.isArray(pupilosDisponibles) ? pupilosDisponibles : [])
      .filter((j) => {
        const cuenta = cuentasPorCorreo.get(String(j.correo_apoderado || '').trim().toLowerCase());
        const camposTexto = [
          j.nombre,
          j.rut,
          cuenta?.nombres,
          cuenta?.apellido_paterno,
          cuenta?.correo,
          cuenta?.rut,
        ].map(normalizarTextoBusqueda).join(' ');
        return camposTexto.includes(termino);
      })
      .slice(0, 20)
      .map((j) => ({
        tipo: 'jugador',
        jugador: j,
        cuenta: cuentasPorCorreo.get(String(j.correo_apoderado || '').trim().toLowerCase()) || null,
      }));

    // Socios sin ningún deportista asociado son invisibles en pupilosDisponibles
    // (no hay ningún jugador desde el cual encontrarlos) — se buscan directo en
    // cuentasAdmin, excluyendo las que ya aparecen vía un resultado-jugador de
    // arriba para no duplicar la misma familia dos veces.
    const rutsCuentaYaEncontrados = new Set(
      resultadosJugador.map((r) => normalizarRutCuenta(r.cuenta?.rut || '')).filter(Boolean)
    );
    const resultadosCuenta = (Array.isArray(cuentasAdmin) ? cuentasAdmin : [])
      .filter((c) => c.es_socio && !rutsCuentaYaEncontrados.has(normalizarRutCuenta(c.rut || '')))
      .filter((c) => {
        const camposTexto = [c.nombres, c.apellido_paterno, c.rut, c.correo].map(normalizarTextoBusqueda).join(' ');
        return camposTexto.includes(termino);
      })
      .slice(0, 10)
      .map((c) => ({ tipo: 'cuenta', cuenta: c }));

    return [...resultadosJugador, ...resultadosCuenta];
  }, [busquedaCuenta, esVistaAdmin, cuentasAdmin, pupilosDisponibles]);

  const seleccionarResultadoBusqueda = (resultado) => {
    if (resultado.tipo === 'cuenta') {
      setCuentaSocioActiva(resultado.cuenta);
      if (typeof setPupiloActivo === 'function') setPupiloActivo(null);
    } else {
      setCuentaSocioActiva(null);
      if (typeof setPupiloActivo === 'function') setPupiloActivo(resultado.jugador);
    }
    setBusquedaCuenta('');
  };

  const mesesBase = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
  // cuentaSocioActiva gana siempre que exista: es una selección explícita de
  // un socio sin deportistas (ver seleccionarResultadoBusqueda). Si no, se
  // deriva del pupilo activo como antes.
  // Para una familia (no admin), cuentasAdmin viene vacío (GET /api/cuentas
  // es solo admin): antes cuentaActual quedaba null, la app no sabía que la
  // persona era socia y NO mostraba su grilla de cuota de socio ni su deuda.
  // Ahora usa su propia cuenta (GET /api/cuentas/:id, autoservicio).
  const cuentaActual = cuentaSocioActiva || (!esVistaAdmin && cuentaPropia) || (Array.isArray(cuentasAdmin)
    ? cuentasAdmin.find((cuenta) => {
      const rutCuenta = normalizarRutCuenta(cuenta.rut || '');
      const rutApoderado = normalizarRutCuenta(pupiloActivo?.rut_apoderado || '');
      if (rutCuenta && rutApoderado && rutCuenta === rutApoderado) return true;

      const correoCuenta = String(cuenta.correo || '').trim().toLowerCase();
      const correoApoderado = String(pupiloActivo?.correo_apoderado || '').trim().toLowerCase();
      return Boolean(correoCuenta && correoApoderado && correoCuenta === correoApoderado);
    }) || null
    : null);
  // Familia vinculada (cuentas.grupo_familiar, ej. ambos padres socios): sus
  // pupilos y su cuota de socio se ven y pagan aquí mismo, en un solo envío.
  const grupoFamiliar = String(cuentaActual?.grupo_familiar || '').trim();
  const familiaVinculada = esVistaAdmin
    ? (grupoFamiliar ? (cuentasAdmin || []).filter((c) => String(c.grupo_familiar || '').trim() === grupoFamiliar
      && normalizarRutCuenta(c.rut) !== normalizarRutCuenta(cuentaActual?.rut) && estaActivo(c)) : [])
    : (Array.isArray(cuentaActual?.familia_vinculada) ? cuentaActual.familia_vinculada : []);
  const otrosSocios = familiaVinculada.filter((c) => c.es_socio);
  // Admin: al revisar una cuenta se ven TODOS sus pupilos (antes solo el
  // deportista buscado: una socia con 2 hijos solo mostraba a uno). El
  // vínculo es el mismo del backend: rut o correo del apoderado, o la cuenta
  // propia del deportista que se autogestiona.
  const pupilosDeCuentaAdmin = (esVistaAdmin && cuentaActual && Array.isArray(pupilosDisponibles))
    ? pupilosDisponibles.filter((p) => [cuentaActual, ...familiaVinculada].some((c) => {
      const rutCuenta = normalizarRutCuenta(c.rut || '');
      const correoCuenta = String(c.correo || '').trim().toLowerCase();
      if (!rutCuenta) return false;
      if (normalizarRutCuenta(p.rut_apoderado || '') === rutCuenta) return true;
      if (normalizarRutCuenta(p.rut || '') === rutCuenta) return true;
      return Boolean(correoCuenta && String(p.correo_apoderado || '').trim().toLowerCase() === correoCuenta);
    }))
    : [];
  const pupilosActivos = esVistaAdmin
    ? (pupilosDeCuentaAdmin.length > 0 ? pupilosDeCuentaAdmin : (pupiloActivo ? [pupiloActivo] : []))
    : (Array.isArray(pupilosDisponibles) && pupilosDisponibles.length > 0
      ? pupilosDisponibles
      : (pupiloActivo ? [pupiloActivo] : []));
  const rutPupiloActivo = pupiloActivo?.rut || pupilosActivos[0]?.rut;
  const normalizarRutComparacion = (rut = '') => String(rut || '').replace(/\./g, '').replace(/-/g, '').trim().toUpperCase();
  const rutPupiloActivoNormalizado = normalizarRutComparacion(rutPupiloActivo);
  const rutCuentaNormalizado = normalizarRutComparacion(cuentaActual?.rut || '');
  const esPagoInvalidoLegacy = (pago = {}) => {
    const monto = Number(pago.monto_total_pagado || 0);
    const meses = String(pago.meses_correspondientes || '').trim();
    const notas = String(pago.notas_tesoreria || '').toLowerCase();
    const sinMes = /^sinmes\b/i.test(meses);
    const correccionLegacy = notas.includes('correccion requerida');
    return (monto <= 0 && sinMes) || (monto <= 0 && correccionLegacy);
  };
  const titular = cuentaActual
    ? `${cuentaActual.nombres || ''} ${cuentaActual.apellido_paterno || ''}`.trim()
    : (pupiloActivo?.nombre || pupilosActivos[0]?.nombre || 'Cuenta principal');
  // normalizarRol colapsa 'socio-apoderado' (guión) a 'socio_apoderado' —
  // antes esta comparación solo miraba la forma con guión bajo, así que una
  // cuenta guardada con guión no disparaba el reparto de cuota socio+hijos.
  const perfilPrincipal = normalizarRol(cuentaActual?.perfil_principal || cuentaActual?.rol || '');
  // es_socio manda (el admin puede quitarlo); el perfil solo si la cuenta no trae el dato.
  const esSocio = typeof cuentaActual?.es_socio === 'boolean' ? cuentaActual.es_socio : ['socio', 'socio_apoderado', 'directiva'].includes(perfilPrincipal);

  // Año que se muestra y se paga: por defecto el más antiguo con deuda, pero
  // si hay deuda de años anteriores se puede elegir cualquiera (Deuda 2026 /
  // año en curso) y pagar sus meses.
  const deudasFamilia = [
    ...pupilosActivos.map((p) => (morososAdmin || []).find((m) => normalizarRutComparacion(m?.rut || '') === normalizarRutComparacion(p.rut))),
    esSocio ? (sociosMorosos || []).find((m) => normalizarRutComparacion(m?.rut || '') === rutCuentaNormalizado) : null,
  ].filter(Boolean);
  const aniosConDeudaAnterior = deudasFamilia.flatMap((m) => (m.deudaAnterior || []).map((d) => d.anio));
  const anioPorDefecto = aniosConDeudaAnterior.length ? Math.min(...aniosConDeudaAnterior) : ANIO_COBRO;
  const anioObjetivo = anioElegido && (anioElegido === ANIO_COBRO || aniosConDeudaAnterior.includes(anioElegido)) ? anioElegido : anioPorDefecto;
  const hayDeudaAnioAnterior = aniosConDeudaAnterior.length > 0;
  // Lo pendiente del año en curso mientras se paga el anterior (solo informativo).
  const montoAnioEnCurso = deudasFamilia.reduce((suma, m) => (
    suma + Math.max(0, Number(m.montoDeuda || 0) - (m.deudaAnterior || []).reduce((s, d) => s + d.monto, 0))
  ), 0);
  const utmDelAnio = anioObjetivo === ANIO_COBRO ? utmHistorico : utmAnterior;
  // "Deuda 2026" arriba y el año en curso abajo.
  const resumenAnios = [
    ...[...new Set(aniosConDeudaAnterior)].sort((a, b) => a - b).map((anio) => ({
      anio,
      monto: deudasFamilia.reduce((s, m) => s + (m.deudaAnterior || []).filter((d) => d.anio === anio).reduce((t, d) => t + d.monto, 0), 0),
    })),
    { anio: ANIO_COBRO, monto: montoAnioEnCurso },
  ];

  // Sin pupilo (socio revisado directo, sin deportistas) la deuda no vive en
  // morososAdmin (deuda de jugadores) sino en sociosMorosos (deuda de cuota
  // de socio), buscada por el rut de la cuenta en vez del rut del pupilo.
  // Deuda de deportista y deuda de cuota de socio son controles
  // INDEPENDIENTES (un socio+apoderado debe ambas por separado). Antes se
  // mostraba solo una: la del pupilo si había pupilo, o la de socio si no.
  const morosoDeportista = rutPupiloActivoNormalizado
    ? (morososAdmin || []).find((m) => normalizarRutComparacion(m?.rut || '') === rutPupiloActivoNormalizado) || null
    : null;
  const morosoSocio = esSocio && rutCuentaNormalizado
    ? (sociosMorosos || []).find((s) => normalizarRutComparacion(s?.rut || '') === rutCuentaNormalizado) || null
    : null;
  const morosoActivo = (morosoDeportista || morosoSocio)
    ? {
      mesesDeuda: Number(morosoDeportista?.mesesDeuda || 0) + Number(morosoSocio?.mesesDeuda || 0),
      montoDeuda: Number(morosoDeportista?.montoDeuda || 0) + Number(morosoSocio?.montoDeuda || 0),
    }
    : null;
  const mesesAtraso = Number(morosoActivo?.mesesDeuda || 0);
  // morosoActivo.montoDeuda ya suma la cuota REAL de cada mes (0,3 UTM del corte de ese mes en el caso socio).
  const montoDeudaTotal = Number(morosoActivo?.montoDeuda || 0);

  const getMesNumero = (texto = '') => {
    const token = String(texto || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .slice(0, 3);
    const idx = mesesBase.findIndex((m) => m.toLowerCase() === token);
    return idx >= 0 ? idx + 1 : null;
  };

  const getAnioIngreso = (pupilo = {}) => {
    const candidatos = [
      pupilo?.anio_ingreso,
      pupilo?.año_ingreso,
    ];
    for (const valor of candidatos) {
      const num = Number(valor);
      if (Number.isFinite(num) && num >= 2000 && num <= 2100) return num;
    }

    const fechaIngreso = String(pupilo?.fecha_ingreso || '').trim();
    const matchFecha = fechaIngreso.match(/(20\d{2})/);
    if (matchFecha) return Number(matchFecha[1]);

    // Regla de negocio: sin mes/año configurados => enero 2026.
    return anioObjetivo;
  };

  // Si el admin fijó mes_inicio_cobro a mano, es su criterio final y se
  // respeta tal cual. Si no, se deriva de fecha_ingreso cobrando DESDE el mes
  // de ingreso (regla confirmada por el club 2026-11-05 — ej. ingresó en
  // marzo, se cobra marzo). Antes aquí y en el backend se cobraba desde el
  // mes siguiente, mientras el resumen de deuda/morosos (App.jsx) cobraba el
  // mes de ingreso: la familia quedaba morosa de un mes que la grilla no le
  // dejaba pagar. Debe coincidir con getMesIngreso (App.jsx) y
  // obtenerPrimerMesCobrableJugador (backend/server.js).
  const obtenerInicioCobro = (pupilo = {}) => {
    const anioIngreso = getAnioIngreso(pupilo);
    const mesDesdeCampo = getMesNumero(pupilo.mes_inicio_cobro || '');

    if (mesDesdeCampo) {
      if (anioIngreso > anioObjetivo) return 13;
      if (anioIngreso < anioObjetivo) return 1;
      return mesDesdeCampo;
    }

    const partes = partesFechaCalendario(pupilo?.fecha_ingreso);
    if (partes) {
      if (partes.anio > anioObjetivo) return 13;
      if (partes.anio < anioObjetivo) return 1;
      return partes.mes;
    }

    if (anioIngreso > anioObjetivo) return 13;
    if (anioIngreso < anioObjetivo) return 1;
    return 1;
  };

  const monthFromPago = (pago) => {
    if (Number.isFinite(Number(pago.mes_pago_numero))) return Number(pago.mes_pago_numero);

    if (typeof pago.meses_correspondientes === 'string' && pago.meses_correspondientes.trim()) {
      const texto = String(pago.meses_correspondientes || '').trim();
      const yearMatch = texto.match(/(20\d{2})/);
      const year = yearMatch ? Number(yearMatch[1]) : anioObjetivo;
      if (year !== anioObjetivo) return null;

      const tokenBase = texto.split(/\s+/)[0];
      const mesDesdeToken = getMesNumero(tokenBase.split('-')[0]);
      if (mesDesdeToken) return mesDesdeToken;
    }

    if (typeof pago.mes_pagado === 'string' && pago.mes_pagado.length >= 3) {
      const normalized = pago.mes_pagado.slice(0, 3).toLowerCase();
      const idx = mesesBase.findIndex((m) => m.toLowerCase() === normalized);
      return idx >= 0 ? idx + 1 : null;
    }
    return null;
  };

  // Cuota de socio: SOLO pagos con concepto "Mensualidad Socio" hechos por
  // esta cuenta (rut_pagos). Antes esta grilla mezclaba los pagos del pupilo:
  // pagar la mensualidad del hijo de marzo marcaba también la cuota de socio
  // de marzo como pagada (y viceversa). Mismo criterio que
  // construirSociosMorosos en App.jsx.
  const pagosSocioCuenta = (pagosMensualidadesAdmin || []).filter((p) => (
    !esPagoInvalidoLegacy(p)
    && esPagoCuotaSocio(p)
    && Boolean(rutCuentaNormalizado)
    && normalizarRutComparacion(p.rut_pagos) === rutCuentaNormalizado
  ));

  const pagosPorMes = pagosSocioCuenta.reduce((acc, pago) => {
    const mes = monthFromPago(pago);
    if (!mes) return acc;
    if (!acc[mes]) acc[mes] = [];
    acc[mes].push({ estado: pago.estado_pago, monto: pago.monto_total_pagado });
    return acc;
  }, {});

  const mesActual = new Date().getMonth() + 1;
  const limiteMesDeuda = limiteMesDeudaDe(anioObjetivo);
  // Inicio de cobro de la cuota de socio: el de la CUENTA (mes_inicio_cobro o
  // fecha_ingreso_socio), no la fecha de ingreso del hijo como antes. Misma
  // regla que getMesIngresoSocio en App.jsx.
  const inicioCobroSocioDe = (cuenta) => {
    const mesDesdeCampo = getMesNumero(cuenta?.mes_inicio_cobro || '');
    // mes_inicio_cobro (sin año) rige para 2026; los años siguientes se cobran completos (igual que App.jsx).
    if (mesDesdeCampo) return anioObjetivo === 2026 ? mesDesdeCampo : 1;
    const partes = partesFechaCalendario(cuenta?.fecha_ingreso_socio);
    if (partes) {
      if (partes.anio > anioObjetivo) return 13;
      if (partes.anio < anioObjetivo) return 1;
      return partes.mes;
    }
    return 1;
  };
  const inicioCobroSocio = inicioCobroSocioDe(cuentaActual);

  const now = new Date();
  const fechaCorte = new Date(now.getFullYear(), now.getMonth(), 0);
  const fechaCorteTexto = fechaCorte.toLocaleDateString('es-CL');

  const utmActual = Number(cuentaActual?.utm_valor_referencia || utmVigente?.valor || 71649);
  const cuotaSocioBase = Number(cuentaActual?.monto_mensual_base || 0);
  const cuotaSocio = Math.round(cuotaSocioBase > 0 ? cuotaSocioBase : (utmActual * 0.3));

  // La UTM varía mes a mes — pagar junio+julio+agosto junto no es 3 veces la
  // cuota de HOY, es la suma de la cuota real de cada mes (0,3 UTM del corte
  // de ESE mes). Mismo criterio que construirSociosMorosos en App.jsx.
  const utmOverrideCuenta = Number(cuentaActual?.utm_valor_referencia || 0);
  const obtenerCuotaSocioDelMes = (mesNum) => {
    if (cuotaSocioBase > 0) return cuotaSocioBase;
    if (utmOverrideCuenta > 0) return Math.round(utmOverrideCuenta * 0.3);
    const utmDelMes = Number(utmDelAnio?.[mesNum]) || Number(utmVigente?.valor) || 71649;
    return Math.round(utmDelMes * 0.3);
  };

  // Excepción acordada/beca: aplica solo a la parte deportistas, nunca a la cuota socio.
  const montoAcordadoFamilia = Number(cuentaActual?.monto_mensual_override || 0);
  const { cuotaDeportistas, cuotaReferencial: cuotaDeportistaReferencial } = calcularCuotaDeportistasFamilia({
    pupilosFamilia: pupilosActivos,
    // Hijo de socio: cuenta socia o ficha marcada "pupilo de socio".
    esSocioApoderado: esSocio || pupilosActivos.some((p) => Boolean(p.apoderado_socio)),
    montoAcordado: montoAcordadoFamilia,
  });
  const cuotaSocioAplicada = esSocio ? cuotaSocio : 0;
  const tarifaMensual = cuotaSocioAplicada + cuotaDeportistas;
  const condicionesPagoPerfil = String(cuentaActual?.condiciones_pago || '').trim();

  // Cuota mensual real de UN pupilo: si la ficha trae valor_mensualidad
  // propio (caso normal, viene de la hoja) se usa tal cual; si no, se reparte
  // en partes iguales la tarifa agregada (mismo criterio que "Cuota vigente").
  // Ver obtenerCuotaJugador en utils/beca — mismo cálculo que usa Morosos.
  // Con mes: la tarifa vigente ese mes (historial de tarifas); sin mes: la de hoy.
  const parametrosFamiliaPagos = {
    pupilosFamilia: pupilosActivos,
    esSocioApoderado: esSocio || pupilosActivos.some((p) => Boolean(p.apoderado_socio)),
    montoAcordado: montoAcordadoFamilia,
  };
  const obtenerCuotaMensualPupilo = (pupilo = {}, mes = null, anio = anioObjetivo) => (
    mes
      ? obtenerCuotaJugador(pupilo, calcularCuotaDeportistasFamilia({ ...parametrosFamiliaPagos, mes: claveMesAnio(anio, mes) }).cuotaReferencial, claveMesAnio(anio, mes))
      : obtenerCuotaJugador(pupilo, cuotaDeportistaReferencial)
  );

  // Resumen de cada mes (abonado, faltante, estado) para la grilla, los
  // totales y la creación de pagos: el mes se completa sumando abonos.
  const pagosDePupilo = (pupilo = {}) => {
    const rut = normalizarRutComparacion(pupilo.rut);
    return (pagosMensualidadesAdmin || []).filter((p) => (
      !esPagoInvalidoLegacy(p)
      && !esPagoCuotaSocio(p) // la cuota de socio tiene su propia grilla
      && !esPagoMatricula(p)
      && (normalizarRutComparacion(p.rut_jugador) === rut || normalizarRutComparacion(p.rut_pagos) === rut)
    ));
  };
  const resumenMesPupilo = (pupilo, mesNumero) => {
    const pagosMes = pagosDePupilo(pupilo)
      .filter((pago) => monthFromPago(pago) === mesNumero)
      .map((pago) => ({ estado: pago.estado_pago, monto: pago.monto_total_pagado }));
    const resumen = resumirAbonosMes(pagosMes, obtenerCuotaMensualPupilo(pupilo, mesNumero));
    return {
      ...resumen,
      estado: resolverEstadoMes({
        resumen, sinCargo: noDebeMensualidad(pupilo), mesNumero, inicioCobro: Math.max(obtenerInicioCobro(pupilo), primerMesMensualidad(anioObjetivo)), limiteMesDeuda,
      }),
    };
  };
  const resumenMesSocio = (mesNumero) => {
    const resumen = resumirAbonosMes(pagosPorMes[mesNumero] || [], obtenerCuotaSocioDelMes(mesNumero));
    // La beca/exención es del deportista: no exime la cuota de socio.
    return {
      ...resumen,
      estado: resolverEstadoMes({ resumen, sinCargo: false, mesNumero, inicioCobro: inicioCobroSocio, limiteMesDeuda }),
    };
  };
  const mesesVisuales = mesesBase.map((mes, idx) => ({ id: idx + 1, mes, ...resumenMesSocio(idx + 1) }));

  // Mismo cálculo que resumenMesSocio, para la cuota de socio de otra cuenta de la familia.
  const resumenMesOtroSocio = (cuenta, mesNumero) => {
    const rut = normalizarRutComparacion(cuenta.rut);
    const pagosMes = (pagosMensualidadesAdmin || [])
      .filter((p) => !esPagoInvalidoLegacy(p) && esPagoCuotaSocio(p) && normalizarRutComparacion(p.rut_pagos) === rut && monthFromPago(p) === mesNumero)
      .map((p) => ({ estado: p.estado_pago, monto: p.monto_total_pagado }));
    const base = Number(cuenta.monto_mensual_base || 0);
    const utmCuenta = Number(cuenta.utm_valor_referencia || 0);
    const cuota = base > 0 ? base : Math.round((utmCuenta || Number(utmDelAnio?.[mesNumero]) || Number(utmVigente?.valor) || 71649) * 0.3);
    const resumen = resumirAbonosMes(pagosMes, cuota);
    return { ...resumen, estado: resolverEstadoMes({ resumen, sinCargo: false, mesNumero, inicioCobro: inicioCobroSocioDe(cuenta), limiteMesDeuda }) };
  };
  const totalOtrosSociosSeleccionado = otrosSocios.reduce((acc, c) => (
    acc + (mesesOtrosSocios[c.rut] || []).reduce((suma, mesNum) => suma + resumenMesOtroSocio(c, mesNum).faltante, 0)
  ), 0);
  const totalMesesOtrosSocios = otrosSocios.reduce((acc, c) => acc + (mesesOtrosSocios[c.rut] || []).length, 0);
  const nombreMesActual = NOMBRES_MESES_COMPLETOS[mesActual - 1];

  const tarifaRedondeada = Math.round(tarifaMensual);
  const totalSocioSeleccionado = (esSocio
    ? mesesSocioSeleccionados.reduce((suma, mesNum) => suma + resumenMesSocio(mesNum).faltante, 0)
    : 0) + totalOtrosSociosSeleccionado;
  const totalMesesJugadorSeleccionados = pupilosActivos.reduce((acc, p) => acc + (mesesSeleccionados[p.rut] || []).length, 0);
  const totalJugadorSeleccionado = pupilosActivos.reduce((acc, p) => (
    acc + (mesesSeleccionados[p.rut] || []).reduce((suma, mesNum) => suma + resumenMesPupilo(p, mesNum).faltante, 0)
  ), 0);
  // Matrícula del año en curso: solo cuando no queda deuda de años anteriores.
  const matriculasPendientes = anioObjetivo === ANIO_COBRO ? pupilosActivos.map((p) => {
    if (noDebeMensualidad(p)) return null;
    const r = resumenMatricula({ pagos: pagosMensualidadesAdmin, rutJugador: p.rut, anio: anioObjetivo, anioIngreso: getAnioIngreso(p) });
    const nombre = p.nombre || `${p.nombres || ''} ${p.apellido_paterno || ''}`.trim() || 'Deportista';
    return r && !r.completo ? { rut: p.rut, nombre, ...r } : null;
  }).filter(Boolean) : [];
  const matriculasAPagar = matriculasPendientes.filter((m) => matriculasSeleccionadas.includes(m.rut) && !m.hayRevision);
  const totalMatriculasSeleccionadas = matriculasAPagar.reduce((suma, m) => suma + m.faltante, 0);
  const totalSeleccionado = totalSocioSeleccionado + totalJugadorSeleccionado + totalMatriculasSeleccionadas;
  const totalMesesSeleccionados = mesesSocioSeleccionados.length + totalMesesOtrosSocios + totalMesesJugadorSeleccionados;
  // Lo que se muestra son meses de calendario: socio + hijo en oct y nov son 2 meses, no 4.
  const mesesCalendarioSeleccionados = new Set([
    ...mesesSocioSeleccionados,
    ...otrosSocios.flatMap((c) => mesesOtrosSocios[c.rut] || []),
    ...pupilosActivos.flatMap((p) => mesesSeleccionados[p.rut] || []),
  ].map(Number)).size;
  // Abono extra: se suma a los meses marcados (que se pagan completos). Se
  // reparte entre las cuotas marcadas (hijos y/o socio; van a cuentas
  // bancarias distintas, cada una con su parte) y completa lo adeudado del más
  // antiguo al más nuevo, o adelanta desde este mes.
  const opcionesAbono = [
    ...(esSocio ? [{ clave: 'socio', etiqueta: 'Cuota de socio', resumenDe: resumenMesSocio, concepto: 'Mensualidad Socio', rutJugador: null, rutPagos: cuentaActual?.rut, marcados: mesesSocioSeleccionados, cuotaSiguiente: () => cuotaSocio }] : []),
    ...otrosSocios.map((c) => ({
      clave: `socio-${c.rut}`, etiqueta: `Cuota de socio · ${`${c.nombres || ''} ${c.apellido_paterno || ''}`.trim()}`,
      resumenDe: (m) => resumenMesOtroSocio(c, m), concepto: 'Mensualidad Socio', rutJugador: null, rutPagos: c.rut, correo: c.correo,
      marcados: mesesOtrosSocios[c.rut] || [],
      cuotaSiguiente: () => Math.round(Number(c.monto_mensual_base || 0) || (Number(c.utm_valor_referencia || 0) || Number(utmVigente?.valor) || 71649) * 0.3),
    })),
    ...pupilosActivos.map((pupilo) => ({
      clave: `p-${pupilo.rut}`, etiqueta: pupilo.nombre || `${pupilo.nombres || ''} ${pupilo.apellido_paterno || ''}`.trim() || 'Deportista',
      resumenDe: (m) => resumenMesPupilo(pupilo, m), concepto: 'Mensualidad', rutJugador: pupilo.rut,
      marcados: mesesSeleccionados[pupilo.rut] || [],
      sinCargo: noDebeMensualidad(pupilo),
      cuotaSiguiente: (m) => obtenerCuotaMensualPupilo(pupilo, m, anioObjetivo + 1),
    })),
  ];
  const opcionesAbonoElegidas = opcionesAbono.filter((o) => !abonoExcluidos.includes(o.clave));
  const montoAbonoNum = Math.max(0, Math.round(Number(montoAbono) || 0));
  const mesesParaAbono = (opcion, tipo) => {
    const libres = mesesBase.map((_, i) => i + 1).filter((m) => !opcion.marcados.includes(m));
    const estado = (m) => opcion.resumenDe(m).estado;
    return tipo === 'atrasado'
      ? libres.filter((m) => m <= limiteMesDeuda && ['pendiente', 'parcial'].includes(estado(m)))
      : libres.filter((m) => m > limiteMesDeuda && ['futuro-calendario', 'parcial'].includes(estado(m)));
  };
  // Lo que sobre después de diciembre pasa como abono al año siguiente, a los
  // meses que aún no tienen ningún pago de esa cuota.
  const anioSiguienteAbono = anioObjetivo + 1;
  const mesesSiguientesAbono = (opcionAbono) => {
    if (opcionAbono.sinCargo) return [];
    const esSocioOpc = opcionAbono.concepto === 'Mensualidad Socio';
    const rut = normalizarRutComparacion(opcionAbono.rutJugador || opcionAbono.rutPagos || '');
    if (!rut) return [];
    const conPago = new Set((pagosMensualidadesAdmin || []).filter((p) => (
      !esPagoInvalidoLegacy(p) && !esPagoMatricula(p) && esPagoCuotaSocio(p) === esSocioOpc
      && (esSocioOpc ? normalizarRutComparacion(p.rut_pagos) === rut : [p.rut_jugador, p.rut_pagos].some((r) => normalizarRutComparacion(r) === rut))
      && Number((String(p.meses_correspondientes || '').match(/(20\d{2})/) || [])[1]) === anioSiguienteAbono
    )).map((p) => getMesNumero(String(p.meses_correspondientes).trim().split(/[\s-]+/)[0])));
    const desde = esSocioOpc ? 1 : primerMesMensualidad(anioSiguienteAbono);
    return mesesBase.map((_, i) => i + 1).filter((m) => m >= desde && !conPago.has(m));
  };
  // Orden del reparto: lo adeudado de todas las cuotas elegidas (mes más
  // antiguo primero), luego los próximos meses y al final el año siguiente.
  // "orden" ubica cada abono junto a los meses marcados al crear los pagos.
  const itemBase = (opcion, i) => ({
    concepto: opcion.concepto, rutJugador: opcion.rutJugador, rutPagos: opcion.rutPagos, correo: opcion.correo, etiqueta: opcion.etiqueta, idxOpcion: i,
  });
  const itemsAbono = [...(sentidoAbono === 'proximo' ? [] : ['atrasado']), 'proximo']
    .flatMap((tipo, fase) => opcionesAbonoElegidas.flatMap((opcion, i) => mesesParaAbono(opcion, tipo).map((mesNumero) => ({
      ...itemBase(opcion, i), fase, clave: `abono-${opcion.clave}-${mesNumero}`, mesNumero, orden: mesNumero * 10 + 9 + i / 100,
      faltante: opcion.resumenDe(mesNumero).faltante,
    }))))
    .concat(opcionesAbonoElegidas.flatMap((opcion, i) => mesesSiguientesAbono(opcion).map((mesNumero) => ({
      ...itemBase(opcion, i), fase: 9, clave: `abono-${opcion.clave}-${anioSiguienteAbono}-${mesNumero}`, mesNumero, anio: anioSiguienteAbono,
      orden: 200 + mesNumero * 10 + 9 + i / 100, faltante: opcion.cuotaSiguiente(mesNumero),
    }))))
    .sort((a, b) => (a.fase - b.fase) || (a.mesNumero - b.mesNumero) || (a.idxOpcion - b.idxOpcion));
  const repartoAbono = montoAbonoNum > 0 ? asignarAbonoEnOrden(montoAbonoNum, itemsAbono) : [];
  // Cada parte del abono va a la cuenta bancaria de su cuota.
  const abonoSocio = repartoAbono
    .filter((a) => itemsAbono.find((i) => i.clave === a.clave)?.concepto === 'Mensualidad Socio')
    .reduce((suma, a) => suma + a.monto, 0);
  const abonoDeportistas = repartoAbono.reduce((suma, a) => suma + a.monto, 0) - abonoSocio;
  const hayAlgoQuePagar = totalMesesSeleccionados > 0 || repartoAbono.length > 0 || matriculasAPagar.length > 0;
  const totalFinalPagar = totalSeleccionado + (repartoAbono.length > 0 ? montoAbonoNum : 0);
  // Con la barra fija de pago visible se agrega espacio al final de
  // .ios-main para que no tape el resumen ni el botón de abajo.
  const barraPagoVisible = !comprobanteSubido && hayAlgoQuePagar;
  useEffect(() => {
    document.body.classList.toggle('con-barra-pago', barraPagoVisible);
    return () => document.body.classList.remove('con-barra-pago');
  }, [barraPagoVisible]);

  // Reutilizable para ambas grillas (socio/deportista): solo 'pendiente' y
  // 'futuro-calendario' son seleccionables. 'pagado' y 'futuro-preingreso'
  // quedan bloqueados (mes ya pagado o anterior a la fecha de ingreso).
  const textoMesSinCobro = (mes) => (mes === 1 && primerMesMensualidad(anioObjetivo) === 2
    ? `Enero ${anioObjetivo} es solo matrícula: la mensualidad se cobra desde febrero.`
    : 'Ese mes es anterior a la fecha de ingreso: no corresponde cobrarlo.');
  const toggleMesEnLista = (idMes, estado, lista, setLista) => {
    if (estado === 'pagado') return;
    if (estado === 'en-revision') {
      showToast({ message: 'Ya enviaste un comprobante para este mes: Tesorería lo está revisando.', type: 'info' });
      return;
    }
    if (estado === 'futuro-preingreso') {
      showToast({ message: textoMesSinCobro(idMes), type: 'error' });
      return;
    }
    if (!['pendiente', 'parcial', 'futuro-calendario'].includes(estado)) return;
    if (lista.includes(idMes)) {
      setLista(lista.filter((m) => m !== idMes));
    } else {
      setLista([...lista, idMes]);
    }
  };

  // Un toque marca todos los meses adeudados de cada deportista y de la(s)
  // cuota(s) de socio: un solo envío, con un comprobante por cada cuenta del club.
  const adeudados = (resumenDe) => mesesBase.map((_, i) => i + 1).filter((m) => ['pendiente', 'parcial'].includes(resumenDe(m).estado));
  const marcarTodoAdeudado = () => {
    setMesesSocioSeleccionados(esSocio ? adeudados(resumenMesSocio) : []);
    setMesesOtrosSocios(Object.fromEntries(otrosSocios.map((c) => [c.rut, adeudados((m) => resumenMesOtroSocio(c, m))])));
    setMesesSeleccionados(Object.fromEntries(pupilosActivos.map((p) => [p.rut, adeudados((m) => resumenMesPupilo(p, m))])));
    const matriculasPorPagar = matriculasPendientes.filter((m) => !m.hayRevision).map((m) => m.rut);
    setMatriculasSeleccionadas(matriculasPorPagar);
    setTipoPago('completo');
    const hayAlgo = matriculasPorPagar.length > 0 || (esSocio && adeudados(resumenMesSocio).length > 0) || pupilosActivos.some((p) => adeudados((m) => resumenMesPupilo(p, m)).length > 0)
      || otrosSocios.some((c) => adeudados((m) => resumenMesOtroSocio(c, m)).length > 0);
    showToast(hayAlgo
      ? { message: 'Listo: marcamos todo lo adeudado. Revisa los meses y adjunta tus comprobantes.', type: 'success' }
      : { message: 'No tienes meses adeudados. Puedes adelantar meses tocándolos.', type: 'info' });
  };

  const toggleMesSocio = (idMes, estado) => toggleMesEnLista(idMes, estado, mesesSocioSeleccionados, setMesesSocioSeleccionados);
  const toggleMesOtroSocio = (rut, idMes, estado) => toggleMesEnLista(idMes, estado, mesesOtrosSocios[rut] || [],
    (lista) => setMesesOtrosSocios((prev) => ({ ...prev, [rut]: lista })));

  // Cada pupilo tiene su propio arreglo de meses dentro de mesesSeleccionados
  // (clave = rut del pupilo) — así marcar un mes en la tarjeta de un hermano
  // ya no afecta la selección de los demás.
  const toggleMesPupilo = (rutPupilo, idMes, estado) => {
    if (estado === 'pagado') return;
    if (estado === 'en-revision') {
      showToast({ message: 'Ya enviaste un comprobante para este mes: Tesorería lo está revisando.', type: 'info' });
      return;
    }
    if (estado === 'futuro-preingreso') {
      showToast({ message: textoMesSinCobro(idMes), type: 'error' });
      return;
    }
    if (!['pendiente', 'parcial', 'futuro-calendario'].includes(estado)) return;
    setMesesSeleccionados((prev) => {
      const actuales = prev[rutPupilo] || [];
      const nuevos = actuales.includes(idMes) ? actuales.filter((m) => m !== idMes) : [...actuales, idMes];
      return { ...prev, [rutPupilo]: nuevos };
    });
  };

  const construirNombrePupilo = (pupilo = {}) => {
    return (
      `${pupilo.nombres || ''} ${pupilo.apellido_paterno || ''} ${pupilo.apellido_materno || ''}`.trim()
      || pupilo.nombre
      || 'Deportista'
    );
  };

  const obtenerAnioPupilo = (pupilo = {}) => {
    return (
      pupilo.anioNacimiento
      || pupilo.anio_nacimiento
      || pupilo.ano_nacimiento
      || pupilo['año_nacimiento']
      || pupilo['a├▒o_nacimiento']
      || ''
    );
  };

  // Bloques de la revisión: uno por cuenta bancaria, con lo que paga cada uno.
  const etiquetaMes = (m, anio = anioObjetivo) => `${mesesBase[m - 1]} ${anio}`;
  const lineaDeMeses = (clave, titulo, detalle, meses, resumenDe, quitar, quitarTodos) => ({
    clave, titulo, detalle,
    monto: meses.reduce((suma, m) => suma + resumenDe(m).faltante, 0),
    meses: [...meses].sort((a, b) => a - b).map((m) => ({ clave: `${clave}-${m}`, etiqueta: etiquetaMes(m), onQuitar: quitarDeRevision(1, () => quitar(m)) })),
    onQuitar: quitarDeRevision(meses.length, quitarTodos),
  });
  const lineaAbono = (deSocio) => {
    const partes = repartoAbono
      .map((a) => ({ monto: a.monto, item: itemsAbono.find((i) => i.clave === a.clave) }))
      .filter(({ item }) => item && (item.concepto === 'Mensualidad Socio') === deSocio);
    return partes.length ? [{
      clave: deSocio ? 'abono-socio' : 'abono-deportistas', titulo: 'Abono',
      detalle: partes.map(({ item }) => etiquetaMes(item.mesNumero, item.anio || anioObjetivo)).join(', '),
      monto: partes.reduce((suma, p) => suma + p.monto, 0),
    }] : [];
  };
  // Al quitar lo último que quedaba (sin abono), la revisión se cierra.
  const quitarDeRevision = (cantidad, accion) => () => {
    accion();
    if (totalMesesSeleccionados + matriculasAPagar.length <= cantidad && repartoAbono.length === 0) setRevisionAbierta(false);
  };
  const quitarMes = (setLista, m) => setLista((prev) => prev.filter((x) => x !== m));
  const quitarMesDeMapa = (setMapa, rut, m) => setMapa((prev) => ({ ...prev, [rut]: (prev[rut] || []).filter((x) => x !== m) }));
  const bloquesPago = [
    {
      id: 'deportistas', nombre: 'Deportistas', cuenta: CUENTA_DEPORTISTAS,
      monto: totalJugadorSeleccionado + totalMatriculasSeleccionadas + abonoDeportistas,
      lineas: [
        ...pupilosActivos.filter((p) => (mesesSeleccionados[p.rut] || []).length > 0).map((p) => lineaDeMeses(
          `p-${p.rut}`, construirNombrePupilo(p), 'Mensualidad', mesesSeleccionados[p.rut], (m) => resumenMesPupilo(p, m),
          (m) => quitarMesDeMapa(setMesesSeleccionados, p.rut, m), () => setMesesSeleccionados((prev) => ({ ...prev, [p.rut]: [] })),
        )),
        ...matriculasAPagar.map((m) => ({
          clave: `mat-${m.rut}`, titulo: m.nombre, detalle: `Matrícula ${anioObjetivo}`, monto: m.faltante,
          onQuitar: quitarDeRevision(1, () => setMatriculasSeleccionadas((prev) => prev.filter((r) => r !== m.rut))),
        })),
        ...lineaAbono(false),
      ],
    },
    {
      id: 'socios', nombre: 'Socios', cuenta: CUENTA_SOCIOS,
      monto: totalSocioSeleccionado + abonoSocio,
      lineas: [
        ...(esSocio && mesesSocioSeleccionados.length > 0 ? [lineaDeMeses(
          'socio', 'Cuota de socio', titular, mesesSocioSeleccionados, resumenMesSocio,
          (m) => quitarMes(setMesesSocioSeleccionados, m), () => setMesesSocioSeleccionados([]),
        )] : []),
        ...otrosSocios.filter((c) => (mesesOtrosSocios[c.rut] || []).length > 0).map((c) => lineaDeMeses(
          `socio-${c.rut}`, 'Cuota de socio', `${c.nombres || ''} ${c.apellido_paterno || ''}`.trim(), mesesOtrosSocios[c.rut],
          (m) => resumenMesOtroSocio(c, m), (m) => quitarMesDeMapa(setMesesOtrosSocios, c.rut, m),
          () => setMesesOtrosSocios((prev) => ({ ...prev, [c.rut]: [] })),
        )),
        ...lineaAbono(true),
      ],
    },
  ].filter((b) => b.lineas.length > 0 && b.monto > 0);

  const abrirRevision = () => {
    setErrorComprobante('');
    setCuentasSinComprobante([]);
    setRevisionAbierta(true);
  };
  const agregarComprobantes = (cuenta, archivos) => {
    setCuentasSinComprobante((prev) => prev.filter((c) => c !== cuenta));
    setComprobantesPorCuenta((prev) => ({ ...prev, [cuenta]: [...(prev[cuenta] || []), ...archivos] }));
  };
  const quitarComprobante = (cuenta, indice) => setComprobantesPorCuenta((prev) => ({
    ...prev, [cuenta]: (prev[cuenta] || []).filter((_, i) => i !== indice),
  }));

  const enviarPago = async () => {
    if (!hayAlgoQuePagar || bloquesPago.length === 0) {
      setErrorComprobante(montoAbonoNum > 0
        ? 'No hay meses disponibles para ese abono: elige otra cuota o "Próximos meses".'
        : 'Marca al menos un mes o escribe un abono para registrar el pago.');
      return;
    }
    // Cada transferencia (una por cuenta) necesita al menos su comprobante.
    const sinComprobante = bloquesPago.filter((b) => !(comprobantesPorCuenta[b.id] || []).length).map((b) => b.id);
    setCuentasSinComprobante(sinComprobante);
    if (sinComprobante.length) return;
    const monto = Number(totalFinalPagar || 0);
    if (!Number.isFinite(monto) || monto <= 0) {
      setErrorComprobante('El monto a transferir debe ser mayor a cero.');
      return;
    }

    try {
      setSubiendoComprobante(true);
      setErrorComprobante('');

      // Imagen o PDF se suben como archivo; el backend fija el nombre (RUT +
      // sufijo aleatorio). Cada cuenta guarda sus propios comprobantes.
      const urlsPorCuenta = {};
      for (const bloque of bloquesPago) {
        urlsPorCuenta[bloque.id] = [];
        for (const archivo of comprobantesPorCuenta[bloque.id]) {
          const formData = new FormData();
          formData.append('nombre', 'comprobante');
          formData.append('tipo', 'comprobante');
          formData.append('archivo', archivo);
          const uploadRes = await api.assetsAPI.uploadLogo(formData);
          if (!uploadRes?.url) throw new Error('No se pudo subir el comprobante. Intenta de nuevo.');
          urlsPorCuenta[bloque.id].push(uploadRes.url);
        }
      }

      const payloadBase = {
        rut_pagos: cuentaActual?.rut || '',
        correo_apoderado: cuentaActual?.correo || pupiloActivo?.correo_apoderado || '',
        cantidad_meses_pagados: 1,
      };

      // Cada mes seleccionado se paga por su SALDO (cuota del mes menos lo ya
      // abonado). En "Abono parcial" el monto completa los meses en orden, el
      // más antiguo primero (antes se repartía en partes iguales, dejando
      // todos los meses a medias).
      const itemsAPagar = [
        // Matrícula: va primero y se registra en enero del año ("ene-2027").
        ...matriculasAPagar.map((m, i) => ({
          clave: `mat-${m.rut}`, mesNumero: 1, orden: i, concepto: 'Matrícula', rutJugador: m.rut, faltante: m.faltante,
        })),
        // La cuota de socio es de la CUENTA, no del hijo: sin rut_jugador.
        ...(esSocio ? mesesSocioSeleccionados : []).map((mesNumero) => ({
          clave: `socio-${mesNumero}`, mesNumero, orden: mesNumero * 10, concepto: 'Mensualidad Socio', rutJugador: null,
          faltante: resumenMesSocio(mesNumero).faltante,
        })),
        // Cuota de socio del otro padre/madre vinculado: se registra a SU rut.
        ...otrosSocios.flatMap((c) => (mesesOtrosSocios[c.rut] || []).map((mesNumero) => ({
          clave: `socio-${c.rut}-${mesNumero}`, mesNumero, orden: mesNumero * 10, concepto: 'Mensualidad Socio', rutJugador: null,
          rutPagos: c.rut, correo: c.correo, faltante: resumenMesOtroSocio(c, mesNumero).faltante,
        }))),
        ...pupilosActivos.flatMap((pupilo, idxPupilo) => (mesesSeleccionados[pupilo.rut] || []).map((mesNumero) => ({
          clave: `${pupilo.rut}-${mesNumero}`, mesNumero, orden: mesNumero * 10 + idxPupilo + 1, concepto: 'Mensualidad', rutJugador: pupilo.rut,
          faltante: resumenMesPupilo(pupilo, mesNumero).faltante,
        }))),
        // El abono extra: solo los meses que alcanza a cubrir.
        ...itemsAbono.filter((item) => repartoAbono.some((a) => a.clave === item.clave)),
      ].sort((a, b) => a.orden - b.orden);

      // Meses marcados: completos (su saldo). Abono: lo que le tocó a cada mes.
      const montosPorClave = new Map([
        ...itemsAPagar.map((item) => [item.clave, item.faltante]),
        ...repartoAbono.map((a) => [a.clave, a.monto]),
      ]);

      const pagosCreados = [];
      for (const item of itemsAPagar) {
        const montoItem = montosPorClave.get(item.clave) || 0;
        if (montoItem <= 0) continue; // un pago de $0 significaría "mes eximido"
        const mesTexto = String(mesesBase[item.mesNumero - 1] || '').toLowerCase();
        const urls = urlsPorCuenta[item.concepto === 'Mensualidad Socio' ? 'socios' : 'deportistas'] || [];
        const pagoCreado = await api.pagosMensualidadesAPI.create({
          ...payloadBase,
          ...(item.rutPagos ? { rut_pagos: item.rutPagos, correo_apoderado: item.correo || payloadBase.correo_apoderado } : {}),
          rut_jugador: item.rutJugador,
          concepto_pago: item.concepto,
          meses_correspondientes: `${mesTexto}-${item.anio || anioObjetivo}`,
          monto_total_pagado: montoItem,
          comprobante_url: urls[0] || '',
          comprobantes_adicionales: urls.slice(1),
        });
        pagosCreados.push(pagoCreado);
      }

      setPagosPendientesAdmin((prev) => [
        ...(Array.isArray(prev) ? prev : []),
        ...pagosCreados.filter(Boolean),
      ]);
      // Sin esto los meses recién enviados seguían "adeudados" hasta la próxima
      // carga y "Pagar todo" los volvía a marcar (pago duplicado).
      await Promise.resolve(onPagosEnviados?.()).catch(() => {});
      setResumenEnvio(bloquesPago.map((b) => ({
        id: b.id, nombre: b.nombre, monto: b.monto, comprobantes: comprobantesPorCuenta[b.id].length,
        lineas: b.lineas.map((l) => ({ clave: l.clave, titulo: l.titulo, detalle: l.detalle, monto: l.monto, meses: (l.meses || []).map((m) => m.etiqueta) })),
      })));
      setComprobanteSubido(true);
      setRevisionAbierta(false);
      setComprobantesPorCuenta({});
      setMatriculasSeleccionadas([]);
    } catch (error) {
      setErrorComprobante(error.message || 'No se pudo enviar el comprobante.');
    } finally {
      setSubiendoComprobante(false);
    }
  };

  // Lo adeudado por cuota de socio (propia y del otro padre vinculado) y por
  // cada deportista, con el mismo cálculo que la grilla y "pagar todo".
  const lineaDeuda = (clave, nombre, detalle, resumenDe) => {
    const meses = adeudados(resumenDe);
    return { clave, nombre, detalle, meses, monto: meses.reduce((suma, m) => suma + resumenDe(m).faltante, 0) };
  };
  const lineasDeuda = esVistaAdmin ? [] : [
    ...(esSocio ? [lineaDeuda('socio', 'Cuota de socio', titular, resumenMesSocio)] : []),
    ...otrosSocios.map((c) => lineaDeuda(`socio-${c.rut}`, 'Cuota de socio', `${c.nombres || ''} ${c.apellido_paterno || ''}`.trim(), (m) => resumenMesOtroSocio(c, m))),
    ...pupilosActivos.map((p) => lineaDeuda(`pupilo-${p.rut}`, construirNombrePupilo(p), p.categoria || '', (m) => resumenMesPupilo(p, m))),
    // Matrícula vencida (terminado enero) y sin comprobante en revisión.
    ...matriculasPendientes.filter((m) => m.vencida && !m.hayRevision).map((m) => ({
      clave: `mat-${m.rut}`, nombre: `Matrícula ${anioObjetivo}`, detalle: m.nombre, meses: [], monto: m.faltante, matricula: true,
    })),
  ].filter((l) => l.meses.length > 0 || l.matricula);
  const totalAdeudado = lineasDeuda.reduce((suma, l) => suma + l.monto, 0);
  const mesesAdeudados = new Set(lineasDeuda.flatMap((l) => l.meses).map(Number)).size; // meses de calendario
  // Panel contable: la familia ve el total de todos sus deportistas y cuotas;
  // Tesorería, el de la cuenta que está revisando.
  const deudaCabecera = esVistaAdmin ? { monto: montoDeudaTotal, meses: mesesAtraso } : { monto: totalAdeudado, meses: mesesAdeudados };
  const textoDeudaCabecera = deudaCabecera.monto > 0
    ? `Debes $${deudaCabecera.monto.toLocaleString('es-CL')}${deudaCabecera.meses > 0 ? ` · ${deudaCabecera.meses} ${deudaCabecera.meses === 1 ? 'mes adeudado' : 'meses adeudados'}` : ' · matrícula'}`
    : 'Estás al día';

  const irASubirComprobante = () => {
    setContableAbierto(true);
    if (!hayAlgoQuePagar) {
      if (totalAdeudado === 0) {
        showToast({ message: 'Estás al día. Toca los meses que quieras adelantar y luego adjunta el comprobante.', type: 'info' });
        return;
      }
      marcarTodoAdeudado();
    }
    abrirRevision();
  };

  return (
    <div className="fade-in">
      {esVistaAdmin && rolUsuario === 'super_admin' && onIrAPagoManual && (
        <div className="card mb-15" style={{ borderRadius: 'var(--radius-md)', border: '1px solid rgba(0,122,255,0.25)', background: 'rgba(0,122,255,0.04)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <div>
              <h4 className="form-subtitle" style={{ marginBottom: '4px' }}>Pago manual</h4>
              <p style={{ fontSize: '12px', color: 'var(--texto-secundario)', margin: 0 }}>
                Registra un pago ya confirmado (efectivo, transferencia) sin pasar por la bandeja de validación.
              </p>
            </div>
            <button
              type="button"
              onClick={onIrAPagoManual}
              style={{
                padding: '10px 16px', background: 'var(--azul-electrico)', color: 'white', border: 'none',
                borderRadius: 'var(--radius-sm)', fontWeight: '600', fontSize: '12px', cursor: 'pointer',
                display: 'flex', alignItems: 'center', gap: '6px', whiteSpace: 'nowrap',
              }}
            >
              <Plus size={14} /> Registrar pago manual
            </button>
          </div>
        </div>
      )}
      {esVistaAdmin && (
        <div className="card" style={{ borderRadius: 'var(--radius-lg)', padding: '14px', position: 'relative' }}>
          <label style={{ fontSize: '12px', fontWeight: '900', color: 'var(--texto-heading)', display: 'block', marginBottom: '8px' }}>
            Buscar deportista, socio o apoderado
          </label>
          <div style={{ position: 'relative' }}>
            <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--texto-secundario)' }} />
            <input
              type="text"
              className="form-input"
              style={{ paddingLeft: '36px', paddingRight: busquedaCuenta ? '36px' : undefined }}
              placeholder="Nombre, RUT o correo del deportista, socio o apoderado..."
              value={busquedaCuenta}
              onChange={(e) => setBusquedaCuenta(e.target.value)}
            />
            {busquedaCuenta && (
              <button
                type="button"
                onClick={() => setBusquedaCuenta('')}
                style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--texto-secundario)', padding: '4px' }}
                aria-label="Limpiar búsqueda"
              >
                <X size={16} />
              </button>
            )}
          </div>

          {resultadosBusqueda.length > 0 && (
            <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '260px', overflowY: 'auto' }}>
              {resultadosBusqueda.map((r) => {
                const esCuenta = r.tipo === 'cuenta';
                const nombrePrincipal = esCuenta ? `${r.cuenta.nombres || ''} ${r.cuenta.apellido_paterno || ''}`.trim() || 'Socio' : (r.jugador.nombre || 'Deportista');
                const rutPrincipal = esCuenta ? (r.cuenta.rut || 'Sin RUT') : (r.jugador.rut || 'Sin RUT');
                const detalle = esCuenta
                  ? 'Socio sin deportistas asociados'
                  : (r.cuenta ? `Apoderado: ${r.cuenta.nombres || ''} ${r.cuenta.apellido_paterno || ''}`.trim() : '');
                return (
                  <button
                    type="button"
                    key={esCuenta ? r.cuenta.rut : (r.jugador.rut || r.jugador.id)}
                    onClick={() => seleccionarResultadoBusqueda(r)}
                    style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px', borderRadius: 'var(--radius-md)', border: '1px solid var(--borde-suave)', background: 'rgba(0,122,255,0.04)', cursor: 'pointer', textAlign: 'left' }}
                  >
                    <User size={18} color="var(--azul-electrico)" />
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ display: 'block', fontSize: '13px', color: 'var(--texto-principal)' }}>{nombrePrincipal}</strong>
                      <span style={{ display: 'block', fontSize: 'var(--texto-min)', color: 'var(--texto-secundario)', fontWeight: '700' }}>
                        {rutPrincipal}{detalle ? ` · ${detalle}` : ''}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
          {busquedaCuenta.length >= 2 && resultadosBusqueda.length === 0 && (
            <p style={{ marginTop: '10px', fontSize: '12px', color: 'var(--texto-secundario)', fontWeight: '700' }}>Sin resultados para "{busquedaCuenta}".</p>
          )}

          {(pupiloActivo || cuentaSocioActiva) && (
            <div style={{ marginTop: '12px', paddingTop: '12px', borderTop: '1px solid var(--borde-suave)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '12px', color: 'var(--texto-secundario)', fontWeight: '700' }}>
                Revisando cuenta de: <strong style={{ color: 'var(--texto-principal)' }}>
                  {pupiloActivo ? pupiloActivo.nombre : `${cuentaSocioActiva.nombres || ''} ${cuentaSocioActiva.apellido_paterno || ''}`.trim()}
                </strong>
              </span>
              <button type="button" className="btn-secondary" style={{ fontSize: '12px', padding: '6px 12px' }} onClick={() => { setPupiloActivo(null); setCuentaSocioActiva(null); }}>
                Cambiar búsqueda
              </button>
            </div>
          )}
        </div>
      )}

      {esVistaAdmin && onIrABecas && (
        <button
          type="button"
          onClick={onIrABecas}
          className="card mt-15"
          style={{ borderRadius: 'var(--radius-lg)', padding: '14px', width: '100%', textAlign: 'left', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', border: 'none' }}
        >
          <div>
            <h4 className="form-subtitle" style={{ marginBottom: '4px' }}>Becas de deportistas</h4>
            <p style={{ margin: 0, fontSize: '12px', color: 'var(--texto-secundario)' }}>
              Ver la lista completa de becados, otorgar una nueva o ajustar el % y la vigencia de una existente.
            </p>
          </div>
          <span style={{ fontSize: '20px', color: 'var(--azul-electrico)', flexShrink: 0 }}>→</span>
        </button>
      )}

      {(!esVistaAdmin || pupiloActivo || cuentaSocioActiva) ? (
        <>
      {/* Orden de Mi Cuenta: 0) lo adeudado + subir comprobante (fijo arriba), 1) perfil,
          2) deportistas a cargo, 3) panel contable (al abrirlo, pagar, meses y cuotas), 4) certificados. */}
      {!esVistaAdmin && (
        <>
          <section className={`mcd-card ${totalAdeudado > 0 ? '' : 'ok'}`} aria-labelledby="mcd-titulo">
            <h3 id="mcd-titulo">{totalAdeudado > 0 ? 'Lo que tienes pendiente' : '¡Estás al día con tus pagos!'}</h3>
            {totalAdeudado > 0 && (
              <>
                <ul className="mcd-lineas">
                  {lineasDeuda.map((l) => (
                    <li key={l.clave}>
                      <span><b>{l.nombre}</b>{l.detalle ? ` · ${l.detalle}` : ''}<small>{l.meses.map((m) => mesesBase[m - 1]).join(', ')}</small></span>
                      <strong>${l.monto.toLocaleString('es-CL')}</strong>
                    </li>
                  ))}
                </ul>
                <div className="mcd-total"><span>Total adeudado</span><strong>${totalAdeudado.toLocaleString('es-CL')}</strong></div>
              </>
            )}
          </section>
          {!comprobanteSubido && (
            <div className="mcd-subir">
              <button type="button" onClick={irASubirComprobante}><Upload size={18} /> Subir comprobante de pago</button>
            </div>
          )}
        </>
      )}
      <div className="status-account-card payment-overview-card mt-15" style={{ borderRadius: 'var(--radius-lg)', boxShadow: '0 16px 34px rgba(15,23,42,0.10)' }}>
        <div className="status-header">
          <div>
            <span style={{ fontSize: 'var(--texto-min)', color: 'rgba(255,255,255,0.78)', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Mi perfil</span>
            <h3 className="status-titular" style={{ color: 'white' }}>{titular}</h3>
            <span className="status-rol">{esSocio ? (pupilosActivos.length ? 'Socio y apoderado' : 'Socio activo del club') : (pupilosActivos.length ? 'Apoderado' : 'Cuenta')}</span>
            {cuentaActual?.rut && (
              <span style={{ fontSize: 'var(--texto-min)', color: 'rgba(255,255,255,0.8)', fontWeight: '700', display: 'block', marginTop: '5px' }}>RUT {cuentaActual.rut}</span>
            )}
          </div>
        </div>
      </div>

      {pupilosActivos.length > 0 && (
        <div className="card mt-15 fade-in" style={{ borderRadius: 'var(--radius-lg)', padding: '12px' }}>
          <h4 style={{ margin: '2px 4px 10px 4px', fontSize: '13px', fontWeight: '900', color: 'var(--texto-heading)', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
            {pupilosActivos.length > 1 ? 'Deportistas a cargo' : 'Deportista a cargo'}
          </h4>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '10px' }}>
            {pupilosActivos.map((pupilo) => {
              const nombreCompleto = construirNombrePupilo(pupilo);
              const anio = obtenerAnioPupilo(pupilo);
              const categoria = String(pupilo.categoria || 'General');

              return (
                <div key={`pupilo-card-${pupilo.rut || pupilo.id}`} style={{ border: '1px solid var(--borde-suave)', borderRadius: 'var(--radius-md)', padding: '10px', background: 'var(--fondo-card-sutil)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <LogoAvatar
                      nombre={nombreCompleto}
                      logoUrl={pupilo.foto_jugador || pupilo.foto_perfil_url || ''}
                      size={52}
                      borderRadius="14px"
                    />
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ display: 'block', fontSize: '13px', color: 'var(--texto-principal)', lineHeight: '1.2' }}>{nombreCompleto}</strong>
                      <span style={{ display: 'block', fontSize: 'var(--texto-min)', color: 'var(--texto-secundario)', fontWeight: '700', marginTop: '3px' }}>{categoria}{anio ? ` · ${anio}` : ''}</span>
                      <span style={{ display: 'block', marginTop: '4px', fontSize: 'var(--texto-min)', color: 'var(--azul-marino)', fontWeight: '800' }}>Cuota vigente: ${obtenerCuotaMensualPupilo(pupilo).toLocaleString('es-CL')} / mes</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {hayDeudaAnioAnterior && (
        <div className="anios-deuda mt-15" role="radiogroup" aria-label="Año a pagar">
          {resumenAnios.map(({ anio, monto }) => (
            <button
              key={anio}
              type="button"
              role="radio"
              aria-checked={anio === anioObjetivo}
              className={`anio-deuda ${anio === anioObjetivo ? 'activo' : ''} ${monto > 0 ? 'debe' : 'ok'}`}
              onClick={() => {
                if (anio === anioObjetivo) return;
                setAnioElegido(anio);
                setMesesSeleccionados({});
                setMesesSocioSeleccionados([]);
                setMatriculasSeleccionadas([]);
                setMesesOtrosSocios({});
                setContableAbierto(true);
              }}
            >
              <strong>{anio < ANIO_COBRO ? `Deuda ${anio}` : `Año ${anio}`}</strong>
              <span>{monto > 0 ? `$${monto.toLocaleString('es-CL')}` : 'Al día'}</span>
            </button>
          ))}
          <small>Toca un año para ver y pagar sus meses.</small>
        </div>
      )}
      <section className="panel-contable mt-15" aria-label="Panel contable">
        <button
          type="button"
          className={`card pc-cabecera ${deudaCabecera.monto > 0 ? 'debe' : 'ok'}`}
          aria-expanded={contableAbierto}
          onClick={() => setContableAbierto((v) => !v)}
        >
          <span className="pc-icono" aria-hidden="true"><Wallet size={22} /></span>
          <span className="pc-texto">
            <strong>Panel contable {anioObjetivo}</strong>
            <span className="pc-estado">
              {textoDeudaCabecera}
            </span>
            <small>{contableAbierto ? 'Ocultar detalle' : 'Pagar, ver meses y cuota mensual'}</small>
          </span>
          {contableAbierto ? <ChevronUp size={20} aria-hidden="true" /> : <ChevronDown size={20} aria-hidden="true" />}
        </button>

        {contableAbierto && (
        <div className="pc-cuerpo fade-in">
      <ol className="pc-pasos">
        <li><b>Elige</b> los meses a pagar (en rojo los adeudados).</li>
        <li><b>Revisa</b> el total a transferir.</li>
        <li><b>Adjunta</b> el comprobante: Tesorería lo valida y el mes queda en verde.</li>
      </ol>

      {!comprobanteSubido && (
        <button type="button" className="btn-pago-cta" style={{ width: '100%', marginBottom: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }} onClick={marcarTodoAdeudado}>
          <Check size={18} /> Pagar todo lo adeudado junto{pupilosActivos.length > 1 || esSocio || otrosSocios.length > 0 ? ` (todos los deportistas y ${(esSocio ? 1 : 0) + otrosSocios.length > 1 ? 'las cuotas' : 'cuota'} de socio)` : ''}
        </button>
      )}

      <div style={{ display: 'flex', gap: '10px', marginBottom: '15px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <button
          className={`btn-toggle-view ${pagoViewMode === 'grid' ? 'activo' : ''}`}
          onClick={() => setPageViewMode('grid')}
          title="Vista Cuadrícula"
          style={{ padding: '9px 14px', borderRadius: 'var(--radius-pill)', border: '1px solid var(--borde-suave)', background: pagoViewMode === 'grid' ? 'linear-gradient(180deg, #2f8cff 0%, var(--azul-electrico) 100%)' : 'rgba(255,255,255,0.9)', color: pagoViewMode === 'grid' ? 'white' : 'var(--texto-principal)', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', transition: 'all 0.3s ease' }}
        >
          <LayoutGrid size={16} /> Cuadrícula
        </button>
        <button
          className={`btn-toggle-view ${pagoViewMode === 'list' ? 'activo' : ''}`}
          onClick={() => setPageViewMode('list')}
          title="Vista Lista"
          style={{ padding: '9px 14px', borderRadius: 'var(--radius-pill)', border: '1px solid var(--borde-suave)', background: pagoViewMode === 'list' ? 'linear-gradient(180deg, #2f8cff 0%, var(--azul-electrico) 100%)' : 'rgba(255,255,255,0.9)', color: pagoViewMode === 'list' ? 'white' : 'var(--texto-principal)', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', transition: 'all 0.3s ease' }}
        >
          <List size={16} /> Lista Compacta
        </button>
      </div>

      <div className="leyenda-meses" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 14px', fontSize: 'var(--texto-min)', fontWeight: 700, color: 'var(--texto-secundario)', margin: '0 0 12px 4px' }}>
        {[
          ['mes-pagado', 'Pagado'],
          ['mes-en-revision', 'En revisión'],
          ['mes-parcial', 'Abono parcial'],
          ['mes-pendiente', 'Por pagar'],
          ['mes-en-curso', 'Mes en curso'],
          ['mes-futuro-calendario', 'Próximos'],
        ].map(([clase, texto]) => (
          <span key={clase} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <span className={clase} style={{ width: '12px', height: '12px', borderRadius: 'var(--radius-sm)', display: 'inline-block' }} />
            {texto}
          </span>
        ))}
      </div>

      <div className="card finanzas-card payment-card" style={{ borderRadius: 'var(--radius-lg)', padding: '14px' }}>
        {esSocio && (
          <div className="mb-20">
            <h4 style={{ margin: '0 0 10px 0', fontSize: '14px', color: 'var(--texto-heading)', fontWeight: '800' }}>1. Cuotas de Socio: <span className="payment-chip">Socio activo</span></h4>
            <div className={pagoViewMode === 'grid' ? 'grid-12-meses' : 'lista-12-meses'}>
              {mesesVisuales.map((item) => (
                <MesBox
                  key={item.id}
                  mesNumero={item.id}
                  nombre={item.mes}
                  estado={item.estado}
                  seleccionado={mesesSocioSeleccionados.includes(item.id)}
                  esActual={anioObjetivo === new Date().getFullYear() && item.id === mesActual}
                  faltante={item.faltante}
                  onClick={() => toggleMesSocio(item.id, item.estado)}
                />
              ))}
            </div>
            <ResumenMesActual nombreMes={nombreMesActual} resumen={mesesVisuales[mesActual - 1]} />
          </div>
        )}

        {otrosSocios.map((c) => {
          const meses = mesesBase.map((mes, idx) => ({ id: idx + 1, mes, ...resumenMesOtroSocio(c, idx + 1) }));
          return (
            <div key={`socio-${c.rut}`} className="mb-20">
              <h4 style={{ margin: '0 0 10px 0', fontSize: '14px', color: 'var(--texto-heading)', fontWeight: '800' }}>
                1. Cuota de Socio · {`${c.nombres || ''} ${c.apellido_paterno || ''}`.trim() || c.rut} <span className="payment-chip">Familia vinculada</span>
              </h4>
              <div className={pagoViewMode === 'grid' ? 'grid-12-meses' : 'lista-12-meses'}>
                {meses.map((item) => (
                  <MesBox
                    key={item.id}
                    mesNumero={item.id}
                    nombre={item.mes}
                    estado={item.estado}
                    seleccionado={(mesesOtrosSocios[c.rut] || []).includes(item.id)}
                    esActual={anioObjetivo === new Date().getFullYear() && item.id === mesActual}
                    faltante={item.faltante}
                    onClick={() => toggleMesOtroSocio(c.rut, item.id, item.estado)}
                  />
                ))}
              </div>
            </div>
          );
        })}

        {esVistaAdmin && cuentaActual && pupilosActivos.length === 0 && (
          <p style={{ margin: '0 0 15px 0', fontSize: '12px', color: 'var(--texto-secundario)', fontWeight: '700', fontStyle: 'italic' }}>
            Este socio no tiene deportistas asociados — solo aplica la Cuota de Socio de arriba.
          </p>
        )}

        {pupilosActivos.map(pupilo => (
          <div key={pupilo.id} className="mb-15" style={{ borderTop: '1px dashed rgba(0,0,0,0.1)', paddingTop: '10px' }}>
            <h4 style={{ margin: '0 0 10px 0', fontSize: '14px', color: 'var(--texto-heading)', fontWeight: '800' }}>2. Mensualidad Deportista: {pupilo.nombre.split(' ')[0]} <span className="payment-chip">Inscripción</span></h4>
            <div className={pagoViewMode === 'grid' ? 'grid-12-meses' : 'lista-12-meses'}>
              {mesesBase.map((mes, idx) => {
                const mesNumero = idx + 1;
                const resumenMes = resumenMesPupilo(pupilo, mesNumero);
                const estadoMes = resumenMes.estado;

                return (
                  <MesBox
                    key={mesNumero + pupilo.id}
                    mesNumero={mesNumero}
                    nombre={mes}
                    estado={estadoMes}
                    seleccionado={(mesesSeleccionados[pupilo.rut] || []).includes(mesNumero)}
                    esActual={anioObjetivo === new Date().getFullYear() && mesNumero === mesActual}
                    faltante={resumenMes.faltante}
                    onClick={() => toggleMesPupilo(pupilo.rut, mesNumero, estadoMes)}
                  />
                );
              })}
            </div>
            <ResumenMesActual nombreMes={nombreMesActual} resumen={resumenMesPupilo(pupilo, mesActual)} />
          </div>
        ))}

        {!comprobanteSubido && (
          <div ref={checkoutRef} className="dynamic-checkout-box fade-in mt-15" style={{ padding: '16px', borderRadius: 'var(--radius-md)' }}>
            <h4 className="form-subtitle">Resumen de Liquidación</h4>

            {esSocio && cuotaSocioAplicada > 0 && (
              <div style={{ marginBottom: '12px', border: '1px solid rgba(0,0,0,0.08)', borderRadius: 'var(--radius-md)', padding: '12px', background: 'rgba(0,0,0,0.02)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: '12px', fontWeight: '700', color: 'var(--texto-secundario)' }}>
                    Cuota socio de este mes ({mesesBase[mesActual - 1]}, 0,3 UTM):
                  </span>
                  <strong style={{ fontSize: '14px' }}>${cuotaSocio.toLocaleString('es-CL')}</strong>
                </div>
                {limiteMesDeuda > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginTop: '4px' }}>
                    <span style={{ fontSize: '12px', fontWeight: '700', color: 'var(--texto-secundario)' }}>
                      Valor al cierre de {mesesBase[limiteMesDeuda - 1]}:
                    </span>
                    <strong style={{ fontSize: '14px' }}>${obtenerCuotaSocioDelMes(limiteMesDeuda).toLocaleString('es-CL')}</strong>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setMostrarDetalleCuotaSocio((v) => !v)}
                  style={{ marginTop: '4px', minHeight: '40px', display: 'flex', alignItems: 'center', gap: '4px', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '13px', fontWeight: '700', color: 'var(--azul-electrico)' }}
                >
                  {mostrarDetalleCuotaSocio ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  {mostrarDetalleCuotaSocio ? 'Ocultar cuota de otros meses' : 'Ver cuota de otros meses'}
                </button>
                {mostrarDetalleCuotaSocio && (
                  <div style={{ marginTop: '8px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(90px, 1fr))', gap: '6px' }}>
                    {Array.from({ length: limiteMesDeuda }, (_, i) => i + 1).map((mesNum) => (
                      <div key={`cuota-mes-${mesNum}`} style={{ fontSize: 'var(--texto-min)', fontWeight: '700', color: 'var(--texto-secundario)', display: 'flex', justifyContent: 'space-between', gap: '6px' }}>
                        <span>{mesesBase[mesNum - 1]}:</span>
                        <span>${obtenerCuotaSocioDelMes(mesNum).toLocaleString('es-CL')}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="checkbox-grid mb-15">
              {esSocio && cuotaSocioAplicada > 0 && (
                <label className="checkbox-item"><input type="checkbox" checked={mesesSocioSeleccionados.length > 0} readOnly /> Pago Cuota Socio</label>
              )}
              <label className="checkbox-item"><input type="checkbox" checked={totalMesesJugadorSeleccionados > 0} readOnly /> Pago Cuota Deportista</label>
            </div>

            <div className="desglose-row"><span>Valor mensual perfil:</span><strong>${tarifaRedondeada.toLocaleString('es-CL')} / mes</strong></div>
            {esSocio && cuotaSocioAplicada > 0 && (
              <div className="desglose-row"><span>Cuota socio ({mesesSocioSeleccionados.length} {mesesSocioSeleccionados.length === 1 ? 'mes' : 'meses'}):</span><strong>${totalSocioSeleccionado.toLocaleString('es-CL')}</strong></div>
            )}
            <div className="desglose-row"><span>Cuota deportista(s) ({totalMesesJugadorSeleccionados} {totalMesesJugadorSeleccionados === 1 ? 'mes' : 'meses'}):</span><strong>${totalJugadorSeleccionado.toLocaleString('es-CL')}</strong></div>
            {pupilosActivos.length > 1 && totalMesesJugadorSeleccionados > 0 && (
              <div style={{ margin: '2px 0 10px 0', padding: '10px 12px', borderRadius: 'var(--radius-sm)', background: 'rgba(0,0,0,0.03)', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <span style={{ fontSize: 'var(--texto-min)', fontWeight: '800', color: 'var(--texto-secundario)', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                  Detalle por deportista
                </span>
                {pupilosActivos.map((pupilo) => {
                  const mesesPupilo = [...(mesesSeleccionados[pupilo.rut] || [])].sort((a, b) => a - b);
                  if (mesesPupilo.length === 0) return null;
                  const subtotal = mesesPupilo.reduce((suma, m) => suma + resumenMesPupilo(pupilo, m).faltante, 0);
                  return (
                    <div key={`detalle-${pupilo.rut}`} style={{ fontSize: '12px', display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                      <span>
                        <strong>{construirNombrePupilo(pupilo)}</strong>
                        {' — '}
                        {mesesPupilo.map((m) => mesesBase[m - 1]).join(', ')}
                      </span>
                      <strong style={{ whiteSpace: 'nowrap' }}>${subtotal.toLocaleString('es-CL')}</strong>
                    </div>
                  );
                })}
              </div>
            )}
            {repartoAbono.length > 0 && (
              <div className="desglose-row"><span>Abono:</span><strong>${montoAbonoNum.toLocaleString('es-CL')}</strong></div>
            )}
            <div className="desglose-row total-calc"><span>Total a Pagar:</span><strong>${totalFinalPagar.toLocaleString('es-CL')}</strong></div>

            {!hayAlgoQuePagar && (
              <div style={{ fontSize: 'var(--texto-min)', color: 'var(--texto-secundario)', fontWeight: '700', marginTop: '6px' }}>
                Marca los meses a pagar completos y/o escribe un abono abajo.
              </div>
            )}

            {condicionesPagoPerfil && (
              <div style={{ fontSize: 'var(--texto-min)', color: 'var(--texto-secundario)', fontWeight: '700', marginBottom: '10px' }}>
                Condiciones perfil: {condicionesPagoPerfil}
              </div>
            )}

            {matriculasPendientes.length > 0 && (
              <fieldset className="matricula-bloque mt-15">
                <legend>Matrícula {anioObjetivo}</legend>
                {matriculasPendientes.map((m) => (
                  <label key={m.rut} className="checkbox-label-row">
                    <input
                      type="checkbox"
                      disabled={m.hayRevision}
                      checked={matriculasSeleccionadas.includes(m.rut) && !m.hayRevision}
                      onChange={(e) => setMatriculasSeleccionadas((prev) => (e.target.checked ? [...prev, m.rut] : prev.filter((r) => r !== m.rut)))}
                    />
                    <span>{m.nombre} · ${m.faltante.toLocaleString('es-CL')}{m.hayRevision ? ' (comprobante en revisión)' : (m.abonado > 0 ? ' (saldo)' : '')}</span>
                  </label>
                ))}
              </fieldset>
            )}

            {opcionesAbono.length > 0 && (
              <div className="abono-extra mt-15">
                <label htmlFor="monto-abono"><strong>Agregar un abono</strong> <span>(opcional, además de los meses marcados)</span></label>
                <input id="monto-abono" type="number" inputMode="numeric" min="0" className="form-input" value={montoAbono} onChange={(e) => setMontoAbono(e.target.value)} placeholder="Ej: 15000" />
                {montoAbonoNum > 0 && (
                  <>
                    {opcionesAbono.length > 1 && (
                      <fieldset className="abono-destinos">
                        <legend>Abonar a (marca todos o algunos)</legend>
                        {opcionesAbono.map((o) => (
                          <label key={o.clave}>
                            <input
                              type="checkbox"
                              checked={!abonoExcluidos.includes(o.clave)}
                              onChange={(e) => setAbonoExcluidos((prev) => (e.target.checked ? prev.filter((c) => c !== o.clave) : [...prev, o.clave]))}
                            />
                            {' '}{o.etiqueta}
                          </label>
                        ))}
                      </fieldset>
                    )}
                    <div className="segment-control" role="radiogroup" aria-label="Hacia dónde va el abono">
                      <button type="button" role="radio" aria-checked={sentidoAbono === 'adeudado'} className={`segment-btn ${sentidoAbono === 'adeudado' ? 'active' : ''}`} onClick={() => setSentidoAbono('adeudado')}>Lo adeudado</button>
                      <button type="button" role="radio" aria-checked={sentidoAbono === 'proximo'} className={`segment-btn ${sentidoAbono === 'proximo' ? 'active' : ''}`} onClick={() => setSentidoAbono('proximo')}>Próximos meses</button>
                    </div>
                    <p className="abono-reparto" aria-live="polite">
                      {repartoAbono.length > 0
                        ? <>Se abona: {repartoAbono.map((a) => {
                          const item = itemsAbono.find((i) => i.clave === a.clave);
                          const completa = a.monto >= item.faltante;
                          return `${opcionesAbonoElegidas.length > 1 ? `${item.etiqueta} · ` : ''}${mesesBase[item.mesNumero - 1]}${item.anio ? ` ${item.anio}` : ''} $${a.monto.toLocaleString('es-CL')}${completa ? ' (completo)' : ` (faltan $${(item.faltante - a.monto).toLocaleString('es-CL')})`}`;
                        }).join(' · ')}</>
                        : 'No hay meses disponibles para este abono: elige otra cuota o "Próximos meses".'}
                    </p>
                  </>
                )}
              </div>
            )}

            <div className="checkout-total-box mt-10" style={{ padding: '20px 16px', borderRadius: 'var(--radius-md)' }}>
              <span>Monto a Transferir</span>
              <h2 style={{ fontSize: '38px' }}>${totalFinalPagar.toLocaleString('es-CL')}</h2>
            </div>
            {/* Mensualidad y cuota de socio van a cuentas distintas: cada una con su monto. */}
            {pupilosActivos.length > 0 && (
              <CuentaTransferencia cuenta={CUENTA_DEPORTISTAS} monto={totalJugadorSeleccionado + totalMatriculasSeleccionadas + abonoDeportistas} />
            )}
            {((esSocio && cuotaSocioAplicada > 0) || otrosSocios.length > 0) && (
              <CuentaTransferencia cuenta={CUENTA_SOCIOS} monto={totalSocioSeleccionado + abonoSocio} />
            )}
            <div id="mc-comprobante" style={{ marginTop: '10px', border: '1px solid rgba(0,122,255,0.2)', borderRadius: 'var(--radius-md)', padding: '12px', background: 'linear-gradient(180deg, rgba(0,122,255,0.07), rgba(0,122,255,0.02))' }}>
              <button
                type="button"
                className="btn-pago-cta"
                style={{
                  width: '100%',
                  border: 'none',
                  cursor: !hayAlgoQuePagar ? 'not-allowed' : 'pointer',
                  // Deshabilitado sin meses elegidos: antes se veía igual de activo.
                  opacity: !hayAlgoQuePagar ? 0.45 : 1,
                  filter: !hayAlgoQuePagar ? 'grayscale(0.6)' : 'none',
                  transition: 'opacity 0.2s ease, filter 0.2s ease',
                  padding: '14px 16px',
                  borderRadius: 'var(--radius-md)',
                }}
                onClick={abrirRevision}
                disabled={!hayAlgoQuePagar}
              >
                <Camera size={24} color="var(--gris-secundario)" strokeWidth={1.5} />
                <div>
                  <strong style={{ display: 'block', fontSize: '14px' }}>Revisar y adjuntar comprobantes</strong>
                  <span style={{ fontSize: 'var(--texto-min)', opacity: 0.8 }}>{!hayAlgoQuePagar
                    ? 'Primero toca los meses que vas a pagar o escribe un abono.'
                    : 'Revisas los meses y adjuntas un comprobante por cada transferencia (foto o PDF).'}</span>
                </div>
              </button>
            </div>
          </div>
        )}

        {comprobanteSubido && (
          <div className="fade-in text-center py-20 mt-20 review-card">
            <Clock size={40} color="var(--gris-secundario)" strokeWidth={1.5} style={{ margin: '0 auto' }} />
            <h3 style={{ color: '#FF9500', margin: '15px 0 10px 0', fontSize: '20px', fontWeight: '900' }}>Pago en Revisión</h3>
            <p style={{ fontSize: '14px', margin: 0, color: 'var(--texto-secundario)', lineHeight: '1.5' }}>{(resumenEnvio || []).reduce((n, b) => n + b.comprobantes, 0) > 1 ? 'Tesorería ha recibido tus comprobantes. Serán validados' : 'Tesorería ha recibido tu comprobante. Será validado'} a la brevedad y recibirás una notificación.</p>
            {resumenEnvio && (
              <div className="rev-enviado" aria-label="Lo que informaste">
                <span className="rev-enviado-titulo">Informaste</span>
                {resumenEnvio.map((b) => (
                  <div key={b.id} className="rev-enviado-cuenta">
                    {b.lineas.map((l) => (
                      <p key={l.clave}><span>{l.titulo}{l.detalle ? ` · ${l.detalle}` : ''}{l.meses.length ? ` · ${l.meses.join(', ')}` : ''}</span><strong>${l.monto.toLocaleString('es-CL')}</strong></p>
                    ))}
                    <small>Cuenta {b.nombre} · {b.comprobantes} {b.comprobantes === 1 ? 'comprobante' : 'comprobantes'}</small>
                  </div>
                ))}
              </div>
            )}
            <button className="btn-secondary mt-20" style={{ color: '#FF9500', background: 'rgba(255,149,0,0.1)' }} onClick={() => { setComprobanteSubido(false); setMesesSeleccionados({}); setMesesSocioSeleccionados([]); setMesesOtrosSocios({}); setMontoAbono(''); setComprobantesPorCuenta({}); setResumenEnvio(null); setErrorComprobante(''); }}>
              Entendido, volver
            </button>
          </div>
        )}
      </div>

      <div className="card mt-15 pc-cuotas" style={{ borderRadius: 'var(--radius-lg)', padding: '14px' }}>
        <h4 className="form-subtitle" style={{ marginBottom: '8px' }}>Cuota mensual</h4>
        {esSocio && (
          <div className="desglose-row">
            <span>Cuota de socio (0,3 UTM · UTM {fechaCorteTexto} ${utmActual.toLocaleString('es-CL')})</span>
            <strong>${cuotaSocio.toLocaleString('es-CL')}</strong>
          </div>
        )}
        {pupilosActivos.map((pupilo) => (
          <div key={`cuota-${pupilo.rut || pupilo.id}`} className="desglose-row">
            <span>Mensualidad {construirNombrePupilo(pupilo)}</span>
            <strong>${obtenerCuotaMensualPupilo(pupilo).toLocaleString('es-CL')}</strong>
          </div>
        ))}
        <div className="desglose-row total-calc"><span>Total mensual</span><strong>${tarifaRedondeada.toLocaleString('es-CL')}</strong></div>
        {morosoDeportista && morosoSocio && (
          <div className="desglose-deuda" style={{ marginTop: '10px', display: 'grid', gap: '6px' }}>
            {[
              ['Mensualidad deportista', morosoDeportista],
              ['Cuota de socio', morosoSocio],
            ].map(([etiqueta, deuda]) => (
              <div key={etiqueta} style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', fontSize: '12px', fontWeight: 700, color: 'var(--texto-principal)' }}>
                <span>{etiqueta} · {deuda.mesesDeuda} {Number(deuda.mesesDeuda) === 1 ? 'mes' : 'meses'}</span>
                <strong style={{ color: 'var(--rojo-alerta)' }}>-${Number(deuda.montoDeuda || 0).toLocaleString('es-CL')}</strong>
              </div>
            ))}
          </div>
        )}
        <button
          type="button"
          className="btn-secondary tc-btn"
          style={{ marginTop: '12px' }}
          onClick={async () => {
            try {
              await generarPdfCertificado(armarCertificado({
                titular: { nombre: titular, rut: cuentaActual?.rut || pupilosActivos[0]?.rut || '', esSocio, cuenta: cuentaActual || {} },
                pupilos: pupilosActivos,
                pagos: pagosMensualidadesAdmin || [],
                morosos: morososAdmin || [],
                sociosMorosos: sociosMorosos || [],
              }));
            } catch (error) {
              showToast({ message: `No se pudo generar el certificado: ${error.message}`, type: 'error' });
            }
          }}
        >
          <FileText size={14} /> Certificado de pagos (PDF)
        </button>
      </div>
        </div>
        )}
      </section>

      {!esVistaAdmin && pupilosActivos.length > 0 && (
        <section className="mt-15" aria-label="Certificados">
          <button type="button" className="card pc-cabecera" aria-expanded={certificadosAbierto} onClick={() => setCertificadosAbierto((v) => !v)}>
            <span className="pc-icono" aria-hidden="true"><Award size={22} /></span>
            <span className="pc-texto">
              <strong>Certificados</strong>
              <small>Solicita uno y revisa si está en revisión, emitido o rechazado</small>
            </span>
            {certificadosAbierto ? <ChevronUp size={20} aria-hidden="true" /> : <ChevronDown size={20} aria-hidden="true" />}
          </button>
          {certificadosAbierto && <CertificadosFamilia pupilos={pupilosActivos} morosos={morososAdmin || []} />}
        </section>
      )}
        </>
      ) : (
        <div className="card mt-15 text-center" style={{ padding: '40px 20px', borderRadius: 'var(--radius-lg)' }}>
          <Search size={36} color="var(--gris-secundario)" strokeWidth={1.5} style={{ margin: '0 auto' }} />
          <h3 style={{ margin: '15px 0 8px 0', fontSize: '16px', fontWeight: '900', color: 'var(--texto-heading)' }}>Busca una cuenta para revisar</h3>
          <p style={{ fontSize: '13px', margin: 0, color: 'var(--texto-secundario)', lineHeight: '1.5' }}>
            Usa el buscador de arriba para encontrar por nombre, RUT o correo de un deportista, socio o apoderado.
          </p>
        </div>
      )}

      {/* Barra fija de pago: el botón de enviar comprobante quedaba ~1.500 px
          más abajo de las grillas en un teléfono. Aparece al elegir meses.
          Portal a body porque .ios-main tiene transform (ver KioscoPanel). */}
      {barraPagoVisible && createPortal(
        <div className="barra-pago-fija" role="region" aria-label="Resumen del pago">
          <button
            type="button"
            className="barra-pago-resumen"
            onClick={() => checkoutRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          >
            <span>{[
              mesesCalendarioSeleccionados > 0 ? `${mesesCalendarioSeleccionados} ${mesesCalendarioSeleccionados === 1 ? 'mes' : 'meses'}` : '',
              matriculasAPagar.length > 0 ? 'matrícula' : '',
              repartoAbono.length > 0 ? 'abono' : '',
            ].filter(Boolean).join(' + ')} · ver detalle</span>
            <strong>${Number(totalFinalPagar || 0).toLocaleString('es-CL')}</strong>
          </button>
          <button
            type="button"
            className="barra-pago-cta"
            disabled={subiendoComprobante}
            onClick={abrirRevision}
          >
            <Camera size={18} aria-hidden="true" />
            {subiendoComprobante ? 'Enviando…' : 'Revisar y enviar'}
          </button>
        </div>,
        document.body
      )}

      {revisionAbierta && !comprobanteSubido && bloquesPago.length > 0 && (
        <RevisionPago
          bloques={bloquesPago}
          comprobantes={comprobantesPorCuenta}
          cuentasSinComprobante={cuentasSinComprobante}
          error={errorComprobante}
          enviando={subiendoComprobante}
          onAgregar={agregarComprobantes}
          onQuitarComprobante={quitarComprobante}
          onEnviar={enviarPago}
          onCerrar={() => setRevisionAbierta(false)}
        />
      )}
    </div>
  );
}

export default PerfilTesoreriaPanel;
