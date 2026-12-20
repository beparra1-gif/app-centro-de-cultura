import { lazy, Suspense, useState, useEffect, useRef } from 'react';
import './App.css';
import { 
  Home, User, Trophy, CreditCard, Shirt, CheckCircle, Bell, LogOut, 
  Settings, LayoutGrid, List, Star, Target, MapPin, 
  Brain, PlayCircle, BookOpen, Video, Users, HeartPulse,
  Save, Monitor, Activity, ArrowRight, ArrowLeft, AlertTriangle, 
  FileText, Flag, QrCode, Lock, Camera, ChevronRight, ChevronLeft, 
  ShieldAlert, Zap, Clock, FileDown, RefreshCw,
  History, CheckSquare,
  XSquare, UserPlus, CalendarClock, Info
} from 'lucide-react';
import { 
  Radar, RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis, ResponsiveContainer 
} from 'recharts';
import * as api from './api/client';
import { nextId } from './utils/runtimeId';
import { calcularCuotaDeportistasFamilia, noDebeMensualidad, obtenerCuotaJugador, setHistorialTarifas } from './utils/beca';
import { agruparFamilias } from './utils/hermanos';
import { setPantallaParaErrores } from './utils/reportarError';
import { mapearJugadorAPupilo, obtenerNumeroCamisetaJugador, obtenerAnioNacimientoJugador } from './utils/pupiloMapper';
import SkeletonLoaderPanel from './components/SkeletonLoaderPanel';
import ApiStatusBanner from './components/ApiStatusBanner';
import ToastContainer from './components/ToastContainer';
import ConfirmDialog from './components/ConfirmDialog';
import CitacionesPendientesModal from './components/CitacionesPendientesModal';
import NavegacionAdmin from './components/NavegacionAdmin';
import { seccionesVisibles, seccionActiva } from './utils/seccionesAdmin';
import GestionDeportistasStaff from './components/GestionDeportistasStaff';
import { showToast } from './utils/toast';
import { confirmAction } from './utils/confirmDialog';
import { esNuestroClub } from './utils/logoResolver';
import LogoAvatar from './components/LogoAvatar';
import { estiloTema, temaDeEquipo } from './utils/coloresEquipo';
import { cuentasDemo } from './data/demoAccounts';
import { fechaLocalISO, hoyLocalISO, partesFechaCalendario } from './utils/fechas';
import { esPagoMatricula, resumirAbonosMes } from './utils/abonosMes';
import useIntervaloVisible from './utils/useIntervaloVisible';
import useModalAccesible from './utils/useModalAccesible';
import { soloActivos } from './utils/estadoActivo';
import { ANIO_INFORME, construirInformeDeportistas } from './utils/informeDeuda';
import {
  ANIO_COBRO, ANIO_INICIO_COBRO, aniosConCobro, claveMesAnio, limiteMesDeudaDe, primerMesMensualidad, resumenMatricula, setValoresMatricula,
} from './utils/anioCobro';
import { observarEtiquetas } from './utils/etiquetasAccesibles';
import PagoRapidoMuro from './components/PagoRapidoMuro';
import { anioMasAntiguo, matriculasDeLineas, mesesANumeros, resumirDeudaFamilia } from './utils/deudaFamilia';
import PrimerIngresoModal from './components/PrimerIngresoModal';
import { VERSION_AVISO } from './legal/avisoPrivacidad';
import {
  getColorUrgencia,
} from './utils/appHelpers';
import {
  MODULOS_ACCESO,
  ROLES_BASE,
  obtenerPermisosEfectivos,
  obtenerPermisosBasePorRol,
  puedeVerModulo,
  normalizarRol,
} from './security/accessControl';

const ComunicacionesPanel = lazy(() => import('./components/ComunicacionesPanel'));
const KioscoPanel = lazy(() => import('./components/KioscoPanel'));
const CanchaEntrenamientosPanel = lazy(() => import('./components/CanchaEntrenamientosPanel'));
const SuperAdminPanel = lazy(() => import('./components/SuperAdminPanel'));
const MesaControlPanel = lazy(() => import('./components/MesaControlPanel'));
const TorneosPanel = lazy(() => import('./components/TorneosPanel'));
const TorneoMuro = lazy(() => import('./components/TorneoMuro'));
const PerfilTesoreriaPanel = lazy(() => import('./components/PerfilTesoreriaPanel'));
const StaffAsistenciaPanel = lazy(() => import('./components/StaffAsistenciaPanel'));
const AcademiaPanel = lazy(() => import('./components/AcademiaPanel'));
const TarjetaJugadorPanel = lazy(() => import('./components/TarjetaJugadorPanel'));
const PaseTorneoPanel = lazy(() => import('./components/PaseTorneoPanel'));
const ModoSimplePanel = lazy(() => import('./components/ModoSimplePanel'));
const PushToast = lazy(() => import('./components/PushToast'));
const PushHistorialModal = lazy(() => import('./components/PushHistorialModal'));
const WhatsAppPanel = lazy(() => import('./components/WhatsAppPanel'));
const WhatsAppHistorialModal = lazy(() => import('./components/WhatsAppHistorialModal'));
const SettingsPanel = lazy(() => import('./components/SettingsPanel'));
const OnboardingModal = lazy(() => import('./components/OnboardingModal'));
const PublicFacadePanel = lazy(() => import('./components/PublicFacadePanel'));
const ComunicacionFormPanel = lazy(() => import('./components/ComunicacionFormPanel'));
const NotificationsPanel = lazy(() => import('./components/NotificationsPanel'));
const SearchPanel = lazy(() => import('./components/SearchPanel'));
const NotificationHistoryPanel = lazy(() => import('./components/NotificationHistoryPanel'));

// Año de cobro en curso (utils/anioCobro): se pide su histórico de UTM y,
// desde 2027, también el del año anterior para lo que quedó adeudado.
const ANIO_OBJETIVO_TESORERIA = ANIO_COBRO;

// ==========================================
// 2. COMPONENTE PRINCIPAL (APP)
// ==========================================
function App() {
  const UI_RELEASE_TAG = '2026-07-11-rut-selection-fix';
  void UI_RELEASE_TAG;
  const SESSION_STORAGE_KEY = 'ccf.auth.session.v1';

  // --- ESTADOS: GLOBAL Y TEMA ---
  const temaOscuro = false;
  const [isAppLoading, setIsAppLoading] = useState(false); // Skeleton Loaders
  
  // --- ESTADOS: NAVEGACIÓN Y LOGIN ---
  const [rolUsuario, setRolUsuario] = useState(null);
  const [pantallaActiva, setPantallaActiva] = useState('comunicaciones');
  // Modo Fácil (letra grande, 3 botones): persiste en localStorage, no en la
  // cuenta — pensado para un dispositivo compartido de la familia donde el
  // abuelo/abuela siempre usa el mismo teléfono/tablet. Se activa/desactiva
  // desde Configuración > Mi Perfil, o con el botón "Salir" dentro del modo.
  const [modoSimple, setModoSimple] = useState(() => {
    try { return window.localStorage.getItem('modoSimple') === 'true'; } catch { return false; }
  });
  useEffect(() => {
    try { window.localStorage.setItem('modoSimple', modoSimple ? 'true' : 'false'); } catch { /* localStorage no disponible (modo privado, etc.) */ }
  }, [modoSimple]);
  const [showModalSalir, setShowModalSalir] = useState(false);
  const [mostrarFormularioLogin, setMostrarFormularioLogin] = useState(false);
  const [tipoLoginSeleccionado, setTipoLoginSeleccionado] = useState('');
  const [rutInput, setRutInput] = useState('');
  // El login pidió crear la clave con un código enviado al correo
  // (USAR_CODIGO_CORREO): PublicFacadePanel abre directo el paso del código.
  const [codigoCorreoPendiente, setCodigoCorreoPendiente] = useState(null);
  const [passInput, setPassInput] = useState('');

  // --- ESTADOS: MULTI-PUPILO Y NOTIFICACIONES (PREMIUM) ---
  const [pupiloActivo, setPupiloActivo] = useState(null);
  
  // --- ESTADOS: ONBOARDING ---
  const [isOnboarding, setIsOnboarding] = useState(false);
  const [onboardingStep, setOnboardingStep] = useState(1);
  const [onboardingProgress, setOnboardingProgress] = useState(0);
  const [rolUsuarioTemporal, setRolUsuarioTemporal] = useState(null);
  const [onboardingPassword, setOnboardingPassword] = useState('');
  const [onboardingPasswordConfirm, setOnboardingPasswordConfirm] = useState('');
  const [onboardingCuenta, setOnboardingCuenta] = useState(null);
  const [onboardingPasswordActual, setOnboardingPasswordActual] = useState('');
  const [onboardingCuentaDetalle, setOnboardingCuentaDetalle] = useState(null);
  const [onboardingCamposPendientes, setOnboardingCamposPendientes] = useState([]);
  const [onboardingPerfilDraft, setOnboardingPerfilDraft] = useState({
    nombres: '',
    apellido_paterno: '',
    apellido_materno: '',
    telefono: '',
    direccion: '',
    comuna: '',
    foto_perfil_url: '',
  });
  const [onboardingSubiendoFoto, setOnboardingSubiendoFoto] = useState(false);
  const [sesionHidratada, setSesionHidratada] = useState(false);
  const [sesionToken, setSesionToken] = useState(null);

  // --- ESTADOS: GAMIFICACIÓN Y PERFIL ---
  // Antes escalares (un solo quiz "activo" global) — con varios quiz
  // simultáneos filtrados por categoría, cada uno lleva su propio estado de
  // respuesta: { [quizId]: { opcionSeleccionada, completado } }.
  const [respuestasQuiz, setRespuestasQuiz] = useState({});
  const [animacionXP, setAnimacionXP] = useState(false); // Efecto Partículas

  // --- ESTADOS: MURO Y RRSS ---
  const [vistaMuro, setVistaMuro] = useState('noticias'); 
  const [vistaPublica, setVistaPublica] = useState('inicio');
  const [respuestaCitacion, setRespuestaCitacion] = useState(null); 
  const [alertasPublicadas, setAlertasPublicadas] = useState([]);

  // --- ESTADOS: MESA FIBA AVANZADA (PREMIUM) ---
  const [liveScore, setLiveScore] = useState({ 
    ptsLocal: 0, ptsVisita: 0, faltasLocal: 0, faltasVisita: 0, 
    periodo: 1, reloj: "10:00", timeoutsLocal: 3, timeoutsVisita: 3, flecha: 'LOCAL',
    equipoLocalNombre: 'Centro de Cultura Física',
    equipoVisitaNombre: 'Visitante',
    equipoLocalLogoUrl: '/logos/club-logo.png',
    equipoVisitaLogoUrl: '',
    competenciaNombre: '',
    competenciaLogoUrl: '',
    canchaSede: '',
  });
  const [jugadorSeleccionadoLive, setJugadorSeleccionadoLive] = useState(null);
  const [playByPlay, setPlayByPlay] = useState([]); 
  const [notaScouting, setNotaScouting] = useState('');
  const [modoChromaKey, setModoChromaKey] = useState(false); // Para Streaming OBS
  
  // --- ESTADOS: FASE 5 - NOTIFICACIONES, BÚSQUEDA Y REPORTES ---
  const [notificaciones, setNotificaciones] = useState([]);
  const [mostrarNotificaciones, setMostrarNotificaciones] = useState(false);
  const [busquedaGlobal, setBusquedaGlobal] = useState('');
  const [resultadosBusqueda, setResultadosBusqueda] = useState({ comunicaciones: [], comentarios: [], usuarios: [] });
  const [mostrarBusqueda, setMostrarBusqueda] = useState(false);
  const [vistaReportes, setVistaReportes] = useState('engagement'); // engagement, comentaristas, comunicaciones-top
  const [cuentasIncompletas, setCuentasIncompletas] = useState([]);
  const [cuentasAdmin, setCuentasAdmin] = useState([]);
  const [jugadoresAdmin, setJugadoresAdmin] = useState([]);
  // Espejo en ref de cuentasAdmin/jugadoresAdmin para leer el valor SIEMPRE
  // fresco dentro del intervalo de poll de abajo — un useEffect con deps [],
  // que nunca se vuelve a crear, atraparía estas dos variables en el valor
  // que tenían en el primer render (closure obsoleta) si se leyeran directo.
  const cuentasAdminRef = useRef(cuentasAdmin);
  const jugadoresAdminRef = useRef(jugadoresAdmin);
  // Nombres accesibles para campos y botones de ícono (ver utils/etiquetasAccesibles).
  useEffect(() => observarEtiquetas(), []);
  useEffect(() => { cuentasAdminRef.current = cuentasAdmin; }, [cuentasAdmin]);
  useEffect(() => { jugadoresAdminRef.current = jugadoresAdmin; }, [jugadoresAdmin]);
  // Valor real de UTM (última consultada al backend, que a su vez la trae de
  // mindicador.cl) para calcular la cuota socio (0.3 UTM) — null hasta que
  // cargarDatos() la traiga la primera vez; los cálculos usan un fallback
  // fijo mientras tanto para no romperse en el primer render.
  const [utmVigente, setUtmVigente] = useState(null);

  // Valor de UTM de corte POR MES, no solo el vigente hoy — un socio que
  // debe junio+julio+agosto debe la suma de 3 cuotas distintas (0,3 UTM del
  // corte de CADA mes), no 3 veces la cuota de hoy. `porMes` = { 1: valor, 2: valor, ... }.
  const [utmHistorico, setUtmHistorico] = useState({});
  // Mismo motivo que cuentasAdminRef/jugadoresAdminRef arriba: el poll de
  // pagos (recargarPagosMensualidades, setInterval con deps: []) necesita el
  // valor de UTM MÁS RECIENTE, no el que había en el primer render.
  const utmVigenteRef = useRef(utmVigente);
  const utmHistoricoRef = useRef(utmHistorico);
  useEffect(() => { utmVigenteRef.current = utmVigente; }, [utmVigente]);
  useEffect(() => { utmHistoricoRef.current = utmHistorico; }, [utmHistorico]);
  // UTM por mes del año anterior (cuota de socio adeudada de ese año).
  const [utmAnterior, setUtmAnterior] = useState({});
  const utmAnteriorRef = useRef(utmAnterior);
  useEffect(() => { utmAnteriorRef.current = utmAnterior; }, [utmAnterior]);

  // --- ESTADOS: FASE 6 - REPORTES AVANZADOS, PDF, GRÁFICOS ---
  const [historialNotificaciones, setHistorialNotificaciones] = useState([]);
  const [mostrarHistorialNotif, setMostrarHistorialNotif] = useState(false);
  const [filtroReporteFecha, setFiltroReporteFecha] = useState('mes'); // mes, semana, todos
  const [filtroReporteRama, setFiltroReporteRama] = useState('General'); // General, Femenina, Masculina
  const [vistaGraficos, setVistaGraficos] = useState('pie'); // pie, bar, line

  // --- ESTADOS: FASE 7 - DASHBOARD SALUD + ALERTAS INTELIGENTES ---
  const [alertas, setAlertas] = useState([]);
  const [saludDelSistema, setSaludDelSistema] = useState({});
  const [vistaSaludTab, setVistaSaludTab] = useState('dashboard'); // dashboard, alertas, timeline

  // --- ESTADOS: FASE 8 - NOTIFICACIONES PUSH EN TIEMPO REAL ---
  const [pushNotificaciones, setPushNotificaciones] = useState([]);
  const [badgeCount, setBadgeCount] = useState(0);
  const [mostrarHistorialPush, setMostrarHistorialPush] = useState(false);
  const [preferenciasSonido, setPreferenciasSonido] = useState({
    habilitado: true,
    sonidoAlerta: 'sistema',
    sonidoNotif: 'tono',
    vibración: true,
    volumen: 80
  });
  const [historialPushTotal, setHistorialPushTotal] = useState([]);

  // --- ESTADOS: FASE 9 - INTEGRACIÓN WHATSAPP + WEBHOOKS ---
  const [contactosWhatsApp, setContactosWhatsApp] = useState([]);
  const [historialWhatsApp, setHistorialWhatsApp] = useState([]);
  const [mostrarWhatsAppPanel, setMostrarWhatsAppPanel] = useState(false);
  const [nuevoContactoWA, setNuevoContactoWA] = useState({ nombre: '', numero: '' });
  const [templateMensaje, setTemplateMensaje] = useState('alerta'); // alerta, pago, confirmacion, general
  const [mensajeCustomWA, setMensajeCustomWA] = useState('');
  const [mostrarHistorialWA, setMostrarHistorialWA] = useState(false);
  const [phoneNumberToValidate, setPhoneNumberToValidate] = useState('');
  const [webhookRespuestas, setWebhookRespuestas] = useState([]);
  
  // --- ESTADOS: STAFF TÉCNICO (DT) ---
  const [vistaStaff, setVistaStaff] = useState('asistencia'); // asistencia, evaluacion, historial
  // Deep-link "Evaluar" desde la ficha del jugador (staff) hacia Academia >
  // Evaluar, con ese jugador ya preseleccionado — AcademiaPanel/StaffEvaluacionPanel
  // lo consumen y avisan de vuelta (limpiarRutParaEvaluar) para no re-disparar
  // la preselección en cada render mientras el staff sigue en esa pantalla.
  const [rutParaEvaluar, setRutParaEvaluar] = useState(null);
  const [filtroRamaStaff, setFiltroRamaStaff] = useState('Masculina');

  const [rosterEquipo, setRosterEquipo] = useState([]);
  
  const [evalTiro, setEvalTiro] = useState(70);
  const [evalDefensa, setEvalDefensa] = useState(70);
  const [evalFisico, setEvalFisico] = useState(70);
  const [evalTactico, setEvalTactico] = useState(70);
  const [notasEvaluacion, setNotasEvaluacion] = useState({ fortaleza: '', mejora: '', metas: '' });

  // --- ESTADOS: TESORERÍA Y VALIDACIONES ---
  // mesesSeleccionados es { [rutPupilo]: number[] } — cada pupilo tiene su
  // propia selección de meses en la grilla "Mensualidad Deportista" (antes
  // era un arreglo plano compartido entre todas las tarjetas de pupilo).
  const [mesesSeleccionados, setMesesSeleccionados] = useState({});
  // Meses de cuota socio a dejar marcados al abrir Mi Cuenta desde el Muro.
  const [mesesSocioIniciales, setMesesSocioIniciales] = useState([]);
  const [matriculasIniciales, setMatriculasIniciales] = useState([]);
  // La preselección vale solo para esa visita a Mi Cuenta.
  const [pantallaPreseleccion, setPantallaPreseleccion] = useState(pantallaActiva);
  if (pantallaPreseleccion !== pantallaActiva) {
    setPantallaPreseleccion(pantallaActiva);
    if (pantallaActiva !== 'perfil' && mesesSocioIniciales.length) setMesesSocioIniciales([]);
    if (pantallaActiva !== 'perfil' && matriculasIniciales.length) setMatriculasIniciales([]);
  }
  const [tipoPago, setTipoPago] = useState('completo'); 
  const [montoAbono, setMontoAbono] = useState('');
  const [comprobanteSubido, setComprobanteSubido] = useState(false);
  const [pagosPendientesAdmin, setPagosPendientesAdmin] = useState([]);
  const [pagosMensualidadesAdmin, setPagosMensualidadesAdmin] = useState([]);
  const [partidosResumen, setPartidosResumen] = useState([]);
  const [morososAdmin, setMorososAdmin] = useState([]);
  const [sociosMorosos, setSociosMorosos] = useState([]);
  // Cuenta del usuario logueado (GET /api/cuentas/:id, autoservicio). Una
  // familia no puede leer GET /api/cuentas (solo admin), así que sin esto su
  // propia condición de socio (es_socio, fecha_ingreso_socio, montos) no
  // llegaba a Tesorería: el socio no veía su grilla ni su deuda de socio.
  const [cuentaPropia, setCuentaPropia] = useState(null);
  const cuentaPropiaRef = useRef(null);
  useEffect(() => {
    cuentaPropiaRef.current = cuentaPropia;
  }, [cuentaPropia]);
  // Lista de cuentas para calcular socios morosos: la completa (admin) o, si
  // no hay, la propia cuenta de la familia.
  const cuentasParaSocios = (lista) => (
    Array.isArray(lista) && lista.length > 0 ? lista : (cuentaPropiaRef.current ? [cuentaPropiaRef.current] : [])
  );
  const [materialesAcademia, setMaterialesAcademia] = useState([]);
  const [pizarrasAcademia, setPizarrasAcademia] = useState([]);
  const [quizList, setQuizList] = useState([]);

  // Kiosco POS: el panel ahora es autocontenido (fetch propio a /api/kiosco-*),
  // ver src/components/KioscoPanel.jsx — ya no vive acá como estado prop-drilled.

  // --- ESTADOS: SUPER ADMIN (MODO DIOS) ---
  const [vistaAdmin, setVistaAdmin] = useState('inicio');
  // Pantalla actual para los reportes de error (Panel → Errores recientes).
  useEffect(() => {
    setPantallaParaErrores(pantallaActiva === 'admin_dashboard' ? `admin/${vistaAdmin}` : pantallaActiva);
  }, [pantallaActiva, vistaAdmin]);
  // Al cambiar de pantalla o de sección, la nueva parte desde arriba (antes
  // quedaba con el scroll de la anterior y se abría a media página).
  useEffect(() => {
    document.querySelector('.ios-main')?.scrollTo?.({ top: 0 });
  }, [pantallaActiva, vistaAdmin]);
  const [logAuditoria, setLogAuditoria] = useState([]);
  const [jugadoresVisitaAdmin, setJugadoresVisitaAdmin] = useState([]);
  const [usuarioAutenticado, setUsuarioAutenticado] = useState(null);
  // "No tengo correo / Ahora no" en el paso de registrar correo: vale solo
  // para esta sesión (se vuelve a pedir en el siguiente ingreso).
  const [correoOmitidoSesion, setCorreoOmitidoSesion] = useState(false);

  const [destinatarios, setDestinatarios] = useState({ admin: false, staff: false, socios: true, apoderados: true, deportistas: true });

  const [busquedaPermisos, setBusquedaPermisos] = useState('');
  const [filtroRolPermisos, setFiltroRolPermisos] = useState('Todos');
  const [permisosPorUsuario, setPermisosPorUsuario] = useState({});
  const [guardandoCuentaId, setGuardandoCuentaId] = useState(null);

  const perfilesPermisosFallback = [];

  const matrixPermisosBase = (Array.isArray(cuentasAdmin) && cuentasAdmin.length > 0 ? cuentasAdmin : perfilesPermisosFallback).map((usuario) => {
    const idUsuario = usuario.id ?? usuario.id_usuario ?? usuario.id_cuenta ?? usuario.rut ?? usuario.correo;
    const rolUsuarioBase = normalizarRol(usuario.perfil_principal || usuario.rol || usuario.rol_usuario || 'jugador');
    const overridePersistido = (usuario.permisos_override && typeof usuario.permisos_override === 'object') ? usuario.permisos_override : {};
    const permisosEfectivos = obtenerPermisosEfectivos({
      rol: rolUsuarioBase,
      // El override real guardado en la cuenta es la base; permisosPorUsuario
      // solo trae ediciones de ESTA sesión que todavía no se guardan — sin
      // mezclar el persistido, la matriz se veía como el rol base puro cada
      // vez que se recargaba la página, aunque la cuenta sí tuviera overrides.
      override: { ...overridePersistido, ...(permisosPorUsuario[idUsuario] || {}) },
    });

    return {
      id: idUsuario,
      nombre: usuario.nombre || `${usuario.nombres || ''} ${usuario.apellido_paterno || ''}`.trim() || usuario.correo || 'Sin nombre',
      rol: rolUsuarioBase,
      permisos: permisosEfectivos,
    };
  });

  // Cuentas cuyo override en memoria todavía no se mandó a guardar — el
  // panel de permisos (header y pestaña Ajustes) usa esto para mostrar el
  // botón "Guardar cambios" solo donde hace falta.
  const cuentasConCambiosPendientes = new Set(
    Object.keys(permisosPorUsuario).filter((id) => Object.keys(permisosPorUsuario[id] || {}).length > 0)
  );

  // Referencia de solo lectura de qué módulos trae cada rol por defecto —
  // reemplaza lo único útil que tenía la extinta pestaña "Demo". Los roles
  // en sí siguen fijos en código (ver ROLES_BASE), esto no los edita.
  const rolesBaseInfo = Object.keys(ROLES_BASE)
    .filter((rol) => rol !== 'superadmin') // 'super_admin' ya cubre el alias
    .map((rol) => ({
      rol,
      etiqueta: rol.charAt(0).toUpperCase() + rol.slice(1).replace(/_/g, ' '),
      modulos: ROLES_BASE[rol].map((moduloId) => MODULOS_ACCESO.find((m) => m.id === moduloId)?.etiqueta || moduloId),
    }));

  // Guarda el override de UNA cuenta puntual desde el panel de permisos
  // (header ⚙️ o pestaña Ajustes) — mismo diff que getPermisosPersistibles
  // en SuperAdminPanel.jsx, pero calculado acá porque este panel edita
  // varias cuentas a la vez, no una sola en edición.
  const guardarPermisosDeCuenta = async (cuentaId) => {
    const entry = matrixPermisosBase.find((u) => u.id === cuentaId);
    if (!entry) return;

    const base = obtenerPermisosBasePorRol(entry.rol);
    const diff = {};
    MODULOS_ACCESO.forEach((modulo) => {
      const baseVal = Boolean(base[modulo.id]);
      const effectiveVal = Boolean(entry.permisos[modulo.id]);
      if (effectiveVal !== baseVal) diff[modulo.id] = effectiveVal;
    });

    setGuardandoCuentaId(cuentaId);
    try {
      await guardarCuentaAdmin({ permisos_override: diff }, cuentaId);
      setPermisosPorUsuario((prev) => {
        const next = { ...prev };
        delete next[cuentaId];
        return next;
      });
      showToast({ message: 'Permisos guardados.', type: 'success' });
    } catch (error) {
      showToast({ message: error.message || 'No se pudieron guardar los permisos.', type: 'error' });
    } finally {
      setGuardandoCuentaId(null);
    }
  };

  // --- ESTADOS: VISTAS Y CONFIGURACIÓN ---
  const [pagoViewMode, setPageViewMode] = useState('grid'); // grid | list
  const [showSettings, setShowSettings] = useState(false); // Panel de configuración
  // Escape cierra paneles flotantes y el modal de salida (ver useModalAccesible).
  useModalAccesible(showSettings, () => setShowSettings(false), { bloquearFondo: false });
  useModalAccesible(mostrarNotificaciones, () => setMostrarNotificaciones(false), { bloquearFondo: false });
  useModalAccesible(showModalSalir, () => setShowModalSalir(false));
  const [mostrarFormComunicaciones, setMostrarFormComunicaciones] = useState(false);
  const [comunicaciones, setComunicaciones] = useState([]);
  const [encuestas, setEncuestas] = useState([]);
  const [formCom, setFormCom] = useState({ titulo: '', mensaje: '', audiencia: ['deportistas'], rama: 'General', categoria: 'General', tipo: 'Aviso', urgencia: 'Media', solicita_asistencia: false });
  const [comentariosUI, setComentariosUI] = useState({}); // {comId: [{id, usuario, texto, timestamp, respuestas: [], likes}, ...]}
  const [formComentario, setFormComentario] = useState({}); // {comId: 'texto', comId_respuesta_parentId: 'texto'}
  const [mostrarFormComentario, setMostrarFormComentario] = useState({}); // {comId: true/false}
  const [apiOffline, setApiOffline] = useState(false);
  const [apiRetrying, setApiRetrying] = useState(false);
  const [apiStatusMessage, setApiStatusMessage] = useState('');
  const [appVersionState, setAppVersionState] = useState({
    checking: false,
    hasUpdate: false,
    isLatest: true,
    currentBuild: '',
    latestBuild: '',
    error: '',
    lastCheckedAt: null,
  });
  const settingsButtonRef = useRef(null);
  const notificationsButtonRef = useRef(null);
  const settingsPanelRef = useRef(null);
  const notificationsPanelRef = useRef(null);
  const appVersionCheckInFlightRef = useRef(false);

  const resolverRolPrincipal = (rolBase = '', usuario = null) => {
    const candidatos = [
      usuario?.perfil_principal,
      usuario?.rol,
      ...(Array.isArray(usuario?.access_profiles) ? usuario.access_profiles : []),
      rolBase,
    ]
      .map((rol) => normalizarRol(rol))
      .filter(Boolean);

    const prioridadRoles = [
      'super_admin',
      'admin',
      'staff',
      'mesa',
      'directiva',
      'socio_apoderado',
      'socio-apoderado',
      'socio',
      'apoderado',
      'jugador',
      'visita',
    ];

    const rolPriorizado = prioridadRoles.find((rol) => candidatos.includes(rol));
    return rolPriorizado || normalizarRol(rolBase || usuario?.rol || 'jugador');
  };

  // El muro de "Últimos Resultados" (ComunicacionesPanel/PublicFacadePanel)
  // siempre se narra desde la perspectiva del club ("GANAMOS"/"PERDIMOS") —
  // no sirve para partidos entre dos equipos rivales que se cargan solo para
  // llevar la tabla de posiciones completa de un torneo externo (Torneos ya
  // los muestra sin ese sesgo). Se filtran acá para que no aparezcan en el
  // muro general con un marco que no corresponde. Usa la misma detección
  // centralizada que LogoPicker (reconoce "CCF" y variantes, no solo el
  // nombre completo) — antes este archivo tenía su propio regex más
  // estricto, así que un equipo cargado como "CCF" quedaba afuera del muro
  // aunque el resto de la app sí lo reconociera como el club.
  const esEquipoPropio = (nombre = '') => esNuestroClub(nombre);

  const mapPartidosResumen = (partidosLiveRes = []) => {
    return (Array.isArray(partidosLiveRes) ? partidosLiveRes : [])
      // publicado === false: se cargó solo para la tabla de posiciones, el
      // club decidió no destacarlo como noticia en el muro.
      // Entra si juega el club o si se publicó desde Partidos y resultados con
      // una audiencia elegida (aunque CCF no juegue). El fixture automático de
      // torneos (sin audiencia) queda en el muro del torneo.
      .filter((p) => p.publicado !== false && (esEquipoPropio(p.equipo_local) || esEquipoPropio(p.equipo_visitante) || p.audiencia))
      // Un próximo partido que ya pasó y nunca se cerró no se sigue anunciando.
      .filter((p) => p.estado_juego !== 'pendiente' || String(p.fecha_hora || '').slice(0, 10) >= fechaLocalISO(new Date(Date.now() - 86400000)))
      // Los próximos van primero (el más cercano arriba), luego los resultados.
      .sort((a, b) => (a.estado_juego === 'pendiente') === (b.estado_juego === 'pendiente')
        ? (a.estado_juego === 'pendiente' ? String(a.fecha_hora).localeCompare(String(b.fecha_hora)) : 0)
        : (a.estado_juego === 'pendiente' ? -1 : 1))
      .map((p, idx) => {
        // El bracket automático puede tocarnos jugar de local o de visita
        // según cómo cayó el cruce — "miEquipo"/"equipoLocalNombre" siempre
        // deben ser NUESTRO lado (el que se muestra a la izquierda de la
        // tarjeta), sin importar de qué lado quedamos en la fila real.
        const juegaClub = esEquipoPropio(p.equipo_local) || esEquipoPropio(p.equipo_visitante);
        // Si CCF no juega, el local va a la izquierda como en la planilla.
        const jugamosDeLocal = esEquipoPropio(p.equipo_local) || !juegaClub;
        const nombreMio = jugamosDeLocal ? p.equipo_local : p.equipo_visitante;
        const logoMio = jugamosDeLocal ? p.logo_local_url : p.logo_visitante_url;
        const ptsMios = jugamosDeLocal ? p.pts_local : p.pts_visitante;
        const nombreDelRival = jugamosDeLocal ? p.equipo_visitante : p.equipo_local;
        const logoDelRival = jugamosDeLocal ? p.logo_visitante_url : p.logo_local_url;
        const ptsDelRival = jugamosDeLocal ? p.pts_visitante : p.pts_local;
        return {
          id: p.id_partido || idx + 1,
          rama: p.rama || ((p.categoria_rama || '').toLowerCase().includes('femen') ? 'Femenina' : 'Masculina'),
          categoria: p.categoria || p.categoria_rama || 'General',
          torneo: p.torneo_nombre || p.competencia_nombre || 'Partido oficial',
          torneoLogoUrl: p.torneo_logo_url || p.logo_torneo_url || '',
          fechaISO: p.fecha_hora || null,
          fecha: p.fecha_hora ? new Date(p.fecha_hora).toLocaleDateString('es-CL') : 'Sin fecha',
          proximo: p.estado_juego === 'pendiente',
          hora: p.hora_partido || '',
          aficheUrl: p.afiche_url || '',
          linkTransmision: p.link_transmision_vivo || '',
          juegaClub,
          cuartos: (Array.isArray(p.cuartos) ? p.cuartos : []).map((q) => (jugamosDeLocal ? { mio: Number(q.l) || 0, rival: Number(q.v) || 0 } : { mio: Number(q.v) || 0, rival: Number(q.l) || 0 })),
          ubicacion: p.cancha_sede || '',
          miEquipo: Number(ptsMios || 0),
          rival: Number(ptsDelRival || 0),
          nombreRival: nombreDelRival || 'Rival',
          equipoLocalNombre: nombreMio || 'Centro de Cultura Física',
          equipoLocalLogoUrl: logoMio || '/logos/club-logo.png',
          equipoVisitaLogoUrl: logoDelRival || '',
          rivalLogoUrl: logoDelRival || '',
        };
      });
  };

  const mapComunicacionesResumen = (comunicacionesRes = []) => {
    return (Array.isArray(comunicacionesRes) ? comunicacionesRes : []).map((c) => ({
      id: c.id,
      TITULO: c.titulo,
      CUERPO_TEXTO: c.cuerpo_texto,
      FECHA: c.created_at ? new Date(c.created_at).toLocaleDateString('es-CL') : new Date().toLocaleDateString('es-CL'),
      TIPO_COMUNICADO: c.tipo,
      rama: c.rama,
      categoria: c.categoria,
      urgencia: c.urgencia,
      solicita_asistencia: c.solicita_asistencia,
      reacciones: c.reacciones || {},
      mi_reaccion: c.mi_reaccion || null,
      asistencias: c.asistencias || [],
      citacion_id: c.citacion_id || null,
      convocatoria_ruts: c.convocatoria_ruts || [],
      convocatoria_alertas_morosidad: c.convocatoria_alertas_morosidad || [],
      responsable_nombre: c.responsable_nombre || '',
      responsable_rol: c.responsable_rol || '',
      categorias_objetivo: Array.isArray(c.categorias_objetivo) ? c.categorias_objetivo : [],
      creado_por: c.creado_por || '',
      academia_video_id: c.academia_video_id || null,
      activo: c.activo !== false,
      publica: c.publica === true,
    }));
  };

  useEffect(() => {
    try {
      const sesionRaw = window.localStorage.getItem(SESSION_STORAGE_KEY);
      if (sesionRaw) {
        const sesion = JSON.parse(sesionRaw);
        // Para SuperAdmin, no verificar expiración - mantener sesión indefinidamente
        if (sesion?.rol && sesion?.usuario) {
          const rolNormalizado = resolverRolPrincipal(sesion.rol, sesion.usuario);

          // Una sesión de un rol autenticado (no invitado) sin token es una sesión
          // corrupta/vieja (p. ej. guardada antes de un fix de login): sin token todos
          // los fetches protegidos devuelven 401 en silencio y la app queda "logueada"
          // pero sin poder traer ningún dato. Se descarta en vez de restaurarla.
          if (rolNormalizado !== 'visita' && !sesion.token) {
            window.localStorage.removeItem(SESSION_STORAGE_KEY);
          } else {
            setRolUsuario(rolNormalizado);
            setUsuarioAutenticado({
              ...sesion.usuario,
              rol: resolverRolPrincipal(sesion.usuario?.rol || rolNormalizado, sesion.usuario),
            });
            // Sesiones guardadas antes de fusionar Cancha + Horarios en un
            // solo apartado tenían esos ids como pantallaActiva — se
            // normalizan al nuevo id para no dejar la pantalla en blanco.
            const pantallaGuardada = ['cancha_arriendo', 'horarios_entrenamiento'].includes(sesion.pantallaActiva)
              ? 'cancha_entrenamientos'
              : sesion.pantallaActiva;
            // Mi Cuenta (detalle de lo adeudado) nunca es la pantalla de entrada:
            // la familia parte en el Muro, que solo muestra el aviso pequeño.
            const pantallaEntrada = pantallaGuardada === 'perfil' ? 'comunicaciones' : pantallaGuardada;
            setPantallaActiva(pantallaEntrada || 'comunicaciones');
            setSesionToken(sesion.token || null);
            api.setAuthToken(sesion.token || null);
          }
        }
      }
    } catch {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
    } finally {
      setSesionHidratada(true);
    }
  }, [SESSION_STORAGE_KEY]);

  useEffect(() => {
    if (!sesionHidratada) return;

    if (rolUsuario && usuarioAutenticado) {
      window.localStorage.setItem(
        SESSION_STORAGE_KEY,
        JSON.stringify({
          rol: rolUsuario,
          usuario: usuarioAutenticado,
          pantallaActiva,
          token: sesionToken,
          updatedAt: new Date().toISOString(),
        })
      );
      return;
    }

    // Durante el cambio de clave obligatorio / onboarding, sesionToken ya
    // está seteado (se necesita para las llamadas del propio onboarding, ej.
    // GET /api/cuentas/:id en cargarCuentaOnboarding) pero rolUsuario /
    // usuarioAutenticado recién se completan al terminar el flujo, en
    // iniciarSesionFinal. Sin este guard, este efecto interpretaba ese estado
    // transitorio (token sin rol/usuario todavía) como "sesión cerrada" y
    // limpiaba el token a mitad del onboarding: el siguiente fetch protegido
    // (GET /api/cuentas/:id) volvía 401 y el modal quedaba pegado en el
    // primer paso, sin avanzar tras cambiar la contraseña.
    if (isOnboarding) return;

    api.setAuthToken(null);
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
  }, [rolUsuario, usuarioAutenticado, pantallaActiva, sesionToken, sesionHidratada, SESSION_STORAGE_KEY, isOnboarding]);

  const [nominaCita, setNominaCita] = useState([]);
  const CLAVE_PARTIDO_PENDIENTE = 'ccf-partido-pendiente';
  // ?abrir=citaciones: llega desde el aviso nativo de una citación (ver
  // public/push-sw.js): abre el Muro y la ventana para responder.
  const [abrirCitaciones] = useState(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('abrir') !== 'citaciones') return false;
      params.delete('abrir');
      window.history.replaceState(null, '', `${window.location.pathname}${params.toString() ? `?${params}` : ''}`);
      return true;
    } catch { return false; }
  });
  // ?partido=TOKEN: enlace de WhatsApp de una citación. Se guarda hasta que la
  // persona inicie sesión; recién ahí se abre (solo si le corresponde).
  useState(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const token = params.get('partido');
      if (token) {
        sessionStorage.setItem(CLAVE_PARTIDO_PENDIENTE, token);
        params.delete('partido');
        window.history.replaceState(null, '', `${window.location.pathname}${params.toString() ? `?${params}` : ''}`);
      }
    } catch { /* sin almacenamiento: el enlace abre la app normal */ }
    return null;
  });
  const [citacionEnfocadaId, setCitacionEnfocadaId] = useState(null);

  // ==========================================
  // 3. LÓGICA BASE Y EFECTOS
  // ==========================================

  const construirMorososDesdePagos = (pagos = [], jugadoresTodos = [], cuentas = [], cuentaPorDefecto = null) => {
    // Inactivos/baja no deben ni aparecer como deudores ni contar como
    // hermanos para la tarifa familiar.
    const jugadores = soloActivos(jugadoresTodos);
    const normalizarRutComparacion = (rut = '') => String(rut || '').replace(/\./g, '').replace(/-/g, '').trim().toUpperCase();
    const normalizarCorreo = (correo = '') => String(correo || '').trim().toLowerCase();
    const cuentaPorCorreo = new Map();
    const cuentaPorRut = new Map();
    (cuentas || []).forEach((cuenta) => {
      const correo = normalizarCorreo(cuenta?.correo);
      if (correo) cuentaPorCorreo.set(correo, cuenta);
      const rut = normalizarRutComparacion(cuenta?.rut);
      if (rut) cuentaPorRut.set(rut, cuenta);
    });
    const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    const NOMBRES_MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    // Se recorren todos los años con cobro (2026 … hoy): lo adeudado de un año
    // anterior sigue pendiente hasta pagarse. Meses del año en curso como "Mar";
    // los de años anteriores con su año ("Nov 2026").
    const ANIO_OBJETIVO = ANIO_INICIO_COBRO;
    const anios = aniosConCobro();
    const etiquetaMes = (anio, mes) => (anio === ANIO_COBRO ? NOMBRES_MESES[mes - 1] : `${NOMBRES_MESES[mes - 1]} ${anio}`);
    const pagosMatricula = (pagos || []).filter(esPagoMatricula);

    const getMesNumero = (texto = '') => {
      const normalizado = String(texto || '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      if (!normalizado) return null;
      const token = normalizado.slice(0, 3);
      const idx = MESES.findIndex((m) => m === token);
      return idx >= 0 ? idx + 1 : null;
    };

    const getAnioIngreso = (jugador = {}) => {
      const candidatos = [
        jugador?.anio_ingreso,
        jugador?.año_ingreso,
      ];
      for (const valor of candidatos) {
        const num = Number(valor);
        if (Number.isFinite(num) && num >= 2000 && num <= 2100) return num;
      }

      const fechaIngreso = String(jugador?.fecha_ingreso || '').trim();
      const matchFecha = fechaIngreso.match(/(20\d{2})/);
      if (matchFecha) return Number(matchFecha[1]);

      // Regla de negocio: sin mes/año configurados => enero 2026.
      return ANIO_OBJETIVO;
    };

    const getMesIngreso = (jugador = {}) => {
      const mesDesdeCampo = getMesNumero(jugador?.mes_inicio_cobro || '');
      if (mesDesdeCampo) return mesDesdeCampo;

      // Regla de negocio (confirmada 2026-11-05): se cobra DESDE el mes de
      // ingreso. Misma regla que obtenerInicioCobro (PerfilTesoreriaPanel) y
      // obtenerPrimerMesCobrableJugador (backend).
      const partes = partesFechaCalendario(jugador?.fecha_ingreso);
      if (partes) return partes.mes;

      // Regla de negocio: sin mes/año configurados => enero 2026.
      return 1;
    };

    const parseMesesDePago = (pago = {}) => {
      const textoMeses = String(pago.meses_correspondientes || '').trim();
      if (!textoMeses) return [];

      const anioMatch = textoMeses.match(/(20\d{2})/);
      const anio = anioMatch ? Number(anioMatch[1]) : ANIO_OBJETIVO;

      const partes = textoMeses
        .replace(/20\d{2}/g, '')
        .replace(/[,]/g, ' ')
        .split(/\s+/)
        .map((p) => p.trim())
        .filter(Boolean);

      const candidatos = [];
      partes.forEach((parte) => {
        if (parte.includes('-')) {
          const [inicio, fin] = parte.split('-');
          const mIni = getMesNumero(inicio);
          const mFin = getMesNumero(fin);
          if (mIni && mFin && mIni <= mFin) {
            for (let m = mIni; m <= mFin; m += 1) candidatos.push(m);
            return;
          }
        }

        const mes = getMesNumero(parte);
        if (mes) candidatos.push(mes);
      });

      // Claves "AAAA-MM": cada mes queda en su año.
      return [...new Set(candidatos)].map((m) => claveMesAnio(anio, m));
    };

    const esPagoInvalidoLegacy = (pago = {}) => {
      const monto = Number(pago.monto_total_pagado || 0);
      const meses = String(pago.meses_correspondientes || '').trim();
      const notas = String(pago.notas_tesoreria || '').toLowerCase();
      const sinMes = /^sinmes\b/i.test(meses);
      const correccionLegacy = notas.includes('correccion requerida');
      return (monto <= 0 && sinMes) || (monto <= 0 && correccionLegacy);
    };

    const pagosPorRut = new Map();
    (pagos || []).forEach((pago) => {
      if (esPagoInvalidoLegacy(pago)) return;
      // La cuota de socio se controla aparte (construirSociosMorosos): antes
      // un pago "Mensualidad Socio" guardado con el RUT del hijo saldaba
      // también la mensualidad del deportista de ese mes.
      if (String(pago.concepto_pago || '').trim().toLowerCase().startsWith('mensualidad socio')) return;
      if (esPagoMatricula(pago)) return;
      const rutPagoJugador = normalizarRutComparacion(pago.rut_jugador || '');
      const rutPagoPagador = normalizarRutComparacion(pago.rut_pagos || '');
      const rutPago = rutPagoJugador || rutPagoPagador;
      if (!rutPago) return;
      const mesesPago = parseMesesDePago(pago);
      if (mesesPago.length === 0) return;
      if (!pagosPorRut.has(rutPago)) pagosPorRut.set(rutPago, []);
      pagosPorRut.get(rutPago).push({ ...pago, mesesPago });
    });

    // Agrupa por familia (mismo apoderado, vía rut_apoderado o si falta
    // correo_apoderado) para calcular la tarifa por defecto igual que
    // Tesorería (PerfilTesoreriaPanel): si ningún jugador de la familia trae
    // valor_mensualidad propio, la familia entera comparte la tarifa
    // referencial del club en vez de mostrar el número de meses como si
    // fueran pesos.
    // Incluye hermanos marcados a mano (grupo_familiar) aunque todavía no
    // tengan apoderado: ver src/utils/hermanos.js.
    const familiasPorRut = agruparFamilias(jugadores);
    const obtenerFamilyKey = (jugador = {}) => {
      const rutJugador = normalizarRutComparacion(jugador.rut_jugador || '');
      return familiasPorRut.get(rutJugador) || `jugador:${rutJugador}`;
    };

    const jugadoresPorFamilia = new Map();
    (jugadores || []).forEach((jugador) => {
      const key = obtenerFamilyKey(jugador);
      if (!jugadoresPorFamilia.has(key)) jugadoresPorFamilia.set(key, []);
      jugadoresPorFamilia.get(key).push(jugador);
    });

    const cuotaReferencialPorFamilia = new Map();
    jugadoresPorFamilia.forEach((pupilosFamilia, key) => {
      // La cuenta de la familia: la del primer hermano que tenga apoderado
      // vinculado (en un grupo_familiar puede haber hermanos aún sin él).
      const cuentaFamilia = pupilosFamilia
        .map((p) => cuentaPorRut.get(normalizarRutComparacion(p.rut_apoderado))
          || cuentaPorCorreo.get(normalizarCorreo(p.correo_apoderado)))
        .find(Boolean)
        // Vista familia: todos sus pupilos son de su cuenta aunque la ficha
        // apunte al otro padre o a otro correo (antes perdía la tarifa rebajada
        // y salía con deuda lo que en Tesorería estaba pagado).
        || cuentaPorDefecto;
      const perfilPrincipalFamilia = String(cuentaFamilia?.perfil_principal || cuentaFamilia?.rol || '').toLowerCase();
      const parametrosFamilia = {
        pupilosFamilia,
        // Hijo(s) de socio: tarifa rebajada si la cuenta del apoderado es
        // socia (es_socio), cualquiera sea su perfil.
        // o si la ficha marca "pupilo de socio" (la mayoría de las fichas no
        // está vinculada a la cuenta del apoderado).
        esSocioApoderado: Boolean(cuentaFamilia?.es_socio)
          || ['socio', 'socio_apoderado', 'socio-apoderado'].includes(perfilPrincipalFamilia)
          || pupilosFamilia.some((p) => Boolean(p.apoderado_socio)),
        montoAcordado: Number(cuentaFamilia?.monto_mensual_override || 0),
      };
      // Cuota referencial por MES (la tarifa puede cambiar durante el año).
      cuotaReferencialPorFamilia.set(key, (mes) => calcularCuotaDeportistasFamilia({ ...parametrosFamilia, mes }).cuotaReferencial);
    });

    const morosos = [];

    (jugadores || []).forEach((jugador) => {
      const rutJugadorNorm = normalizarRutComparacion(jugador.rut_jugador || '');
      if (!rutJugadorNorm) return;

      if (noDebeMensualidad(jugador)) {
        // Regla de negocio: beca 100% o exención = no debe nada, nunca aparece en morosos.
        return;
      }

      const anioIngreso = getAnioIngreso(jugador);
      const mesIngreso = getMesIngreso(jugador);
      // Primer mes cobrable de cada año: el de ingreso (si ingresó ese año) y nunca enero desde 2027 (matrícula).
      const inicioCobroDe = (anio) => Math.max(
        anioIngreso > anio ? 13 : (anioIngreso < anio ? 1 : mesIngreso),
        primerMesMensualidad(anio),
      );
      const pagosJugador = pagosPorRut.get(rutJugadorNorm) || [];

      // Montos por mes (un pago que cubre varios meses se reparte parejo):
      // el mes queda pagado solo cuando lo abonado completa la cuota.
      const pagosPorMes = new Map();
      pagosJugador.forEach((pago) => {
        const montoPorMes = (Number(pago.monto_total_pagado) || 0) / Math.max(1, pago.mesesPago.length);
        pago.mesesPago.forEach((mes) => {
          if (!pagosPorMes.has(mes)) pagosPorMes.set(mes, []);
          pagosPorMes.get(mes).push({ estado: pago.estado_pago, monto: montoPorMes });
        });
      });

      // obtenerCuotaJugador aplica el % de beca parcial (si tiene) al monto
      // propio, o a la tarifa referencial de su familia si no tiene
      // valor_mensualidad cargado (mismo cálculo que Tesorería, nunca el
      // número de meses mostrado como si fueran pesos).
      const referencialDelMes = cuotaReferencialPorFamilia.get(obtenerFamilyKey(jugador)) || (() => 0);
      const cuotaDelMes = (mes) => obtenerCuotaJugador(jugador, referencialDelMes(mes), mes);

      // mesesMorosos guarda los meses concretos (no solo el conteo), ya
      // acotado por inicioCobro — un jugador que ingresó en marzo nunca
      // arrastra ene/feb acá porque el loop ni siquiera los recorre.
      const mesesMorosos = [];
      const mesesParciales = [];
      let montoDeudaJugador = 0;
      let mesesConAbonoParcial = 0;
      let mesesDeuda = 0;
      const deudaAnterior = [];
      let matricula = null;
      anios.forEach((anio) => {
        const delAnio = { anio, meses: [], monto: 0 };
        for (let mes = inicioCobroDe(anio); mes <= limiteMesDeudaDe(anio); mes += 1) {
          const clave = claveMesAnio(anio, mes);
          const resumen = resumirAbonosMes(pagosPorMes.get(clave) || [], cuotaDelMes(clave));
          if (resumen.completo) continue;
          delAnio.meses.push(mes);
          delAnio.monto += resumen.faltante;
          mesesMorosos.push(etiquetaMes(anio, mes));
          if (resumen.parcial) { mesesConAbonoParcial += 1; mesesParciales.push(etiquetaMes(anio, mes)); }
        }
        mesesDeuda += delAnio.meses.length;
        montoDeudaJugador += delAnio.monto;
        if (anio < ANIO_COBRO && delAnio.meses.length) deudaAnterior.push(delAnio);
        // Matrícula: solo cuenta como deuda una vez vencida (terminado enero).
        const resumenMat = resumenMatricula({ pagos: pagosMatricula, rutJugador: jugador.rut_jugador, anio, anioIngreso });
        if (resumenMat && !resumenMat.completo && resumenMat.vencida) {
          matricula = { anio, monto: resumenMat.faltante, enRevision: resumenMat.hayRevision };
          montoDeudaJugador += resumenMat.faltante;
          mesesMorosos.push(`Matrícula ${anio}`);
        }
      });

      if (mesesDeuda <= 0 && !matricula) return;
      const cuentaApoderado = cuentaPorRut.get(normalizarRutComparacion(jugador.rut_apoderado))
        || cuentaPorCorreo.get(normalizarCorreo(jugador.correo_apoderado));
      const telefonoCuenta = String(cuentaApoderado?.telefono || '').trim();
      const telefono = telefonoCuenta
        ? `${String(cuentaApoderado?.prefijo_tel || '+56').trim()}${telefonoCuenta}`
        : '';
      // tipo antes se adivinaba desde la rama del jugador (femenino =
      // "apoderado", el resto "socio-apoderado"), lo que no tenía relación
      // real con si la cuenta es socia — rompía el filtro "Solo socios".
      // Se deriva del es_socio real de la cuenta del apoderado.
      const tipo = cuentaApoderado?.es_socio ? 'socio-apoderado' : 'apoderado';
      // sinApoderado: true solo cuando NO se encontró ninguna cuenta vía
      // rut_apoderado/correo_apoderado (dato faltante real) — no confundir
      // con "tipo: apoderado", que es el caso normal/mayoritario (apoderado
      // no socio) y no amerita ninguna alerta visual.
      const sinApoderado = !cuentaApoderado;
      morosos.push({
        id: rutJugadorNorm,
        rut: jugador.rut_jugador || rutJugadorNorm,
        nombre: `${jugador.nombres || ''} ${jugador.apellido_paterno || ''}`.trim() || `Deportista ${jugador.rut_jugador || ''}`,
        tipo,
        sinApoderado,
        rama: jugador.rama || '',
        categoria: jugador.categoria || '',
        mesesDeuda,
        mesesMorosos,
        // Suma de lo que FALTA de cada mes (descuenta abonos parciales) + matrícula vencida.
        montoDeuda: montoDeudaJugador,
        mesesConAbonoParcial,
        // Meses con abono que no completa la cuota (informe de deuda).
        mesesParciales,
        // Años anteriores aún impagos ({ anio, meses: [1..12], monto }) y matrícula vencida.
        deudaAnterior,
        matricula,
        contacto: telefono || jugador.correo_apoderado || 'Sin contacto',
        telefono,
        correo: jugador.correo_apoderado || '',
        pupilos: [jugador.nombres || jugador.rut_jugador],
      });
    });

    return morosos.sort((a, b) => b.montoDeuda - a.montoDeuda);
  };

  // Hermana de construirMorososDesdePagos pero para la cuota de SOCIO, que no
  // depende de tener un jugador asociado (un socio puro no aparece en ninguna
  // tabla de jugadores). Agrupa pagos por rut_pagos (el rut de la propia
  // cuenta socia) en vez de rut_jugador, y solo considera concepto_pago
  // "Mensualidad Socio" (mismo texto que PerfilTesoreriaPanel usa al crear
  // el pago de cuota social).
  // utmVigenteParam/utmHistoricoParam se reciben explícitos (no por closure
  // sobre el state utmVigente/utmHistorico) a propósito: dentro de
  // cargarDatos() esta función se llama en el mismo tick en que se acaban de
  // fetchear esos valores, y setUtmVigente()/setUtmHistorico() no actualizan
  // la closure hasta el próximo render — leerlos por closure habría usado
  // siempre el valor de UTM de la carga ANTERIOR, no la recién fetcheada.
  // utmAnteriorParam: UTM por mes del año anterior (para lo que quedó adeudado).
  const construirSociosMorosos = (pagos = [], cuentasTodas = [], utmVigenteParam = utmVigente, utmHistoricoParam = utmHistorico, utmAnteriorParam = utmAnteriorRef.current) => {
    const cuentas = soloActivos(cuentasTodas);
    const normalizarRutComparacion = (rut = '') => String(rut || '').replace(/\./g, '').replace(/-/g, '').trim().toUpperCase();
    const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    const NOMBRES_MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    // Igual que deportistas: todos los años con cobro; la cuota de socio sí se cobra en enero.
    const ANIO_OBJETIVO = ANIO_INICIO_COBRO;
    const anios = aniosConCobro();
    const etiquetaMes = (anio, mes) => (anio === ANIO_COBRO ? NOMBRES_MESES[mes - 1] : `${NOMBRES_MESES[mes - 1]} ${anio}`);
    // shortcut: solo se carga la UTM del año en curso y del anterior; años más antiguos usan la vigente.
    const utmDe = (anio, mes) => (anio === ANIO_COBRO ? utmHistoricoParam?.[mes] : (anio === ANIO_COBRO - 1 ? utmAnteriorParam?.[mes] : null));

    const getMesNumero = (texto = '') => {
      const normalizado = String(texto || '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '');
      if (!normalizado) return null;
      const token = normalizado.slice(0, 3);
      const idx = MESES.findIndex((m) => m === token);
      return idx >= 0 ? idx + 1 : null;
    };

    const parseMesesDePago = (pago = {}) => {
      const textoMeses = String(pago.meses_correspondientes || '').trim();
      if (!textoMeses) return [];

      const anioMatch = textoMeses.match(/(20\d{2})/);
      const anio = anioMatch ? Number(anioMatch[1]) : ANIO_OBJETIVO;

      const partes = textoMeses
        .replace(/20\d{2}/g, '')
        .replace(/[,]/g, ' ')
        .split(/\s+/)
        .map((p) => p.trim())
        .filter(Boolean);

      const candidatos = [];
      partes.forEach((parte) => {
        if (parte.includes('-')) {
          const [inicio, fin] = parte.split('-');
          const mIni = getMesNumero(inicio);
          const mFin = getMesNumero(fin);
          if (mIni && mFin && mIni <= mFin) {
            for (let m = mIni; m <= mFin; m += 1) candidatos.push(m);
            return;
          }
        }

        const mes = getMesNumero(parte);
        if (mes) candidatos.push(mes);
      });

      return [...new Set(candidatos)].map((m) => claveMesAnio(anio, m));
    };

    const esPagoInvalidoLegacy = (pago = {}) => {
      const monto = Number(pago.monto_total_pagado || 0);
      const meses = String(pago.meses_correspondientes || '').trim();
      const notas = String(pago.notas_tesoreria || '').toLowerCase();
      const sinMes = /^sinmes\b/i.test(meses);
      const correccionLegacy = notas.includes('correccion requerida');
      return (monto <= 0 && sinMes) || (monto <= 0 && correccionLegacy);
    };

    const pagosPorRutSocio = new Map();
    (pagos || []).forEach((pago) => {
      if (esPagoInvalidoLegacy(pago)) return;
      const concepto = String(pago.concepto_pago || '').trim().toLowerCase();
      if (!concepto.startsWith('mensualidad socio')) return;
      const rutPago = normalizarRutComparacion(pago.rut_pagos || '');
      if (!rutPago) return;
      const mesesPago = parseMesesDePago(pago);
      if (mesesPago.length === 0) return;
      if (!pagosPorRutSocio.has(rutPago)) pagosPorRutSocio.set(rutPago, []);
      pagosPorRutSocio.get(rutPago).push({ ...pago, mesesPago });
    });

    // Mismo criterio que getMesIngreso para jugadores: mes_inicio_cobro (texto
    // libre fijado a mano por el admin) manda sobre la fecha de ingreso, porque
    // la fecha de ingreso al club no siempre coincide con el mes real desde el
    // que se le empieza a cobrar la cuota de socio.
    const getMesIngresoSocio = (cuenta = {}, anio = ANIO_OBJETIVO) => {
      const mesDesdeCampo = getMesNumero(cuenta?.mes_inicio_cobro || '');
      // mes_inicio_cobro (sin año) rige para el primer año; los siguientes se cobran completos.
      if (mesDesdeCampo) return anio === ANIO_OBJETIVO ? mesDesdeCampo : 1;

      const partes = partesFechaCalendario(cuenta?.fecha_ingreso_socio);
      if (partes) {
        if (partes.anio > anio) return 13;
        if (partes.anio < anio) return 1;
        return partes.mes;
      }
      // Regla de negocio: sin fecha de ingreso configurada => enero 2026 (mismo criterio que deportistas).
      return 1;
    };

    const socios = [];
    (cuentas || []).filter((cuenta) => Boolean(cuenta?.es_socio)).forEach((cuenta) => {
      const rutSocioNorm = normalizarRutComparacion(cuenta.rut || '');
      if (!rutSocioNorm) return;

      const pagosSocio = pagosPorRutSocio.get(rutSocioNorm) || [];

      const pagosPorMes = new Map();
      pagosSocio.forEach((pago) => {
        const montoPorMes = (Number(pago.monto_total_pagado) || 0) / Math.max(1, pago.mesesPago.length);
        pago.mesesPago.forEach((mes) => {
          if (!pagosPorMes.has(mes)) pagosPorMes.set(mes, []);
          pagosPorMes.get(mes).push({ estado: pago.estado_pago, monto: montoPorMes });
        });
      });

      // Mismo cálculo de cuota automática de socio que PerfilTesoreriaPanel:
      // monto_mensual_base/utm_valor_referencia de la cuenta si existen (override
      // manual del admin, se aplica parejo a todos los meses); si no, 0,3 UTM
      // DEL CORTE DE CADA MES — la UTM varía mes a mes (ver utm_mensual en el
      // backend), así que 3 meses impagos deben la suma de 3 cuotas distintas,
      // no 3 veces la cuota de hoy multiplicada por la cantidad de meses.
      const cuotaBaseOverride = Number(cuenta?.monto_mensual_base || 0);
      const utmOverrideCuenta = Number(cuenta?.utm_valor_referencia || 0);
      const obtenerCuotaSocioDelMes = (anio, mesNum) => {
        if (cuotaBaseOverride > 0) return cuotaBaseOverride;
        if (utmOverrideCuenta > 0) return Math.round(utmOverrideCuenta * 0.3);
        const utmDelMes = Number(utmDe(anio, mesNum)) || Number(utmVigenteParam?.valor) || 71649;
        return Math.round(utmDelMes * 0.3);
      };

      // Cada mes se completa con abonos hasta su propia cuota (UTM del mes).
      const mesesMorosos = [];
      const mesesParciales = [];
      const deudaAnterior = [];
      let montoDeudaSocio = 0;
      let mesesDeuda = 0;
      anios.forEach((anio) => {
        const delAnio = { anio, meses: [], monto: 0 };
        for (let mes = getMesIngresoSocio(cuenta, anio); mes <= limiteMesDeudaDe(anio); mes += 1) {
          const resumen = resumirAbonosMes(pagosPorMes.get(claveMesAnio(anio, mes)) || [], obtenerCuotaSocioDelMes(anio, mes));
          if (resumen.completo) continue;
          delAnio.meses.push(mes);
          delAnio.monto += resumen.faltante;
          mesesMorosos.push(etiquetaMes(anio, mes));
          if (resumen.parcial) mesesParciales.push(etiquetaMes(anio, mes));
        }
        mesesDeuda += delAnio.meses.length;
        montoDeudaSocio += delAnio.monto;
        if (anio < ANIO_COBRO && delAnio.meses.length) deudaAnterior.push(delAnio);
      });
      if (mesesDeuda <= 0) return;

      const telefonoCuenta = String(cuenta.telefono || '').trim();
      const telefono = telefonoCuenta
        ? `${String(cuenta.prefijo_tel || '+56').trim()}${telefonoCuenta}`
        : '';

      socios.push({
        id: rutSocioNorm,
        rut: cuenta.rut || rutSocioNorm,
        nombre: `${cuenta.nombres || ''} ${cuenta.apellido_paterno || ''}`.trim() || `Socio ${cuenta.rut || ''}`,
        mesesDeuda,
        mesesMorosos,
        montoDeuda: montoDeudaSocio,
        mesesParciales,
        deudaAnterior,
        contacto: telefono || cuenta.correo || 'Sin contacto',
        telefono,
        correo: cuenta.correo || '',
      });
    });

    return socios.sort((a, b) => b.montoDeuda - a.montoDeuda);
  };

  // El backend devuelve dia_citacion como timestamp ISO (columna DATE serializada
  // por pg/JSON) y las horas como HH:MM:SS (columna TIME), pero el resto de la UI
  // espera el mismo formato que generaban los <input type="date"/"time"> originales
  // (YYYY-MM-DD y HH:MM). Se normaliza una sola vez al entrar los datos del API.
  const normalizarHora = (hora) => (hora ? String(hora).slice(0, 5) : hora);
  const normalizarCitacion = (cita) => ({
    ...cita,
    dia_citacion: cita?.dia_citacion ? String(cita.dia_citacion).slice(0, 10) : cita?.dia_citacion,
    hora_citacion: normalizarHora(cita?.hora_citacion),
    hora_presentacion: normalizarHora(cita?.hora_presentacion),
  });

  // Compartida entre la carga inicial (cargarDatos) y el polling periódico
  // de abajo, para que ambos caminos actualicen nominaCita/notificaciones
  // exactamente igual.
  const aplicarCitacionesYNotificaciones = (citacionesRes, notificacionesAppRes) => {
    if (Array.isArray(citacionesRes)) {
      setNominaCita(citacionesRes.map(normalizarCitacion));
    }

    if (Array.isArray(notificacionesAppRes) && notificacionesAppRes.length > 0) {
      const pendientes = notificacionesAppRes.filter((n) => !n.leida);
      if (pendientes.length > 0) {
        setNotificaciones((prev) => {
          const idsExistentes = new Set(prev.map((n) => n.origenId).filter(Boolean));
          const nuevas = pendientes
            .filter((n) => !idsExistentes.has(n.id))
            .map((n) => ({
              id: nextId(),
              origenId: n.id,
              tipo: n.tipo || 'citacion',
              titulo: n.titulo || 'Notificación',
              mensaje: n.cuerpo || '',
              leida: false,
              firmada: false,
            }));
          return [...nuevas, ...prev];
        });
      }
    }
  };

  // Refresco periódico (ver useEffect de polling más abajo): sin esto, el
  // muro y el progreso de una citación solo se actualizaban en la carga
  // inicial de la sesión, quedando desincronizados cuando otra persona
  // respondía en otra sesión/dispositivo.
  const cargarCitacionesYNotificaciones = async () => {
    try {
      const [citacionesRes, notificacionesAppRes] = await Promise.all([
        api.citacionesAPI.getAll(),
        api.notificacionesAppAPI.getAll(),
      ]);
      aplicarCitacionesYNotificaciones(citacionesRes, notificacionesAppRes);
    } catch {
      // Un fallo puntual del poll no debe interrumpir la UI.
    }
  };

  // Mismo problema que las citaciones: si el superadmin edita a un pupilo
  // mientras su apoderado tiene la app abierta en otra sesión/dispositivo,
  // sin esto no se entera hasta recargar. Se usa jugadoresAPI.getAll() (una
  // sola llamada liviana) en vez de recargarUsuariosAdmin() (que además trae
  // cuentas/cuentasIncompletas/jugadoresVisita — de más para cada sesión
  // apoderado/jugador que solo necesita ver a su propio pupilo al día).
  const recargarJugadoresLigero = async () => {
    try {
      const jugadoresRes = await api.jugadoresAPI.getAll();
      if (Array.isArray(jugadoresRes)) setJugadoresAdmin(jugadoresRes);
    } catch {
      // Un fallo puntual del poll no debe interrumpir la UI.
    }
  };

  const cargarDatos = async ({ manual = false, rolActivo } = {}) => {
    if (manual) setApiRetrying(true);
    // El invitado no tiene token real: jugadoresAPI.getAll() (protegido) 401ea
    // y cae al fallback [], lo que gatillaba el "else" de más abajo y borraba
    // el pupiloActivo recién armado con su nombre/club en iniciarSesionFinal.
    const esInvitadoActivo = (rolActivo ?? rolUsuario) === 'visita';
    // Familias, deportistas, visitas y mesa nunca usan los datos de
    // administración: antes cada inicio de sesión pedía 6 recursos solo-admin
    // que el servidor rechazaba con 403 (carga inútil y errores en consola).
    // Staff sin módulo Admin (el caso normal) tampoco: recibía 6 respuestas 403.
    const rolCarga = normalizarRol(rolActivo ?? rolUsuario ?? '');
    const sinDatosAdmin = ['apoderado', 'socio', 'socio_apoderado', 'jugador', 'visita', 'mesa'].includes(rolCarga)
      || (rolCarga === 'staff' && !obtenerPermisosEfectivos({
        rol: rolCarga, override: permisosPorUsuario[usuarioAutenticado?.id] || {},
      }).admin_dashboard);

    // Sin token (portada pública, antes de iniciar sesión) los endpoints
    // protegidos solo devolvían 401: 13 peticiones fallidas en cada visita a
    // la portada y el aviso "Algunos servicios no respondieron". Se omiten y
    // no cuentan como error; se cargan en iniciarSesionFinal → cargarDatos.
    const conSesion = (llamada) => (api.getAuthToken()
      ? llamada()
      : Promise.reject(Object.assign(new Error('Sin sesión'), { sinSesion: true })));
    const soloAdmin = (llamada) => (sinDatosAdmin
      ? Promise.reject(Object.assign(new Error('No corresponde a este perfil'), { sinSesion: true }))
      : conSesion(llamada));

    try {
      const resultados = await Promise.allSettled([
        api.comunicacionesAPI.getAll(),
        soloAdmin(() => api.whatsappAPI.getContactos()),
        soloAdmin(() => api.cuentasAPI.getIncompletas()),
        soloAdmin(() => api.cuentasAPI.getAll()),
        conSesion(() => api.jugadoresAPI.getAll()),
        soloAdmin(() => api.jugadoresVisitaAPI.getAll()),
        conSesion(() => api.pagosMensualidadesAPI.getAll()),
        api.partidosLiveAPI.getAll(),
        soloAdmin(() => api.auditoriaAPI.getAll()),
        api.encuestasAPI.getAll(),
        conSesion(() => api.quizAPI.getAll()),
        conSesion(() => api.citacionesAPI.getAll()),
        conSesion(() => api.notificacionesAppAPI.getAll()),
        conSesion(() => api.utmAPI.getVigente()),
        conSesion(() => api.utmAPI.getHistorico(ANIO_OBJETIVO_TESORERIA)),
        soloAdmin(() => api.becaAPI.getBecas()),
        conSesion(() => api.configuracionAPI.getTarifas()),
        ANIO_OBJETIVO_TESORERIA > ANIO_INICIO_COBRO ? conSesion(() => api.utmAPI.getHistorico(ANIO_OBJETIVO_TESORERIA - 1)) : Promise.resolve(null),
        conSesion(() => api.configuracionAPI.getMatricula()),
      ]);

      const getResult = (index, fallback = []) => (
        resultados[index]?.status === 'fulfilled'
          ? resultados[index].value
          : fallback
      );

      // Tarifas con historial (índice 16): antes de calcular cualquier deuda.
      setHistorialTarifas(getResult(16, {})?.historial || null);
      setValoresMatricula(getResult(18, {})?.valores || {});
      const utmAnteriorRes = getResult(17, null)?.porMes || {};
      setUtmAnterior(utmAnteriorRes);
      const comunicacionesRes = getResult(0, []);
      const contactosRes = getResult(1, []);
      const cuentasIncompletasRes = getResult(2, []);
      const cuentasRes = getResult(3, []);
      const jugadoresRes = getResult(4, []);
      const jugadoresVisitaRes = getResult(5, []);
      const pagosMensualidadesRes = getResult(6, []);
      const partidosLiveRes = getResult(7, []);
      const auditoriaRes = getResult(8, []);
      const encuestasRes = getResult(9, []);
      const quizRes = getResult(10, []);
      const citacionesRes = getResult(11, []);
      const notificacionesAppRes = getResult(12, []);
      const utmVigenteRes = getResult(13, null);
      const utmHistoricoRes = getResult(14, null);
      const becasRes = getResult(15, []);
      const totalErrores = resultados.filter((r) => r.status === 'rejected' && !r.reason?.sinSesion).length;

      if (utmVigenteRes?.valor) {
        setUtmVigente(utmVigenteRes);
      }

      if (utmHistoricoRes?.porMes) {
        setUtmHistorico(utmHistoricoRes.porMes);
      }

      // Alerta proactiva de becas por vencer/vencidas — GET /api/becas exige
      // el módulo validacion_pagos, así que para el resto de los roles esta
      // promesa simplemente rechaza y becasRes queda [] (Promise.allSettled),
      // sin romper nada. Directamente relacionado con "gestionar el aviso de
      // pago": una beca que vence sube la cuota real del mes siguiente, así
      // que el admin necesita enterarse ANTES de que el apoderado reclame.
      if (Array.isArray(becasRes) && becasRes.length > 0) {
        const becasUrgentes = becasRes.filter((b) => b.estado_beca === 'por_vencer' || b.estado_beca === 'vencida');
        if (becasUrgentes.length > 0) {
          const vencidas = becasUrgentes.filter((b) => b.estado_beca === 'vencida').length;
          const nombres = becasUrgentes
            .slice(0, 3)
            .map((b) => `${b.nombres || 'Sin nombre'} ${b.apellido_paterno || ''}`.trim())
            .join(', ');

          setNotificaciones((prev) => {
            // Igual que el aviso de "datos": cargarDatos() se repite en cada
            // refresco, así que sin este check se duplicaba el aviso cada vez.
            if (prev.some((n) => n.tipo === 'beca')) return prev;
            return [
              {
                id: nextId(),
                tipo: 'beca',
                titulo: vencidas > 0 ? 'vencidas' : 'por vencer',
                mensaje: `${becasUrgentes.length} beca${becasUrgentes.length === 1 ? '' : 's'} ${vencidas > 0 ? 'ya venció o está por vencer' : 'está por vencer'} (ej: ${nombres}). Revísalas antes de cobrar el próximo mes.`,
                leida: false,
                firmada: false,
              },
              ...prev,
            ];
          });
        }
      }

      if (Array.isArray(comunicacionesRes)) {
        const comunicacionesTransformadas = mapComunicacionesResumen(comunicacionesRes);
        setComunicaciones(comunicacionesTransformadas);
        const materiales = comunicacionesTransformadas.filter((c) =>
          ['academia-video', 'academia-imagen', 'academia-documento'].includes((c.TIPO_COMUNICADO || '').toLowerCase())
        );
        setMaterialesAcademia(materiales);
      }

      if (Array.isArray(contactosRes)) {
        setContactosWhatsApp(contactosRes);
      }

      if (Array.isArray(cuentasIncompletasRes)) {
        setCuentasIncompletas(cuentasIncompletasRes);
        if (cuentasIncompletasRes.length > 0) {
          const nombres = cuentasIncompletasRes
            .slice(0, 3)
            .map(c => `${c.nombres || 'Sin nombre'} ${c.apellido_paterno || ''}`.trim())
            .join(', ');

          setNotificaciones(prev => {
            // cargarDatos() se vuelve a llamar en cada refresco manual (no solo
            // al iniciar sesión): sin este chequeo, el mismo aviso se duplicaba
            // cada vez que se guardaba cualquier cosa en el panel admin.
            if (prev.some(n => n.tipo === 'datos')) return prev;
            return [
              {
                id: nextId(),
                tipo: 'datos',
                titulo: 'Cuentas con datos pendientes',
                mensaje: `Hay ${cuentasIncompletasRes.length} cuentas que deben actualizar datos (ej: ${nombres}).`,
                leida: false,
                firmada: false
              },
              ...prev
            ];
          });
        }
      }

      if (Array.isArray(cuentasRes)) {
        setCuentasAdmin(cuentasRes);
      }

      if (Array.isArray(jugadoresRes)) {
        setJugadoresAdmin(jugadoresRes);

        const nuevoRoster = jugadoresRes.map((j, idx) => ({
          id: idx + 1,
          rut_jugador: j.rut_jugador || `sin-rut-${idx + 1}`,
          nombre: `${j.nombres || ''} ${j.apellido_paterno || ''} ${j.apellido_materno || ''}`.trim(),
          correo_apoderado: j.correo_apoderado || '',
          rama: j.rama || 'MASCULINA',
          categoria: j.categoria || 'SUB-13',
          equipo: j.equipo_nombre || j.club_nombre || 'Centro de Cultura Física',
          equipo_nombre: j.equipo_nombre || j.club_nombre || 'Centro de Cultura Física',
          equipo_logo_url: j.equipo_logo_url || j.club_logo_url || '',
          dorsal: j.numero_camiseta || idx + 1,
          año: j.año_nacimiento || 0,
          estadoAsistencia: 'pendiente',
          pts: 0,
          reb: 0,
          ast: 0,
          stl: 0,
          blk: 0,
          flt: 0,
          to: 0,
        }));

        setRosterEquipo(nuevoRoster);

        if (esInvitadoActivo) {
          // no pisar el pupiloActivo del invitado con datos de roster real
        } else if (jugadoresRes.length > 0) {
          const primerJugador = jugadoresRes[0];
          setPupiloActivo((prev) => prev || {
            id: 1,
            rut: primerJugador.rut_jugador,
            nombre: `${primerJugador.nombres || ''} ${primerJugador.apellido_paterno || ''} ${primerJugador.apellido_materno || ''}`.trim(),
            nombres: primerJugador.nombres || '',
            apellido_paterno: primerJugador.apellido_paterno || '',
            apellido_materno: primerJugador.apellido_materno || '',
            correo_apoderado: primerJugador.correo_apoderado || '',
            categoria: primerJugador.categoria || 'General',
            rama: primerJugador.rama || primerJugador.categoria_rama || 'General',
            genero: primerJugador.genero || primerJugador.sexo || '',
            fecha_ingreso: primerJugador.fecha_ingreso || null,
            mes_inicio_cobro: primerJugador.mes_inicio_cobro || '',
            anio_ingreso: primerJugador.anio_ingreso ?? primerJugador.año_ingreso ?? null,
            nivel: Number(primerJugador.nivel_actual || 1),
            xp: Number(primerJugador.xp_total || 0),
            anioNacimiento: obtenerAnioNacimientoJugador(primerJugador),
            numeroCamiseta: obtenerNumeroCamisetaJugador(primerJugador, 0),
            posicion: primerJugador.posicion_de_juego || 'N/A',
            estatura: primerJugador.estatura || 'N/A',
            peso: primerJugador.peso || 'N/A',
            manoHabil: primerJugador.mano_habil || 'N/A',
            tallaCamiseta: primerJugador.talla_camiseta || 'N/A',
            tallaShort: primerJugador.talla_short || 'N/A',
            poleraEntregada: Boolean(primerJugador.polera_entregada),
            asistencia: primerJugador.asistencia || 'N/A',
            estadoDeportivo: primerJugador.estado_deportivo || 'Activo',
            beca: primerJugador.beca || 'Sin beca',
            foto_jugador: primerJugador.foto_jugador || primerJugador.foto_perfil_url || primerJugador.club_logo_url || '',
          });
        } else {
          setPupiloActivo(null);
        }
      }

      if (Array.isArray(jugadoresVisitaRes)) {
        setJugadoresVisitaAdmin(jugadoresVisitaRes);
      }

      if (Array.isArray(pagosMensualidadesRes)) {
        setPagosMensualidadesAdmin(pagosMensualidadesRes);
        setPagosPendientesAdmin(pagosMensualidadesRes.filter((p) => (p.estado_pago || '').toLowerCase() === 'pendiente'));
        setMorososAdmin(construirMorososDesdePagos(pagosMensualidadesRes, jugadoresRes, cuentasParaSocios(cuentasRes)));
        setSociosMorosos(construirSociosMorosos(pagosMensualidadesRes, cuentasParaSocios(cuentasRes), utmVigenteRes, utmHistoricoRes?.porMes, utmAnteriorRes));
      }

      if (Array.isArray(partidosLiveRes)) {
        setPartidosResumen(mapPartidosResumen(partidosLiveRes));
      }

      if (Array.isArray(auditoriaRes)) {
        setLogAuditoria(auditoriaRes.map((a) => ({
          id: a.id || nextId(),
          accion: a.accion || 'Evento',
          detalle: a.detalle || a.descripcion || 'Sin detalle',
          usuario: a.usuario || 'Sistema',
          hora: a.created_at ? new Date(a.created_at).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' }) : '--:--',
        })));
      }

      if (Array.isArray(encuestasRes)) {
        setEncuestas(encuestasRes.map((e) => ({
          id: e.id,
          titulo: e.pregunta || 'Encuesta',
          opciones: Array.isArray(e.opciones) ? e.opciones : Object.keys(e.votos || {}),
          votos: e.votos || {},
          respondio: false,
        })));
      }

      if (Array.isArray(quizRes)) {
        setQuizList(quizRes.map((q) => {
          const opcionesQuiz = Array.isArray(q.opciones_json)
            ? q.opciones_json
            : (typeof q.opciones_json === 'string' ? JSON.parse(q.opciones_json || '[]') : []);
          return {
            id: q.id_pregunta,
            titulo: q.titulo || 'Desafío semanal',
            pregunta: q.pregunta || 'Pregunta no disponible',
            opciones: opcionesQuiz,
            respuestaCorrecta: q.respuesta_correcta || 'A',
            explicacion: q.explicacion || 'Revisa la respuesta con tu entrenador.',
            rama: q.rama || 'General',
            categorias_objetivo: Array.isArray(q.categorias_objetivo) ? q.categorias_objetivo : [],
            activo: q.activo !== false,
            creado_por: q.creado_por || '',
          };
        }));
      }

      aplicarCitacionesYNotificaciones(citacionesRes, notificacionesAppRes);

      try {
        const pizarrasRes = api.getAuthToken() ? await api.academiaPizarrasAPI.getAll() : [];
        setPizarrasAcademia(Array.isArray(pizarrasRes) ? pizarrasRes : []);
      } catch {
        setPizarrasAcademia([]);
      }

      setApiOffline(totalErrores > 0 && totalErrores === resultados.length);
      setApiStatusMessage(
        totalErrores > 0
          ? `Algunos servicios no respondieron (${totalErrores}/${resultados.length}). Endpoint: ${api.API_BASE_URL_CONFIG}`
          : ''
      );
    } catch (error) {
      setApiOffline(true);
      setApiStatusMessage(error?.message || `Sin conexión con backend (${api.API_BASE_URL_CONFIG})`);
    } finally {
      if (manual) setApiRetrying(false);
    }
  };

  // Cargar datos del API apenas se restauró (o no) la sesión guardada. Antes
  // esperaba un setTimeout fijo de 1 s en cada apertura de la app para dar
  // tiempo a que el token quedara seteado; sesionHidratada marca exactamente
  // ese momento, sin el segundo de espera.
  useEffect(() => {
    if (!sesionHidratada) return;
    void cargarDatos();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sesionHidratada]);
  
  // Efecto Skeleton Loader al cambiar de pantalla

  const cambiarPantallaConLoader = (pantalla) => {
    if (pantalla === pantallaActiva) return;
    setPantallaActiva(pantalla);
    setIsAppLoading(false);
  };

  const irAEvaluarJugador = (rut) => {
    if (!rut) return;
    setRutParaEvaluar(rut);
    cambiarPantallaConLoader('academia');
  };

  // Registro de pago manual: vive en la "Bandeja de Validación" del panel
  // admin, no en la pantalla de Tesorería — este atajo lleva directo ahí en
  // vez de duplicar el formulario/estado (mostrarFormularioPago, etc., que
  // son locales a SuperAdminPanel).
  const irARegistrarPagoManual = () => {
    cambiarPantallaConLoader('admin_dashboard');
    setVistaAdmin('pagos');
  };

  // A dónde debe llevar el botón "Ir a" de una notificación según su tipo y
  // el rol de quien la ve: quien gestiona citaciones (staff/admin) va a la
  // nómina en el panel admin; un apoderado/jugador va al Muro, que es donde
  // realmente responde el RSVP (ver ComunicacionesPanel). Devuelve null si el
  // tipo no tiene un destino conocido, para no mostrar el botón sin sentido.
  const resolverDestinoNotificacion = (notif) => {
    const tipo = notif?.tipo || '';
    if (tipo.startsWith('citacion')) {
      return puedeVerPantalla('citaciones')
        ? { pantalla: 'admin_dashboard', vistaAdmin: 'citaciones' }
        : { pantalla: 'comunicaciones', vistaMuro: 'noticias' };
    }
    if (tipo === 'asistencia') {
      return puedeVerPantalla('asistencia_staff')
        ? { pantalla: 'asistencia_staff' }
        : { pantalla: 'jugador' };
    }
    if (tipo === 'datos') {
      return { pantalla: 'admin_dashboard', vistaAdmin: 'usuarios' };
    }
    if (tipo === 'pago') {
      return puedeVerPantalla('validacion_pagos')
        ? { pantalla: 'admin_dashboard', vistaAdmin: 'pagos' }
        : { pantalla: 'perfil' };
    }
    if (tipo === 'certificado') {
      return puedeVerPantalla('admin_dashboard')
        ? { pantalla: 'admin_dashboard', vistaAdmin: 'certificados' }
        : { pantalla: 'perfil' };
    }
    if (tipo === 'aporte') {
      return puedeVerPantalla('admin_dashboard') ? { pantalla: 'admin_dashboard', vistaAdmin: 'aportes' } : null;
    }
    if (tipo === 'beca') {
      return puedeVerPantalla('validacion_pagos')
        ? { pantalla: 'admin_dashboard', vistaAdmin: 'becas' }
        : null;
    }
    return null;
  };

  const borrarNotificacion = (notif) => {
    setNotificaciones((prev) => prev.filter((n) => n.id !== notif.id));
    if (notif?.origenId) {
      api.notificacionesAppAPI.eliminar(notif.origenId).catch(() => {
        // Si falla el borrado remoto no interrumpe: en el peor caso vuelve a
        // aparecer en el próximo poll, no es una acción crítica.
      });
    }
  };

  // Quedan en la lista (atenuadas) pero dejan de sumar en el contador; el
  // servidor las guarda leídas, así el próximo poll no las vuelve a traer.
  const marcarTodasLeidas = () => {
    setNotificaciones((prev) => prev.map((n) => ({ ...n, leida: true })));
    api.notificacionesAppAPI.marcarTodasLeidas().catch(() => {
      showToast({ message: 'No se pudieron marcar como leídas. Intenta de nuevo.', type: 'error' });
    });
  };

  const irANotificacion = (notif) => {
    const destino = resolverDestinoNotificacion(notif);
    if (!destino) return;
    setMostrarNotificaciones(false);
    if (destino.vistaAdmin) setVistaAdmin(destino.vistaAdmin);
    if (destino.vistaMuro) setVistaMuro(destino.vistaMuro);
    cambiarPantallaConLoader(destino.pantalla);
    borrarNotificacion(notif);
  };

  // Abre la citación del enlace de WhatsApp una vez iniciada la sesión: a
  // quien gestiona, en Citaciones; al apoderado o la jugadora citada, en la
  // ventana del Muro. A cualquier otra cuenta: "No tiene citación asignada".
  useEffect(() => {
    if (!sesionHidratada) return;
    let token;
    try { token = sessionStorage.getItem(CLAVE_PARTIDO_PENDIENTE); } catch { token = null; }
    if (!token) return;
    if (!usuarioAutenticado?.rut) {
      // Una vez por enlace: antes se repetía en cada recarga mientras no iniciara sesión.
      let yaAvisado = false;
      try { yaAvisado = sessionStorage.getItem(`${CLAVE_PARTIDO_PENDIENTE}-avisado`) === token; } catch { /* sin storage: se avisa */ }
      if (yaAvisado) return;
      // Se espera a que cargue la portada (lazy): mientras Suspense la carga, los avisos no se muestran.
      const t = window.setTimeout(() => {
        showToast({ message: 'Inicia sesión para ver y responder la citación.', type: 'info', duration: 8000 });
        try { sessionStorage.setItem(`${CLAVE_PARTIDO_PENDIENTE}-avisado`, token); } catch { /* nada */ }
      }, 1200);
      return () => window.clearTimeout(t);
    }
    try { sessionStorage.removeItem(CLAVE_PARTIDO_PENDIENTE); } catch { /* nada que limpiar */ }
    api.citacionesAPI.porEnlace(token)
      .then(({ citacion_id: citacionId, acceso }) => {
        if (acceso === 'gestion') {
          setVistaAdmin('citaciones');
          cambiarPantallaConLoader('admin_dashboard');
          return;
        }
        setCitacionEnfocadaId(citacionId);
        cambiarPantallaConLoader('comunicaciones');
      })
      .catch((error) => {
        void confirmAction({ title: 'Citación', message: error.message || 'No tiene citación asignada para este juego.', confirmText: 'Entendido' });
      });
  // Solo al hidratar la sesión o cambiar de cuenta.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sesionHidratada, usuarioAutenticado?.rut]);

  const getUsuarioActivoPermisos = () => {
    if (!usuarioAutenticado) return null;

    return obtenerPermisosEfectivos({
      rol: usuarioAutenticado.rol,
      override: permisosPorUsuario[usuarioAutenticado.id] || {},
    });
  };

  const puedeVerPantalla = (pantalla) => {
    if (!rolUsuario) return false;
    if (normalizarRol(rolUsuario) === 'super_admin') return true;

    const usuarioPermisos = getUsuarioActivoPermisos();
    return Boolean(usuarioPermisos?.[pantalla]);
  };

  // El header solo mostraba el título de la pantalla ("Tesorería", "Admin"),
  // nunca quién está logueado — un admin que atiende a varias familias no
  // tenía forma de confirmar de un vistazo con qué cuenta está operando.
  const nombreUsuarioActivo = rolUsuario
    ? (usuarioAutenticado?.nombre
        || `${usuarioAutenticado?.nombres || ''} ${usuarioAutenticado?.apellido_paterno || ''}`.trim()
        || usuarioAutenticado?.correo
        || '')
    : '';

  // Pedido explícito del usuario: todo socio debe ver siempre (en cualquier
  // pantalla, no solo en Tesorería) cuánto es su cuota vigente y con qué UTM
  // se calculó. Se usa rolUsuario (ya resuelto por resolverRolPrincipal, que
  // prioriza rol sobre perfil_principal) en vez de re-derivar desde los
  // campos crudos — evita el caso real encontrado en QA donde perfil_principal
  // quedó en 'apoderado' por defecto pero rol decía 'socio': re-derivar con
  // perfil_principal primero perdía el "socio" silenciosamente.
  const cuentaActivaEsSocia = Boolean(usuarioAutenticado?.es_socio)
    || ['socio', 'socio_apoderado', 'directiva'].includes(rolUsuario);
  const cuotaSocioHeader = cuentaActivaEsSocia
    ? (() => {
        const baseOverride = Number(usuarioAutenticado?.monto_mensual_base || 0);
        const utmCuenta = Number(usuarioAutenticado?.utm_valor_referencia || utmVigente?.valor || 71649);
        return {
          monto: Math.round(baseOverride > 0 ? baseOverride : utmCuenta * 0.3),
          utm: utmCuenta,
        };
      })()
    : null;

  const getHeaderTitle = () => {
    if(!rolUsuario) return "Portal Oficial";
    switch(pantallaActiva) {
      // Mismo nombre que el botón del menú inferior, para saber dónde se está.
      case 'comunicaciones': return "Muro";
      case 'academia': return "Academia";
      case 'perfil': return (rolUsuario === 'admin' || rolUsuario === 'super_admin') ? "Tesorería" : "Mi Cuenta";
      case 'jugador': return esPerfilFamiliarNav ? "Deportistas" : (rolUsuario === 'jugador' ? "Mi ficha" : "Fichas deportivas");
      case 'asistencia_staff': return "Asistencia";
      case 'scoreboard_live': return "Mesa FIBA Live";
      case 'torneos': return "Torneos y Tabla de Posiciones";
      case 'kiosco': return "Kiosco POS";
      case 'cancha_entrenamientos': return "Cancha y Entrenamientos";
      case 'admin_dashboard':
        // Sin Panel propio (staff) se entra por el botón Citaciones/Resultados.
        if (puedeVerPantalla('admin_dashboard')) return "Administración";
        return puedeVerPantalla('citaciones') ? "Citaciones" : "Resultados";
      default: return "Club Cultura Física";
    }
  };

  const abrirFormularioLogin = (tipo) => { setTipoLoginSeleccionado(tipo); setMostrarFormularioLogin(true); setRutInput(''); };
  const volverInicioLogin = () => { setMostrarFormularioLogin(false); setRutInput(''); setPassInput(''); };
  // Acceso simple al torneo de la portada (jugadores, staff y público, sin
  // clave): sesión de invitado atada al torneo y a su equipo.
  // Colores y logo del club en el header: el club elegido en la portada o el
  // de quien entró al torneo con su RUT.
  const [temaPortada, setTemaPortada] = useState(null);
  const temaSesionTorneo = usuarioAutenticado?.id_torneo && usuarioAutenticado?.participaciones?.[0]
    ? { ...temaDeEquipo(usuarioAutenticado.participaciones[0]), torneo: usuarioAutenticado.torneo_nombre }
    : null;
  const temaHeader = temaSesionTorneo || temaPortada;

  const ingresarATorneo = ({ torneo, nombre, acceso = null }) => {
    const principal = acceso?.participaciones?.[0] || null;
    iniciarSesionFinal('visita', {
      id: `visita-torneo-${torneo.id_torneo}-${Date.now()}`,
      nombre,
      correo: '',
      rut: '',
      rol: 'visita',
      access_profiles: ['visita'],
      club_nombre: principal?.nombre_equipo || '',
      club_logo_url: principal?.logo_url || '',
      id_torneo: torneo.id_torneo,
      torneo_nombre: torneo.nombre_torneo,
      // Token propio del torneo (club + RUT); no sirve para el resto de la app.
      torneo_token: acceso?.token || '',
      participaciones: acceso?.participaciones || [],
    });
  };

  const getCamposPendientesOnboarding = (cuenta = {}) => {
    const rolBase = normalizarRol(cuenta.perfil_principal || cuenta.rol || rolUsuarioTemporal || 'apoderado');

    const camposTextoPorRol = {
      jugador: ['nombres', 'apellido_paterno', 'telefono'],
      staff: ['nombres', 'apellido_paterno', 'telefono'],
      apoderado: ['nombres', 'apellido_paterno', 'telefono', 'direccion', 'comuna'],
      socio: ['nombres', 'apellido_paterno', 'telefono', 'direccion', 'comuna'],
      socio_apoderado: ['nombres', 'apellido_paterno', 'telefono', 'direccion', 'comuna'],
      'socio-apoderado': ['nombres', 'apellido_paterno', 'telefono', 'direccion', 'comuna'],
      directiva: ['nombres', 'apellido_paterno', 'telefono', 'direccion', 'comuna'],
      admin: ['nombres', 'apellido_paterno', 'telefono'],
      super_admin: ['nombres', 'apellido_paterno', 'telefono'],
    };

    const base = camposTextoPorRol[rolBase] || ['nombres', 'apellido_paterno', 'telefono'];
    const faltantes = base.filter((campo) => !String(cuenta[campo] || '').trim());

    return [...new Set(faltantes)];
  };

  const cargarCuentaOnboarding = async (cuentaBase = null) => {
    const cuentaActual = cuentaBase || onboardingCuenta;
    if (!cuentaActual?.id) return { fusion: cuentaActual || {}, camposPendientes: [] };

    const detalle = await api.cuentasAPI.getById(cuentaActual.id);
    const fusion = { ...cuentaActual, ...(detalle || {}) };
    const camposPendientes = getCamposPendientesOnboarding(fusion);

    setOnboardingCuentaDetalle(fusion);
    setOnboardingCamposPendientes(camposPendientes);
    setOnboardingPerfilDraft({
      nombres: fusion.nombres || '',
      apellido_paterno: fusion.apellido_paterno || '',
      apellido_materno: fusion.apellido_materno || '',
      telefono: fusion.telefono || '',
      direccion: fusion.direccion || '',
      comuna: fusion.comuna || '',
      foto_perfil_url: fusion.foto_perfil_url || fusion.logo_url || '',
    });

    return { fusion, camposPendientes };
  };

  const subirFotoOnboarding = async (file) => {
    if (!file) return;
    try {
      setOnboardingSubiendoFoto(true);
      const formData = new FormData();
      formData.append('nombre', `perfil-${onboardingCuenta?.id || Date.now()}`);
      formData.append('tipo', 'perfil');
      formData.append('archivo', file);
      const resultado = await api.assetsAPI.uploadLogo(formData);
      const fotoUrl = resultado?.url || '';
      setOnboardingPerfilDraft((prev) => ({ ...prev, foto_perfil_url: fotoUrl }));
    } catch (error) {
      showToast({ message: error.message || 'No se pudo subir la foto de perfil.', type: 'error' });
    } finally {
      setOnboardingSubiendoFoto(false);
    }
  };

  const handleLoginSubmit = async (e) => {
    e.preventDefault();
    if(!rutInput || !passInput) { showToast({ message: 'Ingresa tu RUT y contraseña.', type: 'error' }); return; }

    try {
      const loginRes = await api.authAPI.login(rutInput, passInput);
      const usuarioDetectado = loginRes?.user || null;
      const perfilDetectado = resolverRolPrincipal(loginRes?.user?.rol || 'jugador', usuarioDetectado);
      const requiereCambioClave = passInput === '12345' || Boolean(loginRes?.user?.forzar_clave);

      // Setear el token de inmediato: los pasos de onboarding (completar
      // perfil) llaman a endpoints protegidos antes de que exista sesión final.
      setSesionToken(loginRes?.token || null);
      api.setAuthToken(loginRes?.token || null);

      if(requiereCambioClave) {
        setRolUsuarioTemporal(perfilDetectado);
        setOnboardingCuenta(usuarioDetectado);
        setOnboardingCuentaDetalle(null);
        setOnboardingCamposPendientes([]);
        setOnboardingPerfilDraft({
          nombres: '',
          apellido_paterno: '',
          apellido_materno: '',
          telefono: '',
          direccion: '',
          comuna: '',
          foto_perfil_url: '',
        });
        setOnboardingPasswordActual(passInput);
        setOnboardingPassword('');
        setOnboardingPasswordConfirm('');
        setIsOnboarding(true);
        setOnboardingStep(1);
        setOnboardingProgress(15);
      } else {
        iniciarSesionFinal(perfilDetectado, usuarioDetectado, loginRes?.token || null);
      }
    } catch (error) {
      if (error?.code === 'USAR_CODIGO_CORREO') {
        setPassInput('');
        // eslint-disable-next-line react-hooks/purity -- dentro del manejador de ingreso, no del render
        setCodigoCorreoPendiente({ destino: error.datos?.destino || '', solicitadoEn: Date.now() });
        showToast({ message: error.message, type: 'info' });
        return;
      }
      const rutIngresado = String(rutInput || '').trim().toLowerCase();
      const passIngresada = String(passInput || '').trim();
      // Solo en `npm run dev`: en el build de producción la lista (con claves) no debe ir en el JS público.
      const cuentaDemo = (import.meta.env.DEV ? cuentasDemo : []).find((cuenta) => {
        const rutDemo = String(cuenta?.rut || '').trim().toLowerCase();
        const correoDemo = String(cuenta?.correo || '').trim().toLowerCase();
        const passDemo = String(cuenta?.password || '').trim();
        return passDemo === passIngresada && (rutDemo === rutIngresado || correoDemo === rutIngresado);
      });

      const esEntornoLocal = typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname);
      if (esEntornoLocal && cuentaDemo) {
        iniciarSesionFinal(cuentaDemo.perfil, {
          id: `demo-${cuentaDemo.perfil}`,
          nombre: cuentaDemo.etiqueta || cuentaDemo.perfil,
          correo: cuentaDemo.correo || '',
          rut: cuentaDemo.rut || '',
          rol: cuentaDemo.perfil,
          perfil_principal: cuentaDemo.perfil,
          access_profiles: [cuentaDemo.perfil],
        });
        return;
      }
      showToast({ message: error.message || 'No se pudo iniciar sesión. Revisa RUT y contraseña.', type: 'error' });
    }
  };

  const avanzarOnboarding = async () => {
    if (onboardingStep === 1) {
      const nuevaClave = String(onboardingPassword || '').trim();
      const confirmacion = String(onboardingPasswordConfirm || '').trim();
      if (nuevaClave.length < 5) {
        showToast({ message: 'La nueva contraseña debe tener al menos 5 caracteres.', type: 'error' });
        return;
      }
      if (nuevaClave !== confirmacion) {
        showToast({ message: 'La confirmación de contraseña no coincide.', type: 'error' });
        return;
      }
      if (!onboardingCuenta?.rut) {
        showToast({ message: 'No se pudo identificar la cuenta para actualizar contraseña.', type: 'error' });
        return;
      }

      let onboardingInfo;
      try {
        await api.authAPI.changePassword({
          rut: onboardingCuenta.rut,
          currentPassword: onboardingPasswordActual,
          newPassword: nuevaClave,
        });

        onboardingInfo = await cargarCuentaOnboarding(onboardingCuenta);
      } catch (error) {
        showToast({ message: error.message || 'No se pudo actualizar la contraseña.', type: 'error' });
        return;
      }

      const pendiente = onboardingInfo?.camposPendientes || [];
      if (pendiente.length === 0) {
        setIsOnboarding(false);
        setOnboardingPassword('');
        setOnboardingPasswordConfirm('');
        setOnboardingPasswordActual('');
        setOnboardingCamposPendientes([]);
        setOnboardingCuentaDetalle(null);
        iniciarSesionFinal(rolUsuarioTemporal, onboardingCuenta);
        return;
      }

      setOnboardingStep(2);
      setOnboardingProgress(70);
      return;
    }

    if (onboardingStep === 2) {
      if (!onboardingCuenta?.id) {
        showToast({ message: 'No se pudo identificar la cuenta para completar perfil.', type: 'error' });
        return;
      }

      const faltantesTexto = onboardingCamposPendientes.filter((campo) => campo !== 'foto_perfil_url');
      const faltanteTextoInvalido = faltantesTexto.find((campo) => !String(onboardingPerfilDraft[campo] || '').trim());
      if (faltanteTextoInvalido) {
        showToast({ message: 'Completa todos los datos pendientes antes de continuar.', type: 'error' });
        return;
      }

      try {
        const payload = {};
        onboardingCamposPendientes.forEach((campo) => {
          payload[campo] = String(onboardingPerfilDraft[campo] || '').trim();
        });
        if (String(onboardingPerfilDraft.foto_perfil_url || '').trim()) {
          payload.foto_perfil_url = onboardingPerfilDraft.foto_perfil_url;
        }
        await api.cuentasAPI.update(onboardingCuenta.id, payload);
      } catch (error) {
        showToast({ message: error.message || 'No se pudieron guardar los datos pendientes.', type: 'error' });
        return;
      }
    }

    setIsOnboarding(false);
    setOnboardingPassword('');
    setOnboardingPasswordConfirm('');
    setOnboardingPasswordActual('');
    setOnboardingCuentaDetalle(null);
    setOnboardingCamposPendientes([]);
    iniciarSesionFinal(rolUsuarioTemporal, onboardingCuenta);
  };

  const iniciarSesionFinal = (perfil, usuario = null, token = undefined) => {
    const tokenFinal = token !== undefined ? token : sesionToken;
    setSesionToken(tokenFinal);
    api.setAuthToken(tokenFinal);

    const perfilNormalizado = resolverRolPrincipal(perfil, usuario);
    const usuarioNormalizado = usuario ? {
      ...usuario,
      rol: resolverRolPrincipal(usuario.rol || perfilNormalizado, usuario),
      access_profiles: Array.from(new Set([
        ...(Array.isArray(usuario.access_profiles) ? usuario.access_profiles.map((r) => normalizarRol(r)) : []),
        normalizarRol(usuario.perfil_principal || ''),
        resolverRolPrincipal(usuario.rol || perfilNormalizado, usuario),
      ].filter(Boolean))),
    } : {
      id: `rol-${perfilNormalizado}`,
      nombre: perfilNormalizado,
      correo: '',
      rut: '',
      rol: perfilNormalizado,
      access_profiles: [perfilNormalizado],
    };

    setRolUsuario(perfilNormalizado);
    setUsuarioAutenticado(usuarioNormalizado);

    // El invitado no tiene fila en "jugadores", así que el efecto que deriva
    // pupiloActivo desde pupilosDisponibles (esJugadorAutenticado/esPerfilFamiliar)
    // nunca lo cubre — sin esto la Tarjeta se queda en "Cargando..." para siempre.
    if (perfilNormalizado === 'visita') {
      setPupiloActivo({
        id: usuarioNormalizado.id || 'visita',
        rut: usuarioNormalizado.rut || '',
        nombre: usuarioNormalizado.nombre || '',
        club_nombre: usuarioNormalizado.club_nombre || '',
        club_logo_url: usuarioNormalizado.club_logo_url || '',
      });
    }

    // Todos los perfiles entran al Muro (pedido del club, dic-2026).
    const pantallaActiva = 'comunicaciones';
    setPantallaActiva(pantallaActiva);
    
    // Guardar sesión inmediatamente para todos los usuarios (sin requerimiento de contraseña en siguiente acceso)
    window.localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({
        rol: perfilNormalizado,
        usuario: usuarioNormalizado,
        pantallaActiva: pantallaActiva,
        token: tokenFinal,
        savedAt: new Date().toISOString(),
      })
    );
    
    setRutInput(''); setPassInput(''); setMostrarFormularioLogin(false);

    // Recargar datos con el token recién autenticado: el fetch inicial (al montar la app)
    // corre sin sesión y sus resultados protegidos quedan vacíos; sin este refresh, la sesión
    // arranca con jugadores/cuentas/pagos vacíos hasta que algo más dispare una recarga manual.
    void cargarDatos({ rolActivo: perfilNormalizado });
  };

  const cerrarSesion = () => {
    setShowModalSalir(false);
    setCuentaPropia(null);
    setCorreoOmitidoSesion(false);
    setRolUsuario(null);
    setUsuarioAutenticado(null);
    setSesionToken(null);
    api.setAuthToken(null);
    setPantallaActiva('comunicaciones');
    setMostrarFormularioLogin(false);
    setShowSettings(false);
    setVistaAdmin('dashboard');
    setIsOnboarding(false);
    setOnboardingPassword('');
    setOnboardingPasswordConfirm('');
    setOnboardingPasswordActual('');
    setOnboardingCuenta(null);
    setOnboardingCuentaDetalle(null);
    setOnboardingCamposPendientes([]);
    setOnboardingPerfilDraft({
      nombres: '',
      apellido_paterno: '',
      apellido_materno: '',
      telefono: '',
      direccion: '',
      comuna: '',
      foto_perfil_url: '',
    });
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
  };

  // Si cualquier llamada a la API devuelve 401 (token vencido/ inválido),
  // forzar el mismo cierre de sesión que el botón "Salir".
  useEffect(() => {
    api.setUnauthorizedHandler(cerrarSesion);
    return () => api.setUnauthorizedHandler(null);
  }, []);

  // Si un admin cambia el perfil de esta cuenta con la sesión abierta, el
  // backend ya aplica el nuevo perfil en cada request (authenticate lee la
  // BD), pero el menú seguía mostrando las secciones del perfil anterior
  // hasta volver a entrar. cuentaPropia se refresca cada 20 s: si el perfil
  // cambió, se cierra la sesión con un aviso para entrar con el nuevo.
  useEffect(() => {
    if (!cuentaPropia || !usuarioAutenticado || isOnboarding) return;
    if (String(cuentaPropia.id) !== String(usuarioAutenticado.id)) return;
    const perfilBD = resolverRolPrincipal(cuentaPropia.rol, { perfil_principal: cuentaPropia.perfil_principal, rol: cuentaPropia.rol });
    const perfilSesion = resolverRolPrincipal(usuarioAutenticado.rol, { perfil_principal: usuarioAutenticado.perfil_principal, rol: usuarioAutenticado.rol });
    if (!perfilBD || !perfilSesion || perfilBD === perfilSesion) return;
    cerrarSesion();
    showToast({ message: 'Tu perfil fue actualizado por la administración. Vuelve a ingresar para ver tus secciones.', type: 'info' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cuentaPropia]);

  // El backend responde 403 "cambio de clave requerido" cuando la cuenta tiene
  // forzar_clave activo. Durante el onboarding es esperable (todavía no se
  // cambia la clave) y no se hace nada; con una sesión ya abierta (ej. un
  // admin reseteó la clave) se cierra para que al volver a entrar aparezca
  // el paso de cambio de contraseña.
  const isOnboardingRef = useRef(isOnboarding);
  useEffect(() => {
    isOnboardingRef.current = isOnboarding;
  }, [isOnboarding]);
  useEffect(() => {
    api.setCambioClaveRequeridoHandler(() => {
      if (isOnboardingRef.current) return;
      cerrarSesion();
      showToast({ message: 'Debes cambiar tu contraseña. Vuelve a iniciar sesión.', type: 'error' });
    });
    return () => api.setCambioClaveRequeridoHandler(null);
  }, []);

  const toggleSettingsPanel = () => {
    if (!rolUsuario) return;
    setShowSettings((prev) => {
      const next = !prev;
      if (next) {
        setMostrarNotificaciones(false);
      }
      return next;
    });
  };

  const toggleNotificationsPanel = () => {
    setMostrarNotificaciones((prev) => {
      const next = !prev;
      if (next) {
        setShowSettings(false);
      }
      return next;
    });
  };

  const extractBuildHashFromUrl = (assetUrl = '') => {
    const safeUrl = String(assetUrl || '').trim();
    const match = safeUrl.match(/\/assets\/index-([a-zA-Z0-9_-]+)\.js/i);
    return match?.[1] || '';
  };

  const getCurrentBuildHash = () => {
    if (typeof document === 'undefined') return '';
    const scripts = Array.from(document.querySelectorAll('script[src]'));
    const indexScript = scripts.find((script) => {
      const src = script.getAttribute('src') || '';
      return /\/assets\/index-[a-zA-Z0-9_-]+\.js/i.test(src);
    });
    return extractBuildHashFromUrl(indexScript?.getAttribute('src') || '');
  };

  const getLatestBuildHashFromHtml = (html = '') => {
    const safeHtml = String(html || '');
    const match = safeHtml.match(/\/assets\/index-([a-zA-Z0-9_-]+)\.js/i);
    return match?.[1] || '';
  };

  const checkLatestAppVersion = async ({ manual = false } = {}) => {
    if (typeof window === 'undefined') return null;
    if (appVersionCheckInFlightRef.current) return null;

    appVersionCheckInFlightRef.current = true;
    setAppVersionState((prev) => ({
      ...prev,
      checking: true,
      error: '',
      currentBuild: prev.currentBuild || getCurrentBuildHash(),
    }));

    try {
      const basePath = `${window.location.origin}${window.location.pathname}`;
      const response = await fetch(`${basePath}?app-version-check=${Date.now()}`, {
        cache: 'no-store',
      });
      const html = await response.text();
      const latestBuild = getLatestBuildHashFromHtml(html);
      const currentBuild = getCurrentBuildHash();
      const hasHashes = Boolean(currentBuild && latestBuild);
      const hasUpdate = hasHashes ? currentBuild !== latestBuild : false;

      const nextState = {
        checking: false,
        hasUpdate,
        isLatest: hasHashes ? !hasUpdate : true,
        currentBuild,
        latestBuild,
        error: '',
        lastCheckedAt: new Date().toISOString(),
      };

      setAppVersionState(nextState);
      return nextState;
    } catch (error) {
      const message = manual
        ? (error?.message || 'No se pudo verificar la versión de la app.')
        : '';
      setAppVersionState((prev) => ({
        ...prev,
        checking: false,
        error: message,
        currentBuild: prev.currentBuild || getCurrentBuildHash(),
        lastCheckedAt: new Date().toISOString(),
      }));
      return null;
    } finally {
      appVersionCheckInFlightRef.current = false;
    }
  };

  const handleUpdateAppClick = async () => {
    const resultado = await checkLatestAppVersion({ manual: true });
    const debeActualizar = Boolean(resultado?.hasUpdate || appVersionState.hasUpdate);

    if (debeActualizar) {
      const destino = `${window.location.origin}${window.location.pathname}?fresh=app-update-${Date.now()}`;
      window.location.assign(destino);
      return;
    }

    if (resultado && !resultado.hasUpdate) {
      showToast({ message: 'Ya tienes la ultima version disponible.', type: 'info' });
    }
  };

  useEffect(() => {
    void checkLatestAppVersion();
    const intervalId = window.setInterval(() => {
      void checkLatestAppVersion();
    }, 120000);

    return () => window.clearInterval(intervalId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sin este refresco, el muro y "Control de Citaciones" solo se actualizaban
  // en la carga inicial de la sesión: si otra persona respondía una citación
  // en otra sesión, no se veía hasta recargar la página manualmente.
  // Solo con sesión y con la pestaña visible (ver useIntervaloVisible).
  useIntervaloVisible(() => {
    if (!api.getAuthToken()) return;
    void cargarCitacionesYNotificaciones();
  }, 20000);
  // El plantel cambia poco y cada guardado propio ya lo recarga: basta cada 5 min.
  useIntervaloVisible(() => {
    if (!api.getAuthToken()) return;
    void recargarJugadoresLigero();
  }, 5 * 60 * 1000);

  // Refresca los permisos_override de la PROPIA cuenta — sin esto, un módulo
  // que el super_admin le activa a otro usuario nunca se reflejaba para ese
  // usuario: permisosPorUsuario solo se llenaba cuando el admin guardaba una
  // cuenta en SU PROPIA sesión (recargarUsuariosAdmin), nunca en el login
  // normal de la cuenta afectada (GET /api/cuentas está gateado a
  // admin_dashboard, así que un no-admin nunca podía traer su propio
  // permisos_override por esa vía). GET /api/cuentas/:id sí es self-service
  // (requireOwnerIdOrModule), así que cada sesión puede pedir la suya propia.
  // Efecto separado del de citaciones/notificaciones de arriba para no
  // arriesgar esa lógica ya probada.
  useEffect(() => {
    const idPropio = usuarioAutenticado?.id;
    if (!idPropio || !Number.isFinite(Number(idPropio))) return undefined;

    const refrescarPermisosPropios = async () => {
      try {
        const cuentaPropia = await api.cuentasAPI.getById(idPropio);
        setPermisosPorUsuario((prev) => ({ ...prev, [idPropio]: cuentaPropia?.permisos_override || {} }));
        if (cuentaPropia?.id) setCuentaPropia(cuentaPropia);
      } catch (error) {
        // silencioso — no debe interrumpir la sesión si falla
      }
    };

    void refrescarPermisosPropios();
  }, [usuarioAutenticado?.id]);

  useEffect(() => {
    if (!cuentaPropia || (cuentasAdminRef.current || []).length > 0) return;
    // La cuota del deportista también depende de la cuenta de la familia
    // (socio+apoderado paga tarifa rebajada, monto acordado, etc.).
    setMorososAdmin(construirMorososDesdePagos(
      pagosMensualidadesAdmin || [], jugadoresAdminRef.current, [cuentaPropia], cuentaPropia
    ));
    setSociosMorosos(construirSociosMorosos(
      pagosMensualidadesAdmin || [], [cuentaPropia], utmVigenteRef.current, utmHistoricoRef.current
    ));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cuentaPropia, pagosMensualidadesAdmin]);

  useIntervaloVisible(async () => {
    const idPropio = usuarioAutenticado?.id;
    if (!idPropio || !Number.isFinite(Number(idPropio))) return;
    try {
      const cuentaPropia = await api.cuentasAPI.getById(idPropio);
      setPermisosPorUsuario((prev) => ({ ...prev, [idPropio]: cuentaPropia?.permisos_override || {} }));
      if (cuentaPropia?.id) setCuentaPropia(cuentaPropia);
    } catch {
      // silencioso — no debe interrumpir la sesión si falla
    }
  }, 20000, [usuarioAutenticado?.id]);

  useEffect(() => {
    if (!showSettings && !mostrarNotificaciones) return;

    const onPointerDown = (event) => {
      const target = event.target;
      const clicEnSettings = settingsPanelRef.current?.contains(target) || settingsButtonRef.current?.contains(target);
      const clicEnNotificaciones = notificationsPanelRef.current?.contains(target) || notificationsButtonRef.current?.contains(target);

      if (clicEnSettings || clicEnNotificaciones) return;

      setShowSettings(false);
      setMostrarNotificaciones(false);
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown);

    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
    };
  }, [showSettings, mostrarNotificaciones]);

  const restaurarPermisosAntesCancelacion = (snapshot) => {
    if (!snapshot || typeof snapshot !== 'object') return;
    // Restore override state from snapshot taken when the edit was opened.
    // snapshot shape: { [usuarioId]: { [moduloId]: boolean, ... }, ... }
    setPermisosPorUsuario((prev) => {
      const restored = { ...prev };
      for (const [id, permisos] of Object.entries(snapshot)) {
        // Derive only the overrides from the snapshot (diff vs role base).
        // We store the snapshot as matrixPermisos entries (effective), so we must
        // restore permisosPorUsuario (overrides only) from the cuentasAdmin original.
        const cuentaOriginal = cuentasAdmin.find(
          (c) => String(c.id ?? c.rut ?? c.correo) === String(id)
        );
        const override = cuentaOriginal?.permisos_override &&
          typeof cuentaOriginal.permisos_override === 'object'
            ? cuentaOriginal.permisos_override
            : {};
        restored[id] = override;
        void permisos;
      }
      return restored;
    });
  };

  // Función para togglear un permiso específico
  const togglePermiso = (usuarioId, modulo) => {
    // Invierte el valor EFECTIVO actual (rol + override persistido + edición
    // de esta sesión, ya combinados en matrixPermisosBase), no solo lo que
    // haya en permisosPorUsuario — si no, un módulo ya activo por un
    // override guardado en una sesión anterior no se podía apagar al primer
    // clic (el valor de sesión partía undefined, !undefined siempre da true).
    const entry = matrixPermisosBase.find((u) => u.id === usuarioId);
    const efectivoActual = entry ? Boolean(entry.permisos[modulo]) : false;
    setPermisosPorUsuario((prev) => ({
      ...prev,
      [usuarioId]: {
        ...(prev[usuarioId] || {}),
        [modulo]: !efectivoActual,
      },
    }));
  };

  const recargarUsuariosAdmin = async () => {
    const [cuentasRes, cuentasIncompletasRes, jugadoresRes, jugadoresVisitaRes] = await Promise.all([
      api.cuentasAPI.getAll(),
      api.cuentasAPI.getIncompletas(),
      api.jugadoresAPI.getAll(),
      api.jugadoresVisitaAPI.getAll(),
    ]);

    // Store only the persisted OVERRIDES — not fully resolved permission maps.
    // Effective permissions are always computed on-demand via obtenerPermisosEfectivos().
    const overridesPorUsuario = Array.isArray(cuentasRes)
      ? cuentasRes.reduce((acc, cuenta) => {
          const idUsuario = cuenta.id ?? cuenta.id_usuario ?? cuenta.id_cuenta ?? cuenta.rut ?? cuenta.correo;
          if (idUsuario == null) return acc;

          const override = cuenta.permisos_override && typeof cuenta.permisos_override === 'object'
            ? cuenta.permisos_override
            : {};

          acc[idUsuario] = override;
          return acc;
        }, {})
      : {};

    setCuentasAdmin(Array.isArray(cuentasRes) ? cuentasRes : []);
    setCuentasIncompletas(Array.isArray(cuentasIncompletasRes) ? cuentasIncompletasRes : []);
    setJugadoresAdmin(Array.isArray(jugadoresRes) ? jugadoresRes : []);
    setJugadoresVisitaAdmin(Array.isArray(jugadoresVisitaRes) ? jugadoresVisitaRes : []);
    setPermisosPorUsuario(overridesPorUsuario);
  };

  const recargarPagosMensualidades = async () => {
    const pagosRes = await api.pagosMensualidadesAPI.getAll();
    setPagosMensualidadesAdmin(Array.isArray(pagosRes) ? pagosRes : []);
    setPagosPendientesAdmin(
      Array.isArray(pagosRes)
        ? pagosRes.filter((p) => (p.estado_pago || '').toLowerCase() === 'pendiente')
        : []
    );
    setMorososAdmin(
      Array.isArray(pagosRes)
        ? construirMorososDesdePagos(pagosRes, jugadoresAdminRef.current, cuentasParaSocios(cuentasAdminRef.current))
        : []
    );
    setSociosMorosos(
      Array.isArray(pagosRes)
        ? construirSociosMorosos(pagosRes, cuentasParaSocios(cuentasAdminRef.current), utmVigenteRef.current, utmHistoricoRef.current)
        : []
    );
  };

  // Sin este poll, un pago aprobado/rechazado por un admin (o un abono
  // registrado por una familia) solo se veía reflejado — calendario verde,
  // conteo de morosos, recaudación — en la sesión que hizo el cambio; todas
  // las demás sesiones abiertas (otro admin en Tesorería, la propia familia
  // mirando "Mi Cuenta") se quedaban con el dato viejo hasta recargar la
  // página a mano. Efecto propio (no el de citaciones/jugadores de arriba)
  // porque recargarPagosMensualidades se declara después de aquel — juntarlos
  // ahí violaba el orden de declaración de variables (lint real, no cosmético).
  useIntervaloVisible(() => {
    if (!api.getAuthToken()) return;
    void recargarPagosMensualidades();
  }, 20000);

  const guardarCuentaAdmin = async (payload, id = null) => {
    const rutPayload = String(payload?.rut || '').trim();
    if (!id && (!rutPayload || !api.validarRutChileno(rutPayload))) {
      throw new Error('RUT invalido para la cuenta.');
    }
    if (id && rutPayload && !api.validarRutChileno(rutPayload)) {
      throw new Error('RUT invalido para la cuenta.');
    }

    if (id) {
      await api.cuentasAPI.update(id, payload);
    } else {
      await api.cuentasAPI.create(payload);
    }

    await recargarUsuariosAdmin();
  };

  const guardarJugadorAdmin = async (payload, rutOriginal = null) => {
    if (!payload?.rut_jugador) {
      throw new Error('RUT del deportista es obligatorio.');
    }

    if (!api.validarRutChileno(payload.rut_jugador)) {
      throw new Error('RUT chileno inválido para el deportista.');
    }

    if (rutOriginal && String(payload.rut_jugador || '').trim().toUpperCase() !== String(rutOriginal || '').trim().toUpperCase()) {
      // Keep original record for traceability and create corrected record with the new RUT.
      await api.jugadoresAPI.update(rutOriginal, { estado: 'BAJA' });
      await api.jugadoresAPI.create({ ...payload, estado: payload.estado || 'ACTIVO' });
    } else if (rutOriginal) {
      await api.jugadoresAPI.update(rutOriginal, payload);
    } else {
      await api.jugadoresAPI.create(payload);
    }

    await recargarUsuariosAdmin();
  };

  const eliminarCuentaAdmin = async (idCuenta) => {
    if (!idCuenta) {
      throw new Error('ID de cuenta inválido.');
    }

    await api.cuentasAPI.delete(idCuenta, usuarioAutenticado);
    await recargarUsuariosAdmin();
  };

  const eliminarJugadorAdmin = async (rutJugador) => {
    const rut = String(rutJugador || '').trim();
    if (!rut) {
      throw new Error('RUT del deportista inválido.');
    }

    await api.jugadoresAPI.delete(rut, usuarioAutenticado);
    await recargarUsuariosAdmin();
    await recargarPagosMensualidades();
  };

  const guardarJugadorVisitaAdmin = async (payload, id = null) => {
    if (id) {
      await api.jugadoresVisitaAPI.update(id, payload);
    } else {
      await api.jugadoresVisitaAPI.create(payload);
    }

    const visitaRes = await api.jugadoresVisitaAPI.getAll();
    setJugadoresVisitaAdmin(Array.isArray(visitaRes) ? visitaRes : []);
  };

  const validarPagoMensualidad = async (id, estadoPago) => {
    await api.pagosMensualidadesAPI.validar(id, estadoPago);
    await recargarPagosMensualidades();
  };

  const sincronizarDatosDesdeSheets = async () => {
    await cargarDatos({ manual: true });
    generarAlertas();
  };

  const publicarMaterialAcademia = async ({ titulo, url, tipo, rama, categorias }) => {
    const tipoComunicado = tipo === 'video'
      ? 'Academia-Video'
      : tipo === 'imagen'
        ? 'Academia-Imagen'
        : 'Academia-Documento';

    await api.comunicacionesAPI.create({
      titulo,
      cuerpo_texto: url,
      tipo: tipoComunicado,
      rama: rama || 'General',
      categoria: (categorias && categorias[0]) || 'General',
      categorias_objetivo: Array.isArray(categorias) ? categorias : [],
      urgencia: 'Baja',
      solicita_asistencia: false,
    });

    await cargarDatos({ manual: true });
  };

  const subirVideoAcademia = async ({ titulo, archivo, rama, categorias }, { onProgress } = {}) => {
    const formData = new FormData();
    formData.append('archivo', archivo);
    formData.append('titulo', titulo);
    formData.append('rama', rama || 'General');
    formData.append('categoria', (categorias && categorias[0]) || 'General');
    formData.append('categorias_objetivo', JSON.stringify(Array.isArray(categorias) ? categorias : []));

    await api.academiaVideosAPI.subir(formData, { onProgress });
    await cargarDatos({ manual: true });
  };

  const crearQuizAcademia = async ({ titulo, pregunta, opciones, respuestaCorrecta, rama, categorias }) => {
    await api.quizAPI.create({
      titulo,
      tipo_quiz: 'academia',
      rama: rama || 'General',
      categorias_objetivo: Array.isArray(categorias) ? categorias : [],
      pregunta,
      opciones_json: opciones,
      respuesta_correcta: respuestaCorrecta,
      dificultad: 'media',
    });

    await cargarDatos({ manual: true });
  };

  const guardarPizarraAcademia = async ({ nombre_tactica, descripcion, rama, categorias, imagenBlob }) => {
    const formData = new FormData();
    if (imagenBlob) formData.append('archivo', imagenBlob, 'pizarra.png');
    formData.append('nombre_tactica', nombre_tactica);
    formData.append('descripcion', descripcion || '');
    formData.append('rama', rama || 'General');
    formData.append('categorias_objetivo', JSON.stringify(Array.isArray(categorias) ? categorias : []));

    await api.academiaPizarrasAPI.guardar(formData);
    await cargarDatos({ manual: true });
  };

  // Publicar/despublicar solo manda { id, activo }: sin esto se enviaba
  // categorias_objetivo: [] y el contenido quedaba visible para todas las categorías.
  const categoriasSiVienen = (categorias) => (Array.isArray(categorias) ? { categorias_objetivo: categorias } : {});

  // Edición/borrado para el panel "Mis Publicaciones" de Academia — mismo
  // patrón que los 4 handlers de arriba (llamar API, recargar datos).
  const actualizarMaterialAcademia = async ({ id, titulo, url, rama, categorias, activo }) => {
    await api.comunicacionesAPI.update(id, {
      titulo, cuerpo_texto: url, rama, ...categoriasSiVienen(categorias), activo,
    });
    await cargarDatos({ manual: true });
  };

  const eliminarMaterialAcademia = async (id) => {
    await api.comunicacionesAPI.delete(id);
    await cargarDatos({ manual: true });
  };

  const actualizarVideoAcademia = async ({ id, titulo, rama, categorias, activo }) => {
    await api.academiaVideosAPI.actualizar(id, {
      titulo, rama, ...categoriasSiVienen(categorias), activo,
    });
    await cargarDatos({ manual: true });
  };

  const eliminarVideoAcademia = async (id) => {
    await api.academiaVideosAPI.borrar(id);
    await cargarDatos({ manual: true });
  };

  const actualizarPizarraAcademia = async ({ id, nombre_tactica, descripcion, rama, categorias, activo }) => {
    await api.academiaPizarrasAPI.actualizar(id, {
      nombre_tactica, descripcion, rama, ...categoriasSiVienen(categorias), activo,
    });
    await cargarDatos({ manual: true });
  };

  const eliminarPizarraAcademia = async (id) => {
    await api.academiaPizarrasAPI.borrar(id);
    await cargarDatos({ manual: true });
  };

  const actualizarQuizAcademia = async ({ id, titulo, pregunta, opciones, respuestaCorrecta, rama, categorias, activo }) => {
    await api.quizAPI.actualizar(id, {
      titulo, pregunta, opciones_json: opciones, respuesta_correcta: respuestaCorrecta,
      rama, ...categoriasSiVienen(categorias), activo,
    });
    await cargarDatos({ manual: true });
  };

  const eliminarQuizAcademia = async (id) => {
    await api.quizAPI.borrar(id);
    await cargarDatos({ manual: true });
  };

  const recargarComunicacionesResumen = async () => {
    try {
      const comunicacionesRes = await api.comunicacionesAPI.getAll();
      const comunicacionesTransformadas = mapComunicacionesResumen(comunicacionesRes);
      setComunicaciones(comunicacionesTransformadas);
      const materiales = comunicacionesTransformadas.filter((c) =>
        ['academia-video', 'academia-imagen', 'academia-documento'].includes((c.TIPO_COMUNICADO || '').toLowerCase())
      );
      setMaterialesAcademia(materiales);
    } catch {
      setComunicaciones([]);
      setMaterialesAcademia([]);
    }
  };

  const recargarPartidosResumen = async () => {
    try {
      const partidosLiveRes = await api.partidosLiveAPI.getAll();
      setPartidosResumen(mapPartidosResumen(partidosLiveRes));
    } catch {
      setPartidosResumen([]);
    }
  };

  // ==========================================
  // 4. COMPONENTES VISUALES (PÚBLICO Y ONBOARDING)
  // ==========================================

  // ==========================================
  // 5. LOGICA DE NOTIFICACIONES, BUSQUEDA Y REPORTES
  // ==========================================

  const addNotificacion = (tipo, titulo, descripcion, comId = null) => {
    const nuevaNotif = {
      id: nextId(),
      tipo: tipo, // 'comentario', 'rsvp', 'comunicacion', 'encuesta'
      titulo: titulo,
      descripcion: descripcion,
      comId: comId,
      timestamp: new Date(),
      leida: false
    };
    setNotificaciones([nuevaNotif, ...notificaciones]);
    // Auto-dismiss después de 5 segundos si es de tipo automático
    setTimeout(() => {
      setNotificaciones(notifs => notifs.filter(n => n.id !== nuevaNotif.id));
    }, 5000);
  };

  const buscarGlobal = (query) => {
    if(!query.trim()) {
      setResultadosBusqueda({ comunicaciones: [], comentarios: [], usuarios: [] });
      return;
    }
    
    const q = query.toLowerCase();
    
    // Buscar en comunicaciones
    const comResultados = comunicaciones.filter(c =>
      c.TITULO.toLowerCase().includes(q) || c.CUERPO_TEXTO.toLowerCase().includes(q)
    );

    // Buscar en comentarios
    const comentResultados = [];
    Object.entries(comentariosUI).forEach(([comId, comentarios]) => {
      comentarios.forEach(c => {
        if(c.texto.toLowerCase().includes(q)) {
          comentResultados.push({...c, comId});
        }
        c.respuestas?.forEach(r => {
          if(r.texto.toLowerCase().includes(q)) {
            comentResultados.push({...r, comId, esRespuesta: true});
          }
        });
      });
    });

    // Buscar usuarios
    const usuarios = new Set();
    Object.values(comentariosUI).forEach(comentarios => {
      comentarios.forEach(c => usuarios.add(c.usuario));
    });
    const userResultados = Array.from(usuarios).filter(u => u.toLowerCase().includes(q));

    setResultadosBusqueda({
      comunicaciones: comResultados,
      comentarios: comentResultados,
      usuarios: userResultados
    });
  };

  const calcularReportes = () => {
    // Engagement: total comentarios, reacciones, RSVP
    const totalComentarios = Object.values(comentariosUI).reduce((acc, comentarios) => {
      return acc + comentarios.length + comentarios.reduce((s, c) => s + (c.respuestas?.length || 0), 0);
    }, 0);

    const totalReacciones = comunicaciones.reduce((acc, c) => {
      return acc + Object.values(c.reacciones || {}).reduce((s, v) => s + v, 0);
    }, 0);

    const totalRSVP = comunicaciones.reduce((acc, c) => {
      return acc + (c.asistencias?.length || 0);
    }, 0);

    // Top comentaristas
    const comentaristaCount = {};
    Object.values(comentariosUI).forEach(comentarios => {
      comentarios.forEach(c => {
        comentaristaCount[c.usuario] = (comentaristaCount[c.usuario] || 0) + 1 + (c.respuestas?.length || 0);
      });
    });
    const topComentaristas = Object.entries(comentaristaCount)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([usuario, count]) => ({usuario, count}));

    // Comunicaciones top
    const comTop = comunicaciones
      .map(c => ({
        titulo: c.TITULO,
        comentarios: (comentariosUI[c.id] || []).length,
        reacciones: Object.values(c.reacciones || {}).reduce((s, v) => s + v, 0),
        rsvp: (c.asistencias || []).length
      }))
      .sort((a, b) => (b.comentarios + b.reacciones + b.rsvp) - (a.comentarios + a.reacciones + a.rsvp))
      .slice(0, 5);

    return { totalComentarios, totalReacciones, totalRSVP, topComentaristas, comTop };
  };

  // FASE 6: Funciones de Gráficos, PDF y Historial
  const addNotificacionHistorial = (tipo, titulo, descripcion) => {
    const notif = {
      id: nextId(),
      tipo, titulo, descripcion,
      timestamp: new Date(),
      leida: false
    };
    setHistorialNotificaciones([notif, ...historialNotificaciones]);
    setNotificaciones([notif, ...notificaciones]);
  };

  const exportarReportePDF = () => {
    const contenido = `
    ╔════════════════════════════════════════════════════════════════╗
    ║           REPORTE DE ACTIVIDAD - CENTRO DE CULTURA FÍSICA      ║
    ║                        ${new Date().toLocaleDateString('es-CL')}                          ║
    ╚════════════════════════════════════════════════════════════════╝
    
    ENGAGEMENT METRICS
    ──────────────────────────────────────────────────────────────
    Comentarios Totales:        ${Object.values(comentariosUI).reduce((acc, comentarios) => {
      return acc + comentarios.length + comentarios.reduce((s, c) => s + (c.respuestas?.length || 0), 0);
    }, 0)}
    Reacciones Totales:         ${comunicaciones.reduce((acc, c) => {
      return acc + Object.values(c.reacciones || {}).reduce((s, v) => s + v, 0);
    }, 0)}
    Confirmaciones de Asistencia: ${comunicaciones.reduce((acc, c) => {
      return acc + (c.asistencias?.length || 0);
    }, 0)}
    
    COMUNICACIONES PUBLICADAS
    ──────────────────────────────────────────────────────────────
    ${comunicaciones.map((c, i) => `${i+1}. [${c.TIPO_COMUNICADO}] ${c.TITULO}`).join('\n')}
    
    USUARIOS MÁS ACTIVOS
    ──────────────────────────────────────────────────────────────
    ${(() => {
      const count = {};
      Object.values(comentariosUI).forEach(comentarios => {
        comentarios.forEach(c => {
          count[c.usuario] = (count[c.usuario] || 0) + 1 + (c.respuestas?.length || 0);
        });
      });
      return Object.entries(count)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([usuario, comentarios], i) => `${i+1}. ${usuario}: ${comentarios} comentarios`)
        .join('\n');
    })()}
    
    Generado automáticamente por Sistema de Gestión CCF
    `;
    
    // Crear blob y descargar
    const elemento = document.createElement('a');
    elemento.href = 'data:text/plain;charset=utf-8,' + encodeURIComponent(contenido);
    elemento.download = `Reporte_CCF_${hoyLocalISO()}.txt`;
    document.body.appendChild(elemento);
    elemento.click();
    document.body.removeChild(elemento);
    
    addNotificacionHistorial('reporte', 'Reporte Exportado', 'Archivo descargado exitosamente');
  };

  const renderGraficoSVG = (tipo) => {
    const reportes = calcularReportes();
    const ancho = 250, alto = 200;

    if(tipo === 'pie') {
      const total = reportes.totalComentarios + reportes.totalReacciones + reportes.totalRSVP;
      const pct1 = (reportes.totalComentarios / total) * 360;
      const pct2 = (reportes.totalReacciones / total) * 360;
      
      return (
        <svg width={ancho} height={alto} style={{marginTop: '20px'}}>
          <circle cx={ancho/2} cy={alto/2} r={60} fill="none" stroke="#E8E8E8" strokeWidth="40" opacity="0.3" />
          <circle cx={ancho/2} cy={alto/2} r={60} fill="none" stroke="var(--azul-electrico)" strokeWidth="40" 
            strokeDasharray={`${pct1 * 1.047} ${360 * 1.047}`} strokeLinecap="round" />
          <circle cx={ancho/2} cy={alto/2} r={60} fill="none" stroke="#34C759" strokeWidth="40" 
            strokeDasharray={`${pct2 * 1.047} ${360 * 1.047}`} strokeLinecap="round" 
            style={{transform: `rotate(${pct1}deg)`, transformOrigin: `${ancho/2}px ${alto/2}px`}} />
          <circle cx={ancho/2} cy={alto/2} r={30} fill="var(--blanco-tarjeta)" stroke="var(--borde-suave)" strokeWidth="1" />
          <text x={ancho/2} y={alto/2 + 5} textAnchor="middle" fontSize="16" fontWeight="800" fill="var(--azul-electrico)">
            {total}
          </text>
        </svg>
      );
    }

    if(tipo === 'bar') {
      const max = Math.max(reportes.totalComentarios, reportes.totalReacciones, reportes.totalRSVP);
      const h1 = (reportes.totalComentarios / max) * 120;
      const h2 = (reportes.totalReacciones / max) * 120;
      const h3 = (reportes.totalRSVP / max) * 120;
      
      return (
        <svg width={ancho} height={alto} style={{marginTop: '20px'}}>
          <rect x="20" y={140 - h1} width="40" height={h1} fill="var(--azul-electrico)" rx="4" />
          <rect x="85" y={140 - h2} width="40" height={h2} fill="#34C759" rx="4" />
          <rect x="150" y={140 - h3} width="40" height={h3} fill="#FF9500" rx="4" />
          <line x1="10" y1="140" x2="200" y2="140" stroke="var(--borde-suave)" strokeWidth="1" />
          <text x="40" y="160" textAnchor="middle" fontSize="10" fill="var(--texto-secundario)" fontWeight="600">Com.</text>
          <text x="105" y="160" textAnchor="middle" fontSize="10" fill="var(--texto-secundario)" fontWeight="600">Reac.</text>
          <text x="170" y="160" textAnchor="middle" fontSize="10" fill="var(--texto-secundario)" fontWeight="600">RSVP</text>
        </svg>
      );
    }

    return null;
  };

  // ========== FASE 7: DASHBOARD DE SALUD + ALERTAS INTELIGENTES ==========
  
  const calcularScoreDeCliente = () => {
    let score = 0;
    
    // 1. Comunicaciones activas (0-25 puntos)
    const comActivas = comunicaciones.filter(c => c.FECHA).length;
    score += Math.min(25, comActivas * 5);
    
    // 2. Engagement promedio (0-25 puntos)
    const totalReacciones = comunicaciones.reduce((sum, c) => sum + Object.values(c.reacciones || {}).reduce((s, r) => s + r, 0), 0);
    const totalComentarios = Object.values(comentariosUI).flat().length;
    score += Math.min(25, (totalReacciones + totalComentarios) * 2);
    
    // 3. Socios activos sin deuda (0-25 puntos)
    const sociosActivos = (cuentasAdmin || []).filter((c) => Boolean(c.es_socio)).length;
    score += Math.min(25, sociosActivos * 2);
    
    // 4. Alertas críticas (0-25 puntos - penalización)
    const alertasCriticas = alertas.filter(a => a.urgencia === 'Crítica').length;
    score -= alertasCriticas * 10;
    
    return Math.max(0, Math.min(100, score));
  };

  const generarAlertas = () => {
    const nuevasAlertas = [];
    
    // Alerta 1: Engagement bajo
    const totalEngagement = Object.values(comentariosUI).flat().length + 
                          comunicaciones.reduce((sum, c) => sum + Object.values(c.reacciones || {}).reduce((s, r) => s + r, 0), 0);
    if (totalEngagement < 15) {
      nuevasAlertas.push({
        id: nextId(),
        tipo: 'engagement',
        titulo: 'Engagement Bajo',
        descripcion: `Solo ${totalEngagement} interacciones en últimas 24h`,
        urgencia: 'Media',
        timestamp: new Date()
      });
    }
    
    // Alerta 2: Comunicaciones sin respuesta
    const comSinRespuesta = comunicaciones.filter(c => {
      const comentarios = comentariosUI[c.id] || [];
      return comentarios.length === 0 && c.solicita_asistencia;
    });
    if (comSinRespuesta.length > 0) {
      nuevasAlertas.push({
        id: nextId(),
        tipo: 'respuesta',
        titulo: 'Sin Respuestas',
        descripcion: `${comSinRespuesta.length} comunicaciones esperando respuesta`,
        urgencia: 'Baja',
        timestamp: new Date()
      });
    }
    
    // Alerta 4: Usuarios inactivos
    nuevasAlertas.push({
      id: nextId(),
      tipo: 'inactividad',
      titulo: 'Usuarios Inactivos',
      descripcion: '3 usuarios sin actividad > 7 días',
      urgencia: 'Baja',
      timestamp: new Date()
    });
    
    setAlertas(nuevasAlertas);
    setSaludDelSistema({
      estado: totalEngagement > 30 ? 'Óptimo' : totalEngagement > 15 ? 'Atención' : 'Crítico',
      color: totalEngagement > 30 ? 'var(--verde-victoria)' : totalEngagement > 15 ? 'var(--naranja-aviso)' : 'var(--rojo-alerta)'
    });
  };

  // ========== FASE 8: SISTEMA DE NOTIFICACIONES PUSH EN TIEMPO REAL ==========

  const crearPushNotificacion = (tipo, titulo, descripcion, urgencia = 'Baja') => {
    const nuevaPush = {
      id: nextId(),
      tipo,
      titulo,
      descripcion,
      urgencia,
      timestamp: new Date(),
      leida: false,
      visto: false
    };

    // Agregar a push activas
    setPushNotificaciones(prev => [...prev, nuevaPush]);
    
    // Agregar a historial
    setHistorialPushTotal(prev => [...prev, nuevaPush]);
    
    // Incrementar badge
    setBadgeCount(prev => prev + 1);

    // Mostrar notificación nativa del navegador si ya está autorizada
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(titulo, {
          body: descripcion,
          silent: true,
        });
      } catch (error) {
        console.log('No se pudo mostrar la notificación nativa');
      }
    }
    
    // Reproducir sonido si está habilitado
    if (preferenciasSonido.habilitado) {
      reproducirSonido(preferenciasSonido.sonidoAlerta);
    }
    
    // Simular vibración
    if (preferenciasSonido.vibración && navigator.vibrate) {
      navigator.vibrate([200, 100, 200]);
    }
    
    // Auto-eliminar después de 8 segundos
    setTimeout(() => {
      setPushNotificaciones(prev => prev.filter(p => p.id !== nuevaPush.id));
    }, 8000);
  };

  const reproducirSonido = (tipo) => {
    // Crear oscilador de audio para reproducir sonidos (simulado)
    try {
      if (tipo === 'sistema') {
        return;
      }

      const audioContext = new (window.AudioContext || window.webkitAudioContext)();
      const oscilador = audioContext.createOscillator();
      const ganancia = audioContext.createGain();
      
      oscilador.connect(ganancia);
      ganancia.connect(audioContext.destination);
      
      if (tipo === 'campana') {
        // Sonido de campana (frecuencia más alta)
        oscilador.frequency.value = 800;
        ganancia.gain.setValueAtTime(0.3, audioContext.currentTime);
        ganancia.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.5);
        oscilador.start(audioContext.currentTime);
        oscilador.stop(audioContext.currentTime + 0.5);
      } else if (tipo === 'tono') {
        // Sonido de tono (frecuencia media)
        oscilador.frequency.value = 500;
        ganancia.gain.setValueAtTime(0.2, audioContext.currentTime);
        ganancia.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.4);
        oscilador.start(audioContext.currentTime);
        oscilador.stop(audioContext.currentTime + 0.4);
      }
    } catch (e) {
      console.log('Audio no disponible');
    }
  };

  const solicitarPermisoNotificaciones = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      return false;
    }

    if (Notification.permission === 'granted') {
      return true;
    }

    if (Notification.permission === 'denied') {
      return false;
    }

    const permiso = await Notification.requestPermission();
    return permiso === 'granted';
  };

  const probarPushNotificacion = async () => {
    const autorizado = await solicitarPermisoNotificaciones();
    if (!autorizado) {
      showToast({ message: 'Activa las notificaciones del navegador para ver el push nativo.', type: 'warning' });
    }

    crearPushNotificacion('alerta', 'Notificación del sistema', 'Las notificaciones están activas y conectadas.', 'Baja');
  };

  // ========== FASE 9: INTEGRACIÓN WHATSAPP + WEBHOOKS BIDIRECCIONALES ==========

  // Antes esto SOLO llamaba a /api/whatsapp/enviar, que es un endpoint
  // simulado (guarda "enviado" en la base, no manda nada real) — el admin
  // creía que la familia recibía el aviso y nunca le llegaba nada. Mismo
  // patrón real que ya usa "¿Olvidaste tu contraseña?" en
  // PublicFacadePanel.jsx: un link wa.me abre WhatsApp con el mensaje ya
  // escrito, listo para que el admin toque enviar — no requiere cuenta de
  // Twilio/WhatsApp Business ni nada externo. El registro en historial se
  // mantiene como respaldo de auditoría, pero ya no es lo único que pasa.
  const enviarPorWhatsApp = async (numero, mensaje, tipo = 'general', comId = null) => {
    const numeroLimpio = String(numero || '').replace(/[^0-9]/g, '');
    if (!numeroLimpio) {
      showToast({ message: 'Número de WhatsApp inválido.', type: 'error' });
      return;
    }

    window.open(`https://wa.me/${numeroLimpio}?text=${encodeURIComponent(mensaje)}`, '_blank', 'noopener,noreferrer');

    try {
      const respuesta = await api.whatsappAPI.enviarMensaje(numero, mensaje, tipo);

      const nuevoMensaje = {
        id: respuesta.mensaje_id,
        contacto: contactosWhatsApp.find(c => c.numero === numero)?.nombre || 'Desconocido',
        numero,
        mensaje,
        timestamp: new Date(),
        tipo,
        estado: 'enviado',
        comId
      };

      setHistorialWhatsApp(prev => [...prev, nuevoMensaje]);
      crearPushNotificacion('whatsapp', 'WhatsApp abierto', `Mensaje listo para enviar a ${nuevoMensaje.contacto}`, 'Baja');
    } catch (error) {
      // WhatsApp ya se abrió con el mensaje real -- que es lo que importa --
      // así que un fallo al registrar el historial no debe verse como un
      // error del envío en sí.
      console.error('Error registrando WhatsApp en historial:', error);
    }
  };
  
  const obtenerTemplateWhatsApp = (tipo, variables = {}) => {
    const templates = {
      alerta: `🚨 ALERTA CCF\n\nTienes ${variables.alertas || 0} alertas críticas pendientes.\n\nAccede al dashboard: https://ccf.club/admin\n\n*Centro de Cultura Física*`,
      pago: `💳 CONFIRMACIÓN DE PAGO\n\nTu pago de *$${variables.monto || '0'}* ha sido confirmado.\n\nFecha: ${variables.fecha || 'Hoy'}\nTipo: ${variables.tipo || 'Cuota'}\n\n✅ Estás al día.\n\n*Centro de Cultura Física*`,
      confirmacion: `✅ CONFIRMACIÓN\n\nTu solicitud ha sido confirmada.\n\nDetalles:\n${variables.detalles || 'Pendiente'}\n\n*Centro de Cultura Física*`,
      general: mensajeCustomWA
    };
    return templates[tipo] || templates.general;
  };

  const agregarContactoWhatsApp = async () => {
    if (!nuevoContactoWA.nombre.trim() || !nuevoContactoWA.numero.trim()) {
      showToast({ message: 'Por favor completa nombre y número', type: 'error' });
      return;
    }

    try {
      const numero = nuevoContactoWA.numero.startsWith('+') ? nuevoContactoWA.numero : '+56' + nuevoContactoWA.numero;
      
      const contactoNuevo = await api.whatsappAPI.agregarContacto(nuevoContactoWA.nombre, numero);
      
      setContactosWhatsApp(prev => [...prev, contactoNuevo]);
      setNuevoContactoWA({ nombre: '', numero: '' });
      crearPushNotificacion('whatsapp', 'Contacto Agregado', `${contactoNuevo.nombre} añadido a WhatsApp`, 'Baja');
    } catch (error) {
      console.error('Error agregando contacto:', error);
      showToast({ message: 'Error al agregar el contacto: ' + error.message, type: 'error' });
    }
  };

  const eliminarContactoWhatsApp = async (id) => {
    try {
      await api.whatsappAPI.eliminarContacto(id);
      setContactosWhatsApp(prev => prev.filter(c => c.id !== id));
    } catch (error) {
      console.error('Error eliminando contacto:', error);
    }
  };

  const normalizarRutComparacion = (rut = '') => (
    String(rut || '').replace(/\./g, '').replace(/-/g, '').trim().toUpperCase()
  );

  // ==========================================
  // 5. MÓDULOS DE JUGADOR, ACADEMIA Y TESORERÍA
  // ==========================================

  // Extraída como función reusable (no solo inline en el .map de abajo) para
  // poder reconstruir un único "pupilo" transformado tras editar un jugador,
  // sin tener que esperar a un refetch completo de jugadoresAdmin — ver
  // actualizarJugadorEnMemoria más abajo.

  // Inactivos/baja no aparecen en listados operativos (ver utils/estadoActivo).
  const jugadoresActivos = soloActivos(jugadoresAdmin);
  // Tesorería publica el informe de pagos SIN montos para el staff (mismos
  // estados que Tesorería → Informes). Espera a que los datos se asienten.
  const publicaInformeStaff = puedeVerPantalla('validacion_pagos');
  useEffect(() => {
    if (!publicaInformeStaff || !jugadoresActivos.length || !Array.isArray(pagosMensualidadesAdmin) || !pagosMensualidadesAdmin.length) return undefined;
    const t = setTimeout(() => {
      const filas = construirInformeDeportistas({ jugadores: jugadoresActivos, morosos: morososAdmin, pagos: pagosMensualidadesAdmin })
        .map(({ montoDeuda: _sinMonto, id: _id, ...f }) => f);
      api.informePagosAPI.publicarEstados(ANIO_INFORME, filas).catch(() => {});
    }, 4000);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- jugadoresActivos se deriva de jugadoresAdmin
  }, [publicaInformeStaff, jugadoresAdmin, morososAdmin, pagosMensualidadesAdmin]);
  const pupilosDisponiblesBase = jugadoresActivos.map((j, idx) => mapearJugadorAPupilo(j, idx));

  // Tras un PUT exitoso a /api/jugadores/:rut (apoderado o admin editando un
  // pupilo, o cambiando el diseño de marco de su tarjeta), el backend
  // devuelve la fila completa (RETURNING *) pero nada volvía a poner ese dato
  // fresco en jugadoresAdmin/pupiloActivo — el guardado se sentía exitoso
  // (toast) pero la tarjeta seguía mostrando los valores viejos hasta cerrar
  // y volver a abrir la app (que forzaba un refetch completo). Esto corrige
  // ambos states en memoria al toque, sin depender de un refetch.
  const actualizarJugadorEnMemoria = (jugadorActualizado) => {
    const rut = jugadorActualizado?.rut_jugador;
    if (!rut) return;
    setJugadoresAdmin((prev) => (prev || []).map((j) => (
      String(j.rut_jugador) === String(rut) ? { ...j, ...jugadorActualizado } : j
    )));
    setPupiloActivo((prev) => (
      prev && normalizarRutComparacion(prev.rut) === normalizarRutComparacion(rut)
        ? mapearJugadorAPupilo({ ...prev, ...jugadorActualizado })
        : prev
    ));
  };

  const rolSesionNormalizado = normalizarRol(rolUsuario || usuarioAutenticado?.rol || '');
  const esJugadorAutenticado = rolSesionNormalizado === 'jugador';
  const esPerfilFamiliar = ['apoderado', 'socio', 'socio_apoderado', 'socio-apoderado', 'directiva'].includes(rolSesionNormalizado);
  const modoSimpleActivo = modoSimple && (esJugadorAutenticado || esPerfilFamiliar);
  const rutUsuarioAutenticado = normalizarRutComparacion(usuarioAutenticado?.rut || '');
  const correoUsuarioAutenticado = String(usuarioAutenticado?.correo || '').trim().toLowerCase();

  const puntajeCalidadPupilo = (jugador = {}) => {
    const anio = obtenerAnioNacimientoJugador(jugador);
    const numero = obtenerNumeroCamisetaJugador(jugador, 0);
    const rutRaw = String(jugador.rut || '').trim();
    const rutFmt = String(usuarioAutenticado?.rut || '').trim();

    let score = 0;
    if (rutRaw && rutFmt && rutRaw === rutFmt) score += 5;
    if (anio) score += 3;
    if (numero > 0) score += 3;
    if (String(jugador.fecha_nacimiento || '').trim()) score += 2;
    return score;
  };

  const esHijoDeLaSesion = (j) => {
    // Pupilos de la cuenta vinculada como familia (ej. el otro padre): el backend los marca.
    if (j.es_pupilo_propio && normalizarRutComparacion(j.rut) !== rutUsuarioAutenticado) return true;
    const rutApoderado = normalizarRutComparacion(j.rut_apoderado || '');
    if (rutApoderado && rutUsuarioAutenticado && rutApoderado === rutUsuarioAutenticado) return true;

    const correoApoderado = String(j.correo_apoderado || '').trim().toLowerCase();
    return Boolean(correoUsuarioAutenticado) && correoApoderado === correoUsuarioAutenticado;
  };

  const pupilosDisponibles = (() => {
    if (esJugadorAutenticado) {
      const propios = pupilosDisponiblesBase.filter((j) => normalizarRutComparacion(j.rut) === rutUsuarioAutenticado);
      if (propios.length <= 1) return propios;

      const mejor = [...propios].sort((a, b) => puntajeCalidadPupilo(b) - puntajeCalidadPupilo(a))[0];
      return mejor ? [mejor] : propios;
    }

    if (esPerfilFamiliar) return pupilosDisponiblesBase.filter(esHijoDeLaSesion);

    return pupilosDisponiblesBase;
  })();
  // Hijos a cargo para Mi Cuenta y el aviso de pago. Staff ve todo el plantel,
  // pero también puede ser apoderado: su cuenta solo muestra a sus propios hijos.
  const pupilosFamilia = rolSesionNormalizado === 'staff'
    ? pupilosDisponiblesBase.filter(esHijoDeLaSesion)
    : pupilosDisponibles;

  useEffect(() => {
    if (!esJugadorAutenticado && !esPerfilFamiliar) return;

    if (pupilosDisponibles.length === 0) {
      setPupiloActivo(null);
      return;
    }

    // Antes esto siempre comparaba contra pupilosDisponibles[0] — en una
    // familia con más de un pupilo, apenas el apoderado cambiaba manualmente
    // al segundo (onChangePupilo), este efecto lo hacía saltar de vuelta al
    // primero en el siguiente render (pupilosDisponibles es un array nuevo
    // cada vez). Ahora busca el MISMO rut que ya estaba activo dentro de la
    // lista fresca, y solo cae al primero si no hay ninguno activo todavía.
    const rutActivo = normalizarRutComparacion(pupiloActivo?.rut || '');
    const pupiloVigente = (rutActivo && pupilosDisponibles.find((p) => normalizarRutComparacion(p.rut) === rutActivo))
      || pupilosDisponibles[0];

    // Comparación completa (no solo rut/año/número) para que CUALQUIER
    // edición del pupilo — propia o de otra sesión vía recargarJugadoresLigero
    // — se refleje sin tener que cerrar y volver a abrir la app.
    if (JSON.stringify(pupiloVigente) !== JSON.stringify(pupiloActivo)) {
      setPupiloActivo(pupiloVigente);
    }
  }, [esJugadorAutenticado, esPerfilFamiliar, pupilosDisponibles, pupiloActivo]);

  // Noticias de la portada: solo los posts que un admin marcó como públicos.
  const comunicacionesPublicas = (comunicaciones || []).filter((c) => c.publica === true);

  const esPerfilFamiliarNav = ['apoderado', 'socio', 'socio_apoderado', 'socio-apoderado', 'directiva'].includes(rolUsuario);
  // admin/super_admin ya no tienen una entrada de nav separada para "Tesorería"
  // (pantalla 'perfil') — todo el dinero (recaudación, morosos, pago manual,
  // validación, y la búsqueda de una familia puntual) vive fusionado dentro
  // de Panel → Tesorería (SuperAdminPanel.jsx, vistaAdmin === 'pagos').
  // Cualquier otro rol conserva su "Mi Cuenta"/"Tesorería" tal cual.
  const esRolAdminUnificado = rolUsuario === 'admin' || rolUsuario === 'super_admin';
  // 'perfil' (Mi Cuenta) va segundo -- primero en la práctica para cualquier
  // rol no-admin, ya que 'admin_dashboard' nunca les aparece -- para que
  // quien paga la mensualidad (deportista o socio) la encuentre de
  // inmediato, sin tener que buscarla entre el resto de los botones.
  // Pasos obligatorios del primer ingreso (PrimerIngresoModal): aceptar el
  // aviso de datos vigente y, si la cuenta no tiene correo real, registrarlo.
  // Fuente: la cuenta propia (BD, se refresca cada 20 s) o, mientras carga,
  // lo que devolvió el login. Nunca para invitados ni durante el cambio de
  // clave obligatorio (onboarding).
  const pasoPrimerIngreso = (() => {
    if (!sesionToken || !usuarioAutenticado || isOnboarding || rolUsuario === 'visita') return null;
    if (!Number.isFinite(Number(usuarioAutenticado.id))) return null;
    const cuentaVigente = cuentaPropia && String(cuentaPropia.id) === String(usuarioAutenticado.id) ? cuentaPropia : null;
    const versionAceptada = cuentaVigente ? cuentaVigente.consentimiento_version : usuarioAutenticado.consentimiento_version;
    if (versionAceptada !== VERSION_AVISO) return 'consentimiento';
    const correo = String((cuentaVigente ? cuentaVigente.correo : usuarioAutenticado.correo) || '').trim().toLowerCase();
    const correoReal = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(correo) && !correo.endsWith('@actualizar.local');
    if (!correoReal && usuarioAutenticado.correo_disponible === true && !correoOmitidoSesion) return 'correo';
    return null;
  })();

  const modulosNavegacionOrden = ['admin_dashboard', 'perfil', 'comunicaciones', 'academia', 'jugador', 'asistencia_staff', 'scoreboard_live', 'kiosco'];
  // admin/super_admin ya no tienen entradas de nav separadas para Mi Cuenta,
  // Jugador (Pupilos), Lista ni Mesa -- todo eso vive ahora dentro de Panel →
  // Tesorería / Gestión Deportistas / Sistema (SuperAdminPanel.jsx). Mesa
  // (scoreboard_live) queda oculta para TODOS los roles admin, no solo por
  // duplicado -- se pidió sacarla del menú (el código sigue intacto, ver
  // pantallaActiva === 'scoreboard_live' más abajo, por si se reactiva).
  const modulosNavegacionVisibles = modulosNavegacionOrden
    .filter((modulo) => !(esRolAdminUnificado && ['perfil', 'jugador', 'asistencia_staff', 'scoreboard_live'].includes(modulo)))
    // "Pupilos" sin deportistas a cargo (ej. socio sin hijos) era una pestaña
    // vacía: se oculta hasta que la familia tenga al menos un pupilo.
    .filter((modulo) => !(modulo === 'jugador' && esPerfilFamiliarNav && pupilosDisponibles.length === 0))
    // Staff solo tiene "Mi Cuenta" si es apoderado de algún deportista.
    .filter((modulo) => !(modulo === 'perfil' && rolUsuario === 'staff' && pupilosFamilia.length === 0))
    .filter((modulo) => puedeVerPantalla(modulo));
  const gruposNavAdmin = esRolAdminUnificado ? seccionesVisibles({ esSuperAdmin: rolUsuario === 'super_admin', puedeVer: puedeVerPantalla }) : [];
  const irASeccionAdmin = (item) => {
    if (item.vista) {
      setVistaAdmin(item.vista);
      cambiarPantallaConLoader('admin_dashboard');
    } else {
      cambiarPantallaConLoader(item.pantalla);
    }
  };
  const LOCAL_PREVIEW_LABEL = 'MODO LOCAL · CAMBIOS INMEDIATOS';
  const mostrarApartadoLocal = (() => {
    if (typeof window === 'undefined') return false;
    const host = String(window.location.hostname || '').toLowerCase();
    const params = new URLSearchParams(window.location.search || '');
    return host === 'localhost'
      || host === '127.0.0.1'
      || params.get('preview') === 'local'
      || params.has('local');
  })();

  const obtenerMetaModuloNav = (modulo) => {
    switch (modulo) {
      case 'admin_dashboard':
        return { label: rolUsuario === 'super_admin' ? 'Panel' : 'Admin', Icon: rolUsuario === 'super_admin' ? ShieldAlert : Activity };
      case 'comunicaciones':
        return { label: 'Muro', Icon: Bell };
      case 'academia':
        return { label: 'Academia', Icon: BookOpen };
      case 'perfil':
        return { label: (rolUsuario === 'admin' || rolUsuario === 'super_admin') ? 'Tesorería' : 'Mi Cuenta', Icon: CreditCard };
      case 'jugador':
        // "Jugador" no decía qué había adentro: son las fichas deportivas.
        return { label: (esPerfilFamiliarNav || rolUsuario === 'staff') ? 'Deportistas' : (rolUsuario === 'jugador' ? 'Mi ficha' : 'Fichas'), Icon: User };
      case 'asistencia_staff':
        return { label: 'Asistencia', Icon: Users };
      case 'scoreboard_live':
        return { label: 'Mesa', Icon: Monitor };
      case 'kiosco':
        return { label: 'Kiosco', Icon: LayoutGrid };
      default:
        return null;
    }
  };

  // ==========================================
  // 10. ESTRUCTURA HTML FINAL (APP)
  // ==========================================
  // Deja marcados los meses adeudados del aviso: en Mi Cuenta solo falta adjuntar el comprobante.
  const prepararPagoDesdeAviso = (lineasDeuda) => {
    // Con deuda de un año anterior, Mi Cuenta muestra ese año: se marcan sus meses.
    const anio = anioMasAntiguo(lineasDeuda);
    setMesesSeleccionados(Object.fromEntries(
      lineasDeuda.filter((l) => l.tipo === 'pupilo').map((l) => [l.rut, mesesANumeros(l.meses, anio)])
    ));
    setMesesSocioIniciales(mesesANumeros(lineasDeuda.find((l) => l.tipo === 'socio')?.meses || [], anio));
    setMatriculasIniciales(anio === ANIO_COBRO ? matriculasDeLineas(lineasDeuda) : []);
    setTipoPago('completo');
    setComprobanteSubido(false);
  };
  const resumenDeudaFamilia = resumirDeudaFamilia({ pupilos: pupilosFamilia, morosos: morososAdmin, sociosMorosos, cuentaPropia });
  // Mi Cuenta se usa en la pantalla normal y dentro del Modo Fácil (mismo flujo de pago).
  const panelMiCuenta = (
    <PerfilTesoreriaPanel
      // Staff: el deportista abierto en el plantel puede no ser su hijo.
      pupiloActivo={rolUsuario === 'staff' && !pupilosFamilia.some((p) => p.rut === pupiloActivo?.rut) ? (pupilosFamilia[0] || null) : pupiloActivo}
      setPupiloActivo={setPupiloActivo}
      rolUsuario={rolUsuario}
      pupilosDisponibles={pupilosFamilia}
      cuentasAdmin={cuentasAdmin}
      cuentaPropia={cuentaPropia}
      pagosMensualidadesAdmin={pagosMensualidadesAdmin}
      morososAdmin={morososAdmin}
      sociosMorosos={sociosMorosos}
      mesesSeleccionados={mesesSeleccionados}
      setMesesSeleccionados={setMesesSeleccionados}
      tipoPago={tipoPago}
      setTipoPago={setTipoPago}
      montoAbono={montoAbono}
      setMontoAbono={setMontoAbono}
      comprobanteSubido={comprobanteSubido}
      setComprobanteSubido={setComprobanteSubido}
      setPagosPendientesAdmin={setPagosPendientesAdmin}
      pagoViewMode={pagoViewMode}
      setPageViewMode={setPageViewMode}
      onIrAPagoManual={irARegistrarPagoManual}
      utmVigente={utmVigente}
      utmHistorico={utmHistorico}
      mesesSocioIniciales={mesesSocioIniciales}
      matriculasIniciales={matriculasIniciales}
      utmAnterior={utmAnterior}
    />
  );

  return (
    <Suspense fallback={<SkeletonLoaderPanel />}>
    <div className={`ios-app-container ${!rolUsuario && vistaPublica === 'inicio' && !mostrarFormularioLogin ? 'modo-bienvenida' : ''} ${!rolUsuario && vistaPublica === 'conocenos' ? 'modo-conocenos' : ''} ${!rolUsuario && vistaPublica === 'inicio' && mostrarFormularioLogin ? 'modo-login' : ''}`} data-theme={temaOscuro ? 'dark' : 'light'}>
      {isOnboarding && (
        <OnboardingModal
          onboardingProgress={onboardingProgress}
          onboardingStep={onboardingStep}
          avanzarOnboarding={avanzarOnboarding}
          onboardingPassword={onboardingPassword}
          onboardingPasswordConfirm={onboardingPasswordConfirm}
          setOnboardingPassword={setOnboardingPassword}
          setOnboardingPasswordConfirm={setOnboardingPasswordConfirm}
          onboardingCamposPendientes={onboardingCamposPendientes}
          onboardingPerfilDraft={onboardingPerfilDraft}
          setOnboardingPerfilDraft={setOnboardingPerfilDraft}
          onboardingSubiendoFoto={onboardingSubiendoFoto}
          subirFotoOnboarding={subirFotoOnboarding}
        />
      )}
      
      {/* HEADER DINÁMICO E INTELIGENTE */}
      <header className={`ios-header ${temaHeader ? 'ios-header-equipo' : ''}`} style={estiloTema(temaHeader)}>
        <div className="header-btn-zone">
          {/* Solo aparece cuando hay versión nueva; "al día" y la revisión manual viven en Configuración. */}
          {appVersionState.hasUpdate && (
            <button
              className="btn-app-update pending"
              onClick={handleUpdateAppClick}
              title="Hay una nueva versión disponible. Pulsa para actualizar la app."
            >
              <span className="btn-app-update-icon" aria-hidden="true">
                <RefreshCw size={14} strokeWidth={2} />
              </span>
              <span className="btn-app-update-text">Nueva versión</span>
            </button>
          )}
        </div>
        <div className="logo-temporal" style={{ background: 'none', width: 'auto', flex: 1, minWidth: 0, padding: '0 10px' }}>
          {temaHeader ? (
              <div className="home-header-brand header-equipo">
                <LogoAvatar nombre={temaHeader.nombre} logoUrl={temaHeader.logo} tipo="club" size={34} borderRadius="10px" />
                <span className="header-equipo-textos">
                  <strong>{temaHeader.nombre}</strong>
                  <span>{temaHeader.torneo}</span>
                </span>
              </div>
            ) : !rolUsuario
            ? (
              <div className="home-header-brand">
                <img src="/logos/Club-frase.png" alt="Club Centro de Cultura Física" className="home-header-club-mark" />
              </div>
            )
            : (
              <div className="home-header-brand">
                <img src="/logos/Club-frase.png" alt="Club Centro de Cultura Física" className="home-header-club-mark" />
                <span className="home-header-subtitle">{getHeaderTitle()}</span>
              </div>
            )
          }
        </div>
        <div className="header-btn-zone right">
          {rolUsuario && (
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', justifyContent: 'flex-end', width: '100%', flexWrap: 'nowrap' }}>
              <button ref={settingsButtonRef} type="button" className="btn-icon-header" onClick={toggleSettingsPanel} title="Configuración y Perfil" aria-label="Configuración y perfil">
                <Settings size={24} color="var(--gris-secundario)" strokeWidth={1.5} />
              </button>
              <button
                type="button"
                className="btn-icon-header"
                ref={notificationsButtonRef}
                style={{position: 'relative'}}
                onClick={toggleNotificationsPanel}
                aria-label={`Notificaciones${notificaciones.filter((n) => !n.leida).length ? ` (${notificaciones.filter((n) => !n.leida).length} sin leer)` : ''}`}
              >
                <Bell size={24} color="var(--gris-secundario)" strokeWidth={1.5} />
                {notificaciones.filter(n=>!n.leida).length > 0 && (
                  <span style={{position: 'absolute', top: '-8px', right: '-12px', background: '#C62828', color: 'white', fontSize: '11px', fontWeight: '900', lineHeight: 1, padding: '2px 5px', borderRadius: 'var(--radius-pill)', border: '2px solid var(--azul-marino)'}}>
                    {Math.min(notificaciones.filter(n=>!n.leida).length, 99)}{notificaciones.filter(n=>!n.leida).length > 99 ? '+' : ''}
                  </span>
                )}
              </button>
              {/* Cerrar sesión se movió a Configuración (engranaje): era un ícono suelto junto a la campana, fácil de tocar por error. */}
            </div>
          )}
        </div>
      </header>

      {cuotaSocioHeader && (
        <div
          style={{
            background: 'rgba(0,122,255,0.08)',
            borderBottom: '1px solid rgba(0,122,255,0.15)',
            padding: '6px 16px',
            // Texto principal (no azul sobre fondo azul): contraste AA en claro y oscuro.
            fontSize: 'var(--texto-min)',
            fontWeight: '700',
            color: 'var(--texto-principal)',
            textAlign: 'center',
          }}
        >
          Cuota socio vigente: ${cuotaSocioHeader.monto.toLocaleString('es-CL')}/mes · UTM referencia: ${cuotaSocioHeader.utm.toLocaleString('es-CL')}
        </div>
      )}

      <ApiStatusBanner
        visible={apiOffline}
        message={apiStatusMessage}
        retrying={apiRetrying}
        onRetry={() => {
          void cargarDatos({ manual: true });
        }}
      />

      {mostrarApartadoLocal && (
        <section className="local-preview-banner" aria-label="apartado-local-cambios">
          <strong>{LOCAL_PREVIEW_LABEL}</strong>
          <span>Este entorno es para revisión inmediata de ajustes antes del deploy.</span>
        </section>
      )}

      {rolUsuario && showSettings && (
        <div ref={settingsPanelRef} className="floating-panel settings-panel" style={{position: 'absolute', top: '90px', right: '15px', width: '380px', maxHeight: '500px', background: 'var(--blanco-tarjeta)', borderRadius: 'var(--radius-md)', boxShadow: '0 15px 40px rgba(0,0,0,0.3)', zIndex: 999, padding: '20px', border: '1px solid rgba(0,0,0,0.05)', overflowY: 'auto'}}>
          <SettingsPanel
            rolUsuario={rolUsuario}
            rutUsuario={rolUsuario !== 'visita' && sesionToken ? usuarioAutenticado?.rut : ''}
            onAbrirPermisos={() => {
              setShowSettings(false);
              setPantallaActiva('admin_dashboard');
              setVistaAdmin('permisos');
            }}
            onCerrarSesion={() => {
              setShowSettings(false);
              setShowModalSalir(true);
            }}
            appVersionState={appVersionState}
            nombreUsuario={nombreUsuarioActivo}
            onRevisarVersion={handleUpdateAppClick}
            busquedaPermisos={busquedaPermisos}
            setBusquedaPermisos={setBusquedaPermisos}
            filtroRolPermisos={filtroRolPermisos}
            setFiltroRolPermisos={setFiltroRolPermisos}
            matrixPermisos={matrixPermisosBase}
            togglePermiso={togglePermiso}
            cuentasConCambiosPendientes={cuentasConCambiosPendientes}
            guardandoCuentaId={guardandoCuentaId}
            onGuardarCuenta={guardarPermisosDeCuenta}
            rolesBaseInfo={rolesBaseInfo}
            preferenciasSonido={preferenciasSonido}
            setPreferenciasSonido={setPreferenciasSonido}
            reproducirSonido={reproducirSonido}
            onProbarPush={probarPushNotificacion}
            onCerrarConfiguracion={() => setShowSettings(false)}
            modoSimple={modoSimple}
            setModoSimple={setModoSimple}
          />
        </div>
      )}

      {mostrarNotificaciones && (
        <div ref={notificationsPanelRef}>
          <NotificationsPanel
            notificaciones={notificaciones}
            onBorrar={borrarNotificacion}
            onMarcarTodasLeidas={marcarTodasLeidas}
            onIrA={irANotificacion}
            resolverDestino={resolverDestinoNotificacion}
          />
        </div>
      )}

      {/* Panel antiguo de notificaciones - REMOVIDO EN FAVOR DE RENDERNOTIFICACIONES */}
      {mostrarBusqueda && (
        <div className="floating-panel search-panel" style={{position: 'fixed', top: '90px', left: '50%', transform: 'translateX(-50%)', width: '90%', maxWidth: '500px', maxHeight: '600px', background: 'var(--blanco-tarjeta)', borderRadius: 'var(--radius-md)', boxShadow: '0 15px 40px rgba(0,0,0,0.3)', zIndex: 999, padding: '20px', border: '1px solid rgba(0,0,0,0.05)', overflowY: 'auto'}}>
          <SearchPanel
            busquedaGlobal={busquedaGlobal}
            setBusquedaGlobal={setBusquedaGlobal}
            buscarGlobal={buscarGlobal}
            resultadosBusqueda={resultadosBusqueda}
            setMostrarBusqueda={setMostrarBusqueda}
          />
        </div>
      )}

      {mostrarHistorialNotif && (
        <NotificationHistoryPanel
          historialNotificaciones={historialNotificaciones}
          filtroReporteFecha={filtroReporteFecha}
          setFiltroReporteFecha={setFiltroReporteFecha}
          setMostrarHistorialNotif={setMostrarHistorialNotif}
        />
      )}

      {/* PUSH NOTIFICATIONS FLOTANTES */}
      <PushToast
        pushNotificaciones={pushNotificaciones}
        setPushNotificaciones={setPushNotificaciones}
      />

      {/* TOASTS Y CONFIRMACIONES (reemplazo de alert()/confirm() nativos) */}
      <ToastContainer />
      <ConfirmDialog />
      {usuarioAutenticado && (esPerfilFamiliar || esJugadorAutenticado) && (
        <CitacionesPendientesModal
          citaciones={nominaCita}
          rutsPupilos={esPerfilFamiliar ? pupilosDisponibles.map((p) => p.rut) : []}
          rutPropio={usuarioAutenticado?.rut}
          forzarApertura={abrirCitaciones}
          citacionEnfocadaId={citacionEnfocadaId}
          onCerrar={() => setCitacionEnfocadaId(null)}
          onActualizar={setNominaCita}
        />
      )}
      <PrimerIngresoModal
        paso={pasoPrimerIngreso}
        onConsentimientoAceptado={({ version, autoriza_imagen }) => {
          setUsuarioAutenticado((prev) => (prev ? { ...prev, consentimiento_version: version } : prev));
          setCuentaPropia((prev) => (prev ? { ...prev, consentimiento_version: version, autorizacion_imagen: autoriza_imagen } : prev));
        }}
        onCorreoConfirmado={(correo) => {
          setUsuarioAutenticado((prev) => (prev ? { ...prev, correo, correo_registrado: true } : prev));
          setCuentaPropia((prev) => (prev ? { ...prev, correo } : prev));
        }}
        onOmitirCorreo={() => setCorreoOmitidoSesion(true)}
        onRechazar={() => {
          cerrarSesion();
          showToast({ message: 'Sin aceptar el aviso de datos no es posible usar la aplicación. Puedes revisarlo cuando quieras al ingresar.', type: 'info' });
        }}
      />
      
      {/* HISTORIAL DE PUSH MODAL */}
      {mostrarHistorialPush && (
        <PushHistorialModal
          historialPushTotal={historialPushTotal}
          setMostrarHistorialPush={setMostrarHistorialPush}
        />
      )}

      {/* WHATSAPP PANEL */}
      {mostrarWhatsAppPanel && (
        <WhatsAppPanel
          mostrarWhatsAppPanel={mostrarWhatsAppPanel}
          setMostrarWhatsAppPanel={setMostrarWhatsAppPanel}
          setMostrarHistorialWA={setMostrarHistorialWA}
          contactosWhatsApp={contactosWhatsApp}
          setPhoneNumberToValidate={setPhoneNumberToValidate}
          templateMensaje={templateMensaje}
          setTemplateMensaje={setTemplateMensaje}
          mensajeCustomWA={mensajeCustomWA}
          setMensajeCustomWA={setMensajeCustomWA}
          obtenerTemplateWhatsApp={obtenerTemplateWhatsApp}
          phoneNumberToValidate={phoneNumberToValidate}
          enviarPorWhatsApp={enviarPorWhatsApp}
          nuevoContactoWA={nuevoContactoWA}
          setNuevoContactoWA={setNuevoContactoWA}
          agregarContactoWhatsApp={agregarContactoWhatsApp}
          eliminarContactoWhatsApp={eliminarContactoWhatsApp}
        />
      )}
      
      {/* HISTORIAL WHATSAPP MODAL */}
      {mostrarHistorialWA && (
        <WhatsAppHistorialModal
          historialWhatsApp={historialWhatsApp}
          setMostrarHistorialWA={setMostrarHistorialWA}
        />
      )}

      {/* BADGE COUNTER EN HEADER */}
      {badgeCount > 0 && (
        <div style={{
          position: 'fixed',
          top: '16px',
          right: '60px',
          background: 'var(--rojo-alerta)',
          color: 'white',
          width: '24px',
          height: '24px',
          borderRadius: '50%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: '12px',
          fontWeight: '800',
          zIndex: 999,
          boxShadow: '0 2px 8px rgba(255,59,48,0.3)'
        }}>{badgeCount}</div>
      )}

      {/* RUTEADOR CENTRAL CON SKELETON LOADERS */}
      {/* main es la zona con scroll: tabIndex permite desplazarla con teclado aunque la pantalla no tenga botones. */}
      <main tabIndex={0} className={`ios-main ${isAppLoading ? 'screen-loading' : 'screen-ready'}`}>
        {isAppLoading ? <SkeletonLoaderPanel /> : modoSimpleActivo ? (
          <ModoSimplePanel
            pupiloActivo={pupiloActivo}
            setPupiloActivo={setPupiloActivo}
            pupilosDisponibles={pupilosDisponibles}
            comunicaciones={comunicaciones}
            resumenDeuda={resumenDeudaFamilia}
            onPrepararPago={prepararPagoDesdeAviso}
            panelPago={puedeVerPantalla('perfil') ? panelMiCuenta : null}
            onSalir={() => setModoSimple(false)}
          />
        ) : (
          <>
            {!rolUsuario && (
              <PublicFacadePanel
                codigoCorreoPendiente={codigoCorreoPendiente}
                limpiarCodigoCorreoPendiente={() => setCodigoCorreoPendiente(null)}
                vistaPublica={vistaPublica}
                mostrarFormularioLogin={mostrarFormularioLogin}
                abrirFormularioLogin={abrirFormularioLogin}
                tipoLoginSeleccionado={tipoLoginSeleccionado}
                handleLoginSubmit={handleLoginSubmit}
                rutInput={rutInput}
                setRutInput={setRutInput}
                passInput={passInput}
                setPassInput={setPassInput}
                volverInicioLogin={volverInicioLogin}
                comunicacionesPublicas={comunicacionesPublicas}
                ingresarATorneo={ingresarATorneo}
                onTemaTorneo={setTemaPortada}
                onIrVistaPublica={setVistaPublica}
              />
            )}
            {/* Los accesos rápidos (Mi Cuenta, Pupilos, Academia) se quitaron: repetían
                el menú inferior y empujaban el Muro hacia abajo. */}
            {rolUsuario === 'visita' && usuarioAutenticado?.id_torneo && pantallaActiva === 'comunicaciones' && (
              <TorneoMuro idTorneo={usuarioAutenticado.id_torneo} sesion={usuarioAutenticado.torneo_token ? { token: usuarioAutenticado.torneo_token, participaciones: usuarioAutenticado.participaciones || [] } : null} />
            )}
            {puedeVerPantalla('comunicaciones') && pantallaActiva === 'comunicaciones' && !(rolUsuario === 'visita' && usuarioAutenticado?.id_torneo) && (
              <ComunicacionesPanel
                rolUsuario={rolUsuario}
                usuarioAutenticado={usuarioAutenticado}
                pupiloActivo={pupiloActivo}
                mostrarFormComunicaciones={mostrarFormComunicaciones}
                setMostrarFormComunicaciones={setMostrarFormComunicaciones}
                formularioComunicaciones={(
                  <ComunicacionFormPanel
                    formCom={formCom}
                    setFormCom={setFormCom}
                    comunicaciones={comunicaciones}
                    setComunicaciones={setComunicaciones}
                    setMostrarFormComunicaciones={setMostrarFormComunicaciones}
                    addNotificacionHistorial={addNotificacionHistorial}
                    onIrACitaciones={() => {
                      setMostrarFormComunicaciones(false);
                      setVistaAdmin('citaciones');
                      cambiarPantallaConLoader('admin_dashboard');
                    }}
                  />
                )}
                vistaMuro={vistaMuro}
                setVistaMuro={setVistaMuro}
                alertasPublicadas={alertasPublicadas}
                respuestaCitacion={respuestaCitacion}
                setRespuestaCitacion={setRespuestaCitacion}
                comunicaciones={comunicaciones}
                setComunicaciones={setComunicaciones}
                comentariosUI={comentariosUI}
                setComentariosUI={setComentariosUI}
                formComentario={formComentario}
                setFormComentario={setFormComentario}
                mostrarFormComentario={mostrarFormComentario}
                setMostrarFormComentario={setMostrarFormComentario}
                encuestas={encuestas}
                setEncuestas={setEncuestas}
                partidos={partidosResumen}
                nominaCita={nominaCita}
                setNominaCita={setNominaCita}
                // Aviso pequeño de meses pendientes: va justo debajo de los cumpleaños.
                avisoPago={(esPerfilFamiliarNav || rolUsuario === 'jugador' || (rolUsuario === 'staff' && pupilosFamilia.length > 0)) && puedeVerPantalla('perfil') ? (
                  <PagoRapidoMuro
                    resumen={resumenDeudaFamilia}
                    onPagar={(lineas) => { prepararPagoDesdeAviso(lineas); cambiarPantallaConLoader('perfil'); }}
                  />
                ) : null}
              />
            )}
            {puedeVerPantalla('academia') && pantallaActiva === 'academia' && (
              <AcademiaPanel
                pupiloActivo={pupiloActivo}
                setPupiloActivo={setPupiloActivo}
                pupilosDisponibles={pupilosDisponibles}
                jugadoresAdmin={jugadoresActivos}
                rolUsuario={rolUsuario}
                rutUsuarioAutenticado={rutUsuarioAutenticado}
                usuarioAutenticado={usuarioAutenticado}
                animacionXP={animacionXP}
                setAnimacionXP={setAnimacionXP}
                respuestasQuiz={respuestasQuiz}
                setRespuestasQuiz={setRespuestasQuiz}
                quizList={quizList}
                materialesAcademia={materialesAcademia}
                pizarrasAcademia={pizarrasAcademia}
                publicarMaterialAcademia={publicarMaterialAcademia}
                subirVideoAcademia={subirVideoAcademia}
                crearQuizAcademia={crearQuizAcademia}
                guardarPizarraAcademia={guardarPizarraAcademia}
                actualizarMaterialAcademia={actualizarMaterialAcademia}
                eliminarMaterialAcademia={eliminarMaterialAcademia}
                actualizarVideoAcademia={actualizarVideoAcademia}
                eliminarVideoAcademia={eliminarVideoAcademia}
                actualizarPizarraAcademia={actualizarPizarraAcademia}
                eliminarPizarraAcademia={eliminarPizarraAcademia}
                actualizarQuizAcademia={actualizarQuizAcademia}
                eliminarQuizAcademia={eliminarQuizAcademia}
                evalTiro={evalTiro}
                setEvalTiro={setEvalTiro}
                evalDefensa={evalDefensa}
                setEvalDefensa={setEvalDefensa}
                evalFisico={evalFisico}
                setEvalFisico={setEvalFisico}
                evalTactico={evalTactico}
                setEvalTactico={setEvalTactico}
                notasEvaluacion={notasEvaluacion}
                setNotasEvaluacion={setNotasEvaluacion}
                rutParaEvaluar={rutParaEvaluar}
                limpiarRutParaEvaluar={() => setRutParaEvaluar(null)}
              />
            )}
            {puedeVerPantalla('perfil') && pantallaActiva === 'perfil' && panelMiCuenta}
            {puedeVerPantalla('jugador') && pantallaActiva === 'jugador' && usuarioAutenticado?.id_torneo && (
              <PaseTorneoPanel usuarioAutenticado={usuarioAutenticado} />
            )}
            {puedeVerPantalla('jugador') && pantallaActiva === 'jugador' && !usuarioAutenticado?.id_torneo && (
              rolUsuario === 'staff' ? (
              <GestionDeportistasStaff
                usuarioAutenticado={usuarioAutenticado}
                pupilos={pupilosDisponibles}
                jugadoresActivos={jugadoresActivos}
                pupiloActivo={pupiloActivo}
                onSeleccionarPupilo={setPupiloActivo}
                fichas={(
                  <TarjetaJugadorPanel
                    usuarioAutenticado={usuarioAutenticado}
                    pupiloActivo={pupiloActivo}
                    setPupiloActivo={setPupiloActivo}
                    pupilosDisponibles={pupilosDisponibles}
                    rolUsuario={rolUsuario}
                    onEvaluarJugador={irAEvaluarJugador}
                    onJugadorActualizado={actualizarJugadorEnMemoria}
                  />
                )}
              />
            ) : (
              <TarjetaJugadorPanel
                usuarioAutenticado={usuarioAutenticado}
                pupiloActivo={pupiloActivo}
                setPupiloActivo={setPupiloActivo}
                pupilosDisponibles={pupilosDisponibles}
                rolUsuario={rolUsuario}
                onEvaluarJugador={irAEvaluarJugador}
                onJugadorActualizado={actualizarJugadorEnMemoria}
              />
            )
            )}
            {puedeVerPantalla('asistencia_staff') && pantallaActiva === 'asistencia_staff' && (
              <StaffAsistenciaPanel
                usuarioAutenticado={usuarioAutenticado}
                vistaStaff={vistaStaff}
                setVistaStaff={setVistaStaff}
                filtroRamaStaff={filtroRamaStaff}
                setFiltroRamaStaff={setFiltroRamaStaff}
                todosJugadores={jugadoresActivos}
              />
            )}
            {puedeVerPantalla('scoreboard_live') && pantallaActiva === 'scoreboard_live' && (
              <MesaControlPanel
                jugadorSeleccionadoLive={jugadorSeleccionadoLive}
                setJugadorSeleccionadoLive={setJugadorSeleccionadoLive}
                rosterEquipo={rosterEquipo}
                setRosterEquipo={setRosterEquipo}
                liveScore={liveScore}
                setLiveScore={setLiveScore}
                playByPlay={playByPlay}
                setPlayByPlay={setPlayByPlay}
                notaScouting={notaScouting}
                setNotaScouting={setNotaScouting}
                modoChromaKey={modoChromaKey}
                setModoChromaKey={setModoChromaKey}
                partidos={partidosResumen}
                onPartidoFinalizado={recargarPartidosResumen}
              />
            )}
            {(puedeVerPantalla('torneos') || puedeVerPantalla('scoreboard_live') || puedeVerPantalla('admin_dashboard')) && pantallaActiva === 'torneos' && (
              <TorneosPanel puedeGestionar={puedeVerPantalla('torneos') || puedeVerPantalla('scoreboard_live') || puedeVerPantalla('admin_dashboard')} />
            )}
            {puedeVerPantalla('kiosco') && pantallaActiva === 'kiosco' && (
              <KioscoPanel
                nombreResponsable={usuarioAutenticado?.nombres || usuarioAutenticado?.nombre || ''}
              />
            )}
            {(puedeVerPantalla('cancha_arriendo') || puedeVerPantalla('horarios_entrenamiento')) && pantallaActiva === 'cancha_entrenamientos' && (
              <CanchaEntrenamientosPanel
                puedeCancha={puedeVerPantalla('cancha_arriendo')}
                puedeHorarios={puedeVerPantalla('horarios_entrenamiento')}
              />
            )}
            {(puedeVerPantalla('admin_dashboard') || puedeVerPantalla('citaciones') || puedeVerPantalla('resultados')) && pantallaActiva === 'admin_dashboard' && (
              <SuperAdminPanel
                rolUsuario={rolUsuario}
                puedeAdminCompleto={puedeVerPantalla('admin_dashboard')}
                puedeValidarPagos={puedeVerPantalla('validacion_pagos')}
                puedeVerCitaciones={puedeVerPantalla('citaciones')}
                puedeVerResultados={puedeVerPantalla('resultados')}
                usuarioAutenticado={usuarioAutenticado}
                vistaAdmin={vistaAdmin}
                setVistaAdmin={setVistaAdmin}
                seccionesAdmin={seccionesVisibles({ esSuperAdmin: rolUsuario === 'super_admin', puedeVer: puedeVerPantalla })}
                generarAlertas={generarAlertas}
                pagosPendientesAdmin={pagosPendientesAdmin}
                setPagosPendientesAdmin={setPagosPendientesAdmin}
                logAuditoria={logAuditoria}
                nominaCita={nominaCita}
                setNominaCita={setNominaCita}
                calcularReportes={calcularReportes}
                vistaReportes={vistaReportes}
                setVistaReportes={setVistaReportes}
                filtroReporteFecha={filtroReporteFecha}
                setFiltroReporteFecha={setFiltroReporteFecha}
                filtroReporteRama={filtroReporteRama}
                setFiltroReporteRama={setFiltroReporteRama}
                setMostrarHistorialNotif={setMostrarHistorialNotif}
                exportarReportePDF={exportarReportePDF}
                renderGraficoSVG={renderGraficoSVG}
                cuentasIncompletas={cuentasIncompletas}
                vistaSaludTab={vistaSaludTab}
                setVistaSaludTab={setVistaSaludTab}
                alertas={alertas}
                saludDelSistema={saludDelSistema}
                comunicacionesCount={comunicaciones.length}
                calcularScoreDeCliente={calcularScoreDeCliente}
                comunicaciones={comunicaciones}
                setComunicaciones={setComunicaciones}
                cuentasAdmin={cuentasAdmin}
                matrixPermisos={matrixPermisosBase}
                togglePermiso={togglePermiso}
                cuentasConCambiosPendientes={cuentasConCambiosPendientes}
                guardandoCuentaId={guardandoCuentaId}
                onGuardarCuenta={guardarPermisosDeCuenta}
                rolesBaseInfo={rolesBaseInfo}
                jugadoresAdmin={jugadoresAdmin}
                guardarCuentaAdmin={guardarCuentaAdmin}
                guardarJugadorAdmin={guardarJugadorAdmin}
                recargarUsuariosAdmin={recargarUsuariosAdmin}
                eliminarCuentaAdmin={eliminarCuentaAdmin}
                eliminarJugadorAdmin={eliminarJugadorAdmin}
                jugadoresVisitaAdmin={jugadoresVisitaAdmin}
                guardarJugadorVisitaAdmin={guardarJugadorVisitaAdmin}
                validarPagoMensualidad={validarPagoMensualidad}
                morososAdmin={morososAdmin}
                sociosMorosos={sociosMorosos}
                pagosMensualidadesAdmin={pagosMensualidadesAdmin}
                recargarPagosMensualidades={recargarPagosMensualidades}
                onSheetsSyncComplete={sincronizarDatosDesdeSheets}
                onCancelEdit={restaurarPermisosAntesCancelacion}
                onPartidosChanged={recargarPartidosResumen}
                onComunicacionesChanged={recargarComunicacionesResumen}
                enviarPorWhatsApp={enviarPorWhatsApp}
                utmVigente={utmVigente}
                utmHistorico={utmHistorico}
                utmAnterior={utmAnterior}
                onNavegarPantalla={cambiarPantallaConLoader}
              />
            )}
          </>
        )}
      </main>

      {/* NAVEGACIÓN GLASSMORPHISM */}
      {!modoSimpleActivo && (
      <nav className={`ios-bottom-nav ${esRolAdminUnificado ? 'nav-admin' : ''}`} aria-label="Navegación principal">
        {!rolUsuario ? (
          <>
            <button type="button" className={`nav-item ${vistaPublica === 'inicio' ? 'active' : ''}`} onClick={() => setVistaPublica('inicio')}><Home size={26} color="var(--gris-secundario)" strokeWidth={1.5} /><span className="mt-5">Inicio</span></button>
            <button type="button" className={`nav-item ${vistaPublica === 'noticias' ? 'active' : ''}`} onClick={() => setVistaPublica('noticias')}><Bell size={26} color="var(--gris-secundario)" strokeWidth={1.5} /><span className="mt-5">Noticias</span></button>
            <button type="button" className={`nav-item ${vistaPublica === 'conocenos' ? 'active' : ''}`} onClick={() => setVistaPublica('conocenos')}><Info size={26} color="var(--gris-secundario)" strokeWidth={1.5} /><span className="mt-5">Conócenos</span></button>
          </>
        ) : rolUsuario === 'visita' ? (
          <>
            {puedeVerPantalla('comunicaciones') && <button type="button" className={`nav-item ${pantallaActiva === 'comunicaciones' ? 'active' : ''}`} onClick={() => cambiarPantallaConLoader('comunicaciones')}><Trophy size={26} color="var(--gris-secundario)" strokeWidth={1.5} /><span className="mt-5">Torneo</span></button>}
            {puedeVerPantalla('jugador') && <button type="button" className={`nav-item ${pantallaActiva === 'jugador' ? 'active' : ''}`} onClick={() => cambiarPantallaConLoader('jugador')}><QrCode size={26} color="var(--gris-secundario)" strokeWidth={1.5} /><span className="mt-5">Pase/Fixture</span></button>}
          </>
        ) : rolUsuario === 'mesa' ? (
          <div className="nav-item active" style={{width: '100%'}}><Monitor size={26} color="var(--gris-secundario)" strokeWidth={1.5} /><span className="mt-5">Consola Transmisión</span></div>
        ) : esRolAdminUnificado ? (
          <NavegacionAdmin grupos={gruposNavAdmin} activa={seccionActiva(pantallaActiva, vistaAdmin)} onIr={irASeccionAdmin} />
        ) : modulosNavegacionVisibles.length > 0 || ((puedeVerPantalla('citaciones') || puedeVerPantalla('resultados')) && !puedeVerPantalla('admin_dashboard')) ? (
          <>
            {modulosNavegacionVisibles.map((modulo) => {
              const meta = obtenerMetaModuloNav(modulo);
              if (!meta) return null;
              const Icon = meta.Icon;
              // "Mi Cuenta" (perfil) va destacado en color de acento -- es el
              // botón principal para quien paga la mensualidad (deportista o
              // socio), no debe perderse entre el resto en gris.
              const esBotonCuenta = modulo === 'perfil';
              return (
                <button
                  type="button"
                  key={`nav-${modulo}`}
                  className={`nav-item ${pantallaActiva === modulo ? 'active' : ''}`}
                  onClick={() => {
                    // Tocar "Panel" estando dentro de una sección vuelve a su inicio
                    // (antes se quedaba en la sección y no había forma de volver desde el menú).
                    if (modulo === 'admin_dashboard' && pantallaActiva === 'admin_dashboard') setVistaAdmin('inicio');
                    cambiarPantallaConLoader(modulo);
                  }}
                >
                  <Icon size={26} color={esBotonCuenta ? 'var(--azul-electrico)' : 'var(--gris-secundario)'} strokeWidth={esBotonCuenta ? 2 : 1.5} />
                  <span className="mt-5" style={esBotonCuenta ? { color: 'var(--azul-electrico)', fontWeight: '800' } : undefined}>{meta.label}</span>
                </button>
              );
            })}
            {/* 'citaciones' y 'resultados' no son pantallas propias (viven dentro de
                admin_dashboard como sub-vistas de SuperAdminPanel), así que no pueden
                pasar por el loop genérico de arriba — se agregan a mano solo para
                quien tiene alguno de esos permisos sin admin_dashboard completo (ej.
                un profesor con módulos individuales activados). Un solo botón de
                entrada: una vez adentro, SuperAdminPanel ya restringe qué pestañas
                puede ver (ver el efecto de vistaAdmin en ese componente). */}
            {(puedeVerPantalla('citaciones') || puedeVerPantalla('resultados')) && !puedeVerPantalla('admin_dashboard') && (
              <button
                type="button"
                className={`nav-item ${pantallaActiva === 'admin_dashboard' ? 'active' : ''}`}
                onClick={() => cambiarPantallaConLoader('admin_dashboard')}
              >
                <UserPlus size={26} color="var(--gris-secundario)" strokeWidth={1.5} />
                <span className="mt-5">
                  {puedeVerPantalla('citaciones') ? 'Citaciones' : 'Resultados'}
                </span>
              </button>
            )}
            {/* 'torneos' ya es su propio módulo de MODULOS_ACCESO, pero se
                mantiene el OR con scoreboard_live/admin_dashboard para no
                quitarle acceso a Mesa/Admin que ya lo veían antes de que
                existiera el permiso dedicado. Se excluye admin/super_admin
                acá porque ahora llegan a Torneos desde Panel → Publicaciones
                y Equipos, no hace falta el atajo duplicado. */}
            {(puedeVerPantalla('torneos') || puedeVerPantalla('scoreboard_live') || puedeVerPantalla('admin_dashboard')) && !esRolAdminUnificado && (
              <button
                type="button"
                className={`nav-item ${pantallaActiva === 'torneos' ? 'active' : ''}`}
                onClick={() => cambiarPantallaConLoader('torneos')}
              >
                <Trophy size={26} color="var(--gris-secundario)" strokeWidth={1.5} />
                <span className="mt-5">Torneos</span>
              </button>
            )}
            {/* Un solo botón agrupa Arriendo de Cancha y Horarios de
                Entrenamiento — cada uno sigue siendo su propio permiso, el
                botón se muestra si el usuario tiene cualquiera de los dos.
                Se excluye admin/super_admin, que ahora llega acá desde
                Panel → Publicaciones y Equipos. */}
            {(puedeVerPantalla('cancha_arriendo') || puedeVerPantalla('horarios_entrenamiento')) && !esRolAdminUnificado && (
              <button
                type="button"
                className={`nav-item ${pantallaActiva === 'cancha_entrenamientos' ? 'active' : ''}`}
                onClick={() => cambiarPantallaConLoader('cancha_entrenamientos')}
              >
                <CalendarClock size={26} color="var(--gris-secundario)" strokeWidth={1.5} />
                <span className="mt-5">Cancha</span>
              </button>
            )}
          </>
        ) : null}
      </nav>
      )}

      {/* MODAL DE CIERRE DE SESIÓN */}
      {showModalSalir && (
        <div className="modal-overlay-alert" role="dialog" aria-modal="true" aria-label="Cerrar sesión" onClick={() => setShowModalSalir(false)}>
          <div className="modal-alert-card text-center" onClick={(e) => e.stopPropagation()}>
            <AlertTriangle size={48} color="var(--rojo-alerta)" className="icon-bounce mb-15" />
            <h3 style={{margin: '0 0 10px 0', fontSize: '22px', color: 'var(--texto-principal)'}}>¿Cerrar Sesión?</h3>
            <p style={{color: 'var(--texto-secundario)', marginBottom: '20px'}}>Se cerrará el módulo actual de trabajo.</p>
            <div className="modal-alert-buttons">
              <button className="btn-modal-cancelar" onClick={() => setShowModalSalir(false)}>Cancelar</button>
              <button className="btn-modal-confirmar" onClick={cerrarSesion}>SALIR</button>
            </div>
          </div>
        </div>
      )}
    </div>
    </Suspense>
  )
}

export default App;








