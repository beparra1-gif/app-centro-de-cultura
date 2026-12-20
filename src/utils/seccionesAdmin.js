import {
  Activity, AlertTriangle, Bell, BookOpen, CalendarClock, CreditCard, FileText, History, IdCard,
  Image, LayoutDashboard, LayoutGrid, ListChecks, Megaphone, ShieldCheck, Stethoscope,
  Trophy, UserPlus, Users, Info, DatabaseBackup, Download, HandHeart,
} from 'lucide-react';

// Menú único de admin/super admin: lo usan la barra (sidebar en computador,
// 5 botones + "Más" en celular) y el Inicio del Panel. Cada destino es una
// pestaña del Panel (vista) o una pantalla hermana (pantalla).
// color: el del ícono (estilo iOS) en Inicio y en "Más". corto: etiqueta en la barra. movil: aparece fijo en la barra inferior del celular; el resto va en "Más".
export const SECCIONES_ADMIN = [
  {
    titulo: '',
    color: '#0A84FF',
    items: [
      { vista: 'inicio', titulo: 'Inicio', Icon: LayoutDashboard, movil: true, desc: 'Pendientes del club' },
      { pantalla: 'comunicaciones', titulo: 'Muro', Icon: Bell, movil: true, permiso: 'comunicaciones', desc: 'Noticias y avisos del club' },
    ],
  },
  {
    titulo: 'Finanzas',
    color: '#34C759',
    items: [
      { vista: 'pagos', titulo: 'Tesorería', Icon: CreditCard, movil: true, desc: 'Por cobrar, validar pagos, informes y becas' },
      { pantalla: 'kiosco', titulo: 'Kiosco', Icon: LayoutGrid, permiso: 'kiosco', desc: 'Ventas, fiado y egresos' },
    ],
  },
  {
    titulo: 'Deportistas',
    color: '#FF9500',
    items: [
      { pantalla: 'jugador', titulo: 'Fichas deportivas', Icon: IdCard, desc: 'Perfil, tarjeta y evaluaciones' },
      { pantalla: 'asistencia_staff', titulo: 'Pasar lista', Icon: ListChecks, desc: 'Asistencia a entrenamientos' },
      { vista: 'citaciones', titulo: 'Citaciones', Icon: UserPlus, permiso: 'citaciones', desc: 'Convocatorias a partidos y torneos' },
      { vista: 'salud', titulo: 'Salud', Icon: Stethoscope, desc: 'Alertas médicas y fichas de salud' },
      { vista: 'invitados', titulo: 'Invitados', Icon: Users, desc: 'Visitas y deportistas de prueba' },
    ],
  },
  {
    titulo: 'Personas',
    color: '#007AFF',
    items: [
      { vista: 'usuarios', titulo: 'Usuarios y cuentas', corto: 'Usuarios', Icon: Users, movil: true, desc: 'Fichas, cuentas, perfiles y apoderados' },
      { vista: 'certificados', titulo: 'Certificados', Icon: FileText, desc: 'Solicitudes, emisión con QR y firmas' },
    ],
  },
  {
    titulo: 'Competencia',
    color: '#5856D6',
    items: [
      { pantalla: 'torneos', titulo: 'Torneos', Icon: Trophy, desc: 'Fixture, llaves y equipos' },
      { vista: 'resultados', titulo: 'Resultados', Icon: Trophy, permiso: 'resultados', desc: 'Marcadores de partidos' },
      { pantalla: 'cancha_entrenamientos', titulo: 'Cancha y horarios', Icon: CalendarClock, desc: 'Arriendos y horarios de entrenamiento' },
    ],
  },
  {
    titulo: 'Comunicación',
    color: '#FF2D55',
    items: [
      { vista: 'publicar', titulo: 'Publicar en el Muro', Icon: Megaphone, desc: 'Avisos, noticias y encuestas' },
      { pantalla: 'academia', titulo: 'Academia', Icon: BookOpen, permiso: 'academia', desc: 'Contenidos y evaluaciones' },
      { vista: 'conocenos', titulo: 'Página Conócenos', Icon: Info, desc: 'Historia, campeonatos, profesores y donaciones' },
      { vista: 'aportes', titulo: 'Donaciones y auspicios', Icon: HandHeart, desc: 'Lo que llega del formulario y lo acumulado' },
      { vista: 'activos', titulo: 'Logos e imágenes', Icon: Image, desc: 'Activos visuales del club' },
    ],
  },
  {
    titulo: 'Sistema',
    color: '#8E8E93',
    items: [
      { vista: 'exportar', titulo: 'Exportar datos', Icon: Download, desc: 'Deportistas o cuentas en Excel o PDF' },
      { vista: 'dashboard', titulo: 'Resumen del club', Icon: Activity, desc: 'Indicadores generales' },
      { vista: 'reportes', titulo: 'Reportes de actividad', Icon: FileText, desc: 'Participación y uso de la app' },
      { vista: 'permisos', titulo: 'Permisos y ajustes', Icon: ShieldCheck, desc: 'Permisos por perfil y por usuario' },
      { vista: 'auditoria', titulo: 'Auditoría', Icon: History, desc: 'Historial de cambios' },
      { vista: 'errores', titulo: 'Errores recientes', Icon: AlertTriangle, desc: 'Lo que falló en el teléfono o computador de alguien' },
      { vista: 'respaldos', titulo: 'Respaldos', Icon: DatabaseBackup, soloSuper: true, desc: 'Copias de seguridad' },
    ],
  },
];

export const claveSeccion = (item) => item.vista || item.pantalla;

// Secciones que este usuario puede abrir. puedeVer(modulo) es puedeVerPantalla de App.
export const seccionesVisibles = ({ esSuperAdmin, puedeVer }) => SECCIONES_ADMIN
  .map((g) => ({
    ...g,
    items: g.items.filter((i) => (!i.soloSuper || esSuperAdmin)
      && (puedeVer(i.permiso || 'admin_dashboard') || (i.permiso && puedeVer('admin_dashboard')))),
  }))
  .filter((g) => g.items.length);

// Clave del destino abierto ahora (becas vive dentro de Tesorería).
export const seccionActiva = (pantallaActiva, vistaAdmin) => (pantallaActiva === 'admin_dashboard'
  ? (vistaAdmin === 'becas' ? 'pagos' : vistaAdmin)
  : pantallaActiva);

