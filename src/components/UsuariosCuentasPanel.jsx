import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye, Link2, Lock, MoreHorizontal, Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import { confirmAction } from '../utils/confirmDialog';
import VincularApoderadosPanel from './VincularApoderadosPanel';
import RevisionPadronPanel from './RevisionPadronPanel';
import StaffCategoriasPanel from './StaffCategoriasPanel';
import ImportarJugadoresPlanilla from './ImportarJugadoresPlanilla';
import BarraFiltros from './BarraFiltros';
import BotonVolverAdmin from './BotonVolverAdmin';
import { cambioDeEstado, estaActivo } from '../utils/estadoActivo';
import { hoyLocalISO } from '../utils/fechas';
import { hermanosDe } from '../utils/hermanos';
import { ordenarPersonas, opcionesOrdenMenu } from '../utils/ordenarPersonas';
import usePreferenciaLocal, { esOrdenValido } from '../utils/usePreferenciaLocal';
import { SolicitudesBajaAdmin, SolicitudesJugadorAdmin } from './SolicitudesJugador';
import SolicitudesAccesoAdmin from './SolicitudesAccesoAdmin';
import { coincideAlguna } from '../utils/texto';

// Vista "Usuarios y Cuentas" (Deportistas, Cuentas, Vincular, Altas y bajas,
// Registrar), separada de SuperAdminPanel. Se monta siempre y solo se oculta
// con `visible`, para que filtros y selección sobrevivan al cambiar de
// pantalla del Panel (igual que cuando el estado vivía en SuperAdminPanel).
// El formulario de Registrar y los modales de edición siguen en el panel
// (comparten estado con guardarNuevoUsuario / iniciarEdicion) y llegan como
// `formularioRegistrar` y `children`.
export default function UsuariosCuentasPanel({
  visible,
  esAdmin,
  esSuperAdmin,
  esDueno = false,
  puedeGestionarStaff = false,
  jugadoresAdmin,
  jugadoresAdminTodos,
  cuentasAdmin,
  cuentasAdminTodas,
  jugadoresIncompletos,
  jugadoresSinApoderado,
  cuentasIncompletas,
  categoriasUnicas,
  cuentaPropiaPorRutJugador,
  normalizarRutUsuarios,
  recargarUsuariosAdmin,
  guardarJugadorAdmin,
  onSheetsSyncComplete,
  setVistaAdmin,
  setFichaPersona,
  iniciarEdicion,
  cambiarPerfilRapido,
  perfilBaseParaSelector,
  PERFIL_UNICO_OPTIONS,
  resetearClaveDesdeLista,
  reseteandoClaveId,
  eliminarUsuarioDefinitivo,
  eliminandoUsuarioId,
  formularioRegistrar,
  children,
}) {
  // Deportistas (tabla jugadores) y Cuentas (tabla cuentas: apoderados, socios,
  // staff, admins, y también jugadores con login propio) son dos entidades
  // distintas que antes vivían mezcladas en una sola lista/filtro — separadas
  // en dos pestañas para que cada una tenga sus propios filtros relevantes.
  const [vistaUsuarios, setVistaUsuarios] = useState('deportistas');
  // Fila con el menú "Configurar" abierto (uno a la vez).
  const [menuAccionesId, setMenuAccionesId] = useState(null);
  const [filtroUsuariosTexto, setFiltroUsuariosTexto] = useState('');
  const [filtroCuentasTexto, setFiltroCuentasTexto] = useState('');
  // Se recuerda en este dispositivo.
  const [ordenUsuarios, setOrdenUsuarios] = usePreferenciaLocal('usuarios.orden', { orden: 'apellido', dir: 'asc' }, esOrdenValido(['deuda', 'apellido', 'nombre', 'nacimiento', 'edad', 'categoria']));
  const [filtroTipoPerfil, setFiltroTipoPerfil] = useState('todos');
  const [filtroEstadoUsuarios, setFiltroEstadoUsuarios] = useState('activos');
  const [filtroRamaJugadores, setFiltroRamaJugadores] = useState('todas');
  const [filtroCategoriaJugadores, setFiltroCategoriaJugadores] = useState([]);
  const [filtroApoderadoJugadores, setFiltroApoderadoJugadores] = useState('todos');
  const [asignandoApoderadoRut, setAsignandoApoderadoRut] = useState(null);
  const [correoApoderadoParaAsignar, setCorreoApoderadoParaAsignar] = useState('');
  const [guardandoAsignacionApoderado, setGuardandoAsignacionApoderado] = useState(false);

  const rutsJugadoresIncompletos = useMemo(
    () => new Set(jugadoresIncompletos.map((j) => String(j.rut_jugador || ''))),
    [jugadoresIncompletos]
  );
  const idsCuentasIncompletas = useMemo(
    () => new Set((cuentasIncompletas || []).map((c) => String(c.id))),
    [cuentasIncompletas]
  );
  const rutsJugadoresSinApoderado = useMemo(
    () => new Set(jugadoresSinApoderado.map((j) => String(j.rut_jugador || ''))),
    [jugadoresSinApoderado]
  );

  // Sin ignorar tildes, "Theza" (cuenta) y "Thezá" (jugador) no matchean
  // pese a ser el mismo apellido — apellidos con tilde son comunes acá.
  const normalizarApellido = (texto = '') => String(texto || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');

  const cuentasApoderadoParaAsignar = useMemo(() => {
    return (cuentasAdmin || [])
      .filter((c) => String(c.correo || '').trim())
      .map((c) => ({
        correo: c.correo,
        rut: c.rut || '',
        nombre: `${c.nombres || ''} ${c.apellido_paterno || ''}`.trim() || c.correo,
        apellidoPaterno: normalizarApellido(c.apellido_paterno || ''),
      }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
  }, [cuentasAdmin]);

  // Mismas cuentas de arriba, pero con las que comparten apellido con ESTE
  // jugador puestas primero — acelera vincular a un apoderado sin tener que
  // buscarlo a mano en 100+ opciones cuando el apellido ya da una pista
  // fuerte de cuál es. Sigue siendo el admin quien confirma con el clic, no
  // se vincula nada solo.
  const ordenarCandidatosApoderado = (jugador) => {
    const apellidoJugador = normalizarApellido(jugador?.apellido_paterno || '');
    if (!apellidoJugador) return cuentasApoderadoParaAsignar;
    const coinciden = cuentasApoderadoParaAsignar.filter((c) => c.apellidoPaterno && c.apellidoPaterno === apellidoJugador);
    const resto = cuentasApoderadoParaAsignar.filter((c) => !(c.apellidoPaterno && c.apellidoPaterno === apellidoJugador));
    return [...coinciden.map((c) => ({ ...c, sugerido: true })), ...resto];
  };

  const asignarApoderadoAJugador = async (jugador) => {
    const cuenta = cuentasApoderadoParaAsignar.find((c) => c.correo === correoApoderadoParaAsignar);
    if (!cuenta) {
      showToast({ message: 'Selecciona un apoderado de la lista.', type: 'error' });
      return;
    }
    setGuardandoAsignacionApoderado(true);
    try {
      await guardarJugadorAdmin({
        rut_jugador: jugador.rut_jugador,
        rut_apoderado: cuenta.rut || null,
        correo_apoderado: cuenta.correo,
      }, jugador.rut_jugador);
      // Hermanos agrupados a mano (grupo_familiar) que aún no tienen
      // apoderado: nunca se asigna solo; se pregunta y el admin decide.
      const candidatosHermanos = hermanosDe(jugador, jugadoresAdminTodos || [])
        .filter((h) => !String(h.rut_apoderado || '').trim() && !String(h.correo_apoderado || '').includes('@'));
      const tambienHermanos = candidatosHermanos.length > 0 && await confirmAction({
        title: 'Asignar también a sus hermanos',
        message: `${jugador.nombres || jugador.rut_jugador} está agrupado con ${candidatosHermanos.map((h) => h.nombres).join(', ')}, que no ${candidatosHermanos.length === 1 ? 'tiene' : 'tienen'} apoderado. ¿Asignar a ${cuenta.nombre} también como su apoderado?`,
        confirmText: 'Sí, a todos',
        cancelText: 'Solo a este deportista',
      });
      const hermanosSinApoderado = tambienHermanos ? candidatosHermanos : [];
      for (const h of hermanosSinApoderado) {
        await guardarJugadorAdmin({ rut_jugador: h.rut_jugador, rut_apoderado: cuenta.rut || null, correo_apoderado: cuenta.correo }, h.rut_jugador);
      }
      if (onSheetsSyncComplete) await onSheetsSyncComplete();
      showToast({ message: `${cuenta.nombre} asignado como apoderado de ${jugador.nombres || jugador.rut_jugador}${hermanosSinApoderado.length ? ` y ${hermanosSinApoderado.length === 1 ? 'su hermano/a' : `sus ${hermanosSinApoderado.length} hermanos`}` : ''}.`, type: 'success' });
      setAsignandoApoderadoRut(null);
      setCorreoApoderadoParaAsignar('');
    } catch (error) {
      showToast({ message: error.message || 'No se pudo asignar el apoderado.', type: 'error' });
    } finally {
      setGuardandoAsignacionApoderado(false);
    }
  };

  const listadoUsuarios = useMemo(() => {
    const cuentas = (cuentasAdminTodas || []).map((c) => ({
      id: `cuenta-${c.id}`,
      tipo: 'cuenta',
      perfil: (() => {
        const perfil = String(c.perfil_principal || c.rol || 'apoderado').toLowerCase();
        return perfil === 'deportista' ? 'jugador' : perfil;
      })(),
      nombre: `${c.nombres || ''} ${c.apellido_paterno || ''}`.trim() || String(c.correo || c.rut || 'Sin nombre'),
      busqueda: `${c.nombres || ''} ${c.apellido_paterno || ''} ${c.apellido_materno || ''} ${c.correo || ''} ${c.rut || ''} ${c.rol || ''} ${c.perfil_principal || ''} ${c.cargo_directiva || ''}`.toLowerCase(),
      rama: null,
      categoria: null,
      raw: c,
    }));

    const jugadores = (jugadoresAdminTodos || []).map((j) => ({
      id: `jugador-${j.rut_jugador}`,
      tipo: 'jugador',
      perfil: 'jugador',
      nombre: `${j.nombres || ''} ${j.apellido_paterno || ''}`.trim() || String(j.rut_jugador || 'Sin nombre'),
      busqueda: `${j.nombres || ''} ${j.apellido_paterno || ''} ${j.apellido_materno || ''} ${j.rut_jugador || ''} ${j.rama || ''} ${j.categoria || ''}`.toLowerCase(),
      rama: (j.rama || '').toLowerCase(),
      categoria: (j.categoria || '').toLowerCase(),
      raw: j,
    }));

    return [...cuentas, ...jugadores];
  }, [cuentasAdminTodas, jugadoresAdminTodos]);

  // Datos para "Ordenar por" (apellido, nombre, nacimiento, edad, categoría).
  const accesoOrdenUsuario = (u) => ({
    nombre: u.raw.nombres || u.nombre,
    apellido: `${u.raw.apellido_paterno || ''} ${u.raw.apellido_materno || ''}`.trim(),
    fechaNacimiento: u.raw.fecha_nacimiento || '',
    categoria: u.raw.categoria || '',
  });

  const deportistasFiltrados = useMemo(() => {
    const q = filtroUsuariosTexto.trim().toLowerCase();
    const lista = listadoUsuarios
      .filter((u) => {
        if (u.tipo !== 'jugador') return false;
        if (filtroEstadoUsuarios === 'activos' && !estaActivo(u.raw)) return false;
        if (filtroEstadoUsuarios === 'inactivos' && estaActivo(u.raw)) return false;
        if (q && !u.busqueda.includes(q)) return false;
        if (filtroRamaJugadores !== 'todas' && u.rama !== filtroRamaJugadores.toLowerCase()) return false;
        if (!coincideAlguna(filtroCategoriaJugadores, u.categoria)) return false;
        const sinApoderado = rutsJugadoresSinApoderado.has(String(u.raw.rut_jugador || ''));
        if (filtroApoderadoJugadores === 'sin' && !sinApoderado) return false;
        if (filtroApoderadoJugadores === 'con' && sinApoderado) return false;
        return true;
      });
    return ordenarPersonas(lista, ordenUsuarios, accesoOrdenUsuario);
  }, [
    ordenUsuarios,
    listadoUsuarios,
    filtroUsuariosTexto,
    filtroRamaJugadores,
    filtroCategoriaJugadores,
    filtroApoderadoJugadores,
    rutsJugadoresSinApoderado,
    filtroEstadoUsuarios,
  ]);

  const cuentasUsuariosFiltradas = useMemo(() => {
    const q = filtroCuentasTexto.trim().toLowerCase();
    const lista = listadoUsuarios.filter((u) => {
      if (u.tipo !== 'cuenta') return false;
      if (filtroEstadoUsuarios === 'activos' && !estaActivo(u.raw)) return false;
      if (filtroEstadoUsuarios === 'inactivos' && estaActivo(u.raw)) return false;
      if (filtroTipoPerfil !== 'todos' && u.perfil !== filtroTipoPerfil) return false;
      if (q && !u.busqueda.includes(q)) return false;
      return true;
    });
    return ordenarPersonas(lista, ordenUsuarios, accesoOrdenUsuario);
  }, [listadoUsuarios, filtroCuentasTexto, filtroTipoPerfil, filtroEstadoUsuarios, ordenUsuarios]);

  // Tarjeta compartida por Deportistas y Cuentas — misma estructura, evita
  // duplicar ~90 líneas de JSX entre las dos pestañas.
  // Selección múltiple en Usuarios y Cuentas: desactivar/reactivar varios de
  // una vez (ej. después de revisar el listado exportado).
  const [seleccionUsuarios, setSeleccionUsuarios] = useState(() => new Set());
  const [aplicandoEstadoMasivo, setAplicandoEstadoMasivo] = useState(false);

  const aplicarEstadoMasivo = async (items, activar) => {
    const confirmado = await confirmAction({
      title: activar ? 'Reactivar seleccionados' : 'Desactivar seleccionados',
      message: activar
        ? `${items.length} vuelven a estar activos y aparecen de nuevo en cobros, citaciones y listados.`
        : `${items.length} quedarán inactivos: salen de cobros, citaciones, pasar lista e informes, y las cuentas no podrán ingresar. Se pueden reactivar después.`,
      confirmText: activar ? 'Reactivar' : 'Desactivar',
    });
    if (!confirmado) return;
    setAplicandoEstadoMasivo(true);
    let fallidos = 0;
    for (const u of items) {
      try {
        const cambio = cambioDeEstado(u.tipo, activar, hoyLocalISO());
        if (u.tipo === 'jugador') await api.jugadoresAPI.update(u.raw.rut_jugador, cambio);
        else await api.cuentasAPI.update(u.raw.id, cambio);
      } catch {
        fallidos += 1;
      }
    }
    await recargarUsuariosAdmin?.();
    setSeleccionUsuarios(new Set());
    setAplicandoEstadoMasivo(false);
    showToast({
      message: fallidos ? `${items.length - fallidos} actualizados, ${fallidos} con error (revisa la conexión y reintenta).` : `${items.length} actualizados.`,
      type: fallidos ? 'error' : 'success',
    });
  };

  const barraSeleccionUsuarios = (lista) => {
    if (!(esAdmin || esSuperAdmin) || lista.length === 0) return null;
    const elegidos = lista.filter((u) => seleccionUsuarios.has(u.id));
    const todosElegidos = elegidos.length === lista.length;
    return (
      <div className="uc-barra-seleccion" role="group" aria-label="Acciones con seleccionados">
        <label className="checkbox-label-row">
          <input
            type="checkbox"
            checked={todosElegidos}
            onChange={() => setSeleccionUsuarios((prev) => {
              const sig = new Set(prev);
              lista.forEach((u) => (todosElegidos ? sig.delete(u.id) : sig.add(u.id)));
              return sig;
            })}
          />
          {elegidos.length ? `${elegidos.length} seleccionados` : `Seleccionar los ${lista.length}`}
        </label>
        {elegidos.length > 0 && (
          <>
            <button type="button" className="btn-secondary tc-btn" disabled={aplicandoEstadoMasivo} onClick={() => aplicarEstadoMasivo(elegidos, false)}>
              {aplicandoEstadoMasivo ? 'Guardando…' : 'Desactivar'}
            </button>
            <button type="button" className="btn-secondary tc-btn" disabled={aplicandoEstadoMasivo} onClick={() => aplicarEstadoMasivo(elegidos, true)}>
              Reactivar
            </button>
            <button type="button" className="btn-secondary tc-btn" disabled={aplicandoEstadoMasivo} onClick={() => setSeleccionUsuarios(new Set())}>
              Limpiar
            </button>
          </>
        )}
      </div>
    );
  };

  const renderTarjetaUsuario = (u) => {
    const esIncompleta = u.tipo === 'jugador'
      ? rutsJugadoresIncompletos.has(String(u.raw.rut_jugador || ''))
      : idsCuentasIncompletas.has(String(u.raw.id));
    const sinApoderado = u.tipo === 'jugador' && rutsJugadoresSinApoderado.has(String(u.raw.rut_jugador || ''));
    const mostrandoAsignar = asignandoApoderadoRut === u.raw.rut_jugador;
    const cuentaPropiaJugador = u.tipo === 'jugador'
      ? cuentaPropiaPorRutJugador.get(normalizarRutUsuarios(u.raw.rut_jugador))
      : null;

    return (
      <div
        key={u.id}
        className={`uc-fila ${sinApoderado ? 'sin-apoderado' : ''}`}
        style={{ '--uc-color': sinApoderado ? 'var(--rojo-alerta)' : (u.tipo === 'jugador' ? 'var(--azul-electrico)' : '#FF9500') }}
      >
        <div className="uc-fila-cuerpo">
          <div className="uc-fila-info">
            <div className="uc-fila-titulo">
              {(esAdmin || esSuperAdmin) && (
                <input
                  type="checkbox"
                  className="uc-seleccion"
                  checked={seleccionUsuarios.has(u.id)}
                  onChange={() => setSeleccionUsuarios((prev) => {
                    const sig = new Set(prev);
                    if (sig.has(u.id)) sig.delete(u.id); else sig.add(u.id);
                    return sig;
                  })}
                  aria-label={`Seleccionar a ${u.nombre}`}
                />
              )}
              <button type="button" className="fp-nombre-link" onClick={() => setFichaPersona({ tipo: u.tipo, raw: u.raw })} title="Ver ficha completa">
                {u.nombre}
              </button>
              {esIncompleta && <span className="uc-chip naranjo">Incompleta</span>}
              {sinApoderado && <span className="uc-chip rojo">Sin apoderado</span>}
              {!estaActivo(u.raw) && <span className="tc-perfil alerta">{String(u.raw.estado || 'Inactivo').toUpperCase()}</span>}
            </div>
            <div className="uc-fila-detalle">
              {u.tipo === 'jugador'
                ? `${u.raw.rut_jugador || '-'} · ${u.raw.rama || 'Sin rama'} · ${u.raw.categoria || 'Sin categoría'}`
                : `${u.raw.correo || '-'} · ${u.raw.rut || '-'} · ${(u.raw.rol || 'sin rol').toUpperCase()}`}
            </div>
          </div>
          <div className="uc-acciones">
            {/* Un solo botón de opciones: ver ficha, modificar, código, borrar. */}
            <button
              type="button"
              className="uc-opciones"
              aria-haspopup="menu"
              aria-expanded={menuAccionesId === u.id}
              aria-label={`Opciones de ${u.nombre}`}
              title="Opciones"
              onClick={() => setMenuAccionesId(menuAccionesId === u.id ? null : u.id)}
            >
              <MoreHorizontal size={20} aria-hidden="true" />
            </button>
            {/* Portal: dentro del listado el menú quedaba recortado/tapado por la tarjeta siguiente. */}
            {menuAccionesId === u.id && createPortal(
              <>
                <button type="button" className="uc-menu-fondo" aria-label="Cerrar menú" onClick={() => setMenuAccionesId(null)} />
                <div className="uc-menu" role="menu" aria-label={`Configurar ${u.nombre}`} onKeyDown={(e) => { if (e.key === 'Escape') setMenuAccionesId(null); }}>
                  <strong className="uc-menu-titulo">{u.nombre}</strong>
                  {u.tipo === 'cuenta' && esDueno && (
                    <label style={{ fontSize: '12px', fontWeight: 800, color: 'var(--texto-secundario)', padding: '4px 10px' }}>
                      Perfil
                      <select
                        className="form-input uc-perfil-rapido"
                        aria-label={`Perfil de ${u.nombre}`}
                        value={perfilBaseParaSelector(u.raw.rol || u.raw.perfil_principal)}
                        onChange={(e) => { cambiarPerfilRapido(u.raw, e.target.value); setMenuAccionesId(null); }}
                      >
                        {PERFIL_UNICO_OPTIONS.filter((o) => esSuperAdmin || o.value !== 'super_admin').map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                    </label>
                  )}
                  <button type="button" role="menuitem" autoFocus onClick={() => { setMenuAccionesId(null); setFichaPersona({ tipo: u.tipo, raw: u.raw }); }}>
                    <Eye size={15} /> Ver ficha
                  </button>
                  <button type="button" role="menuitem" onClick={() => { setMenuAccionesId(null); iniciarEdicion(u); }}>
                    <Pencil size={15} /> Modificar datos
                  </button>
                  {sinApoderado && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuAccionesId(null);
                        setAsignandoApoderadoRut(mostrandoAsignar ? null : u.raw.rut_jugador);
                        setCorreoApoderadoParaAsignar('');
                      }}
                    >
                      <Link2 size={15} /> {mostrandoAsignar ? 'Cancelar asignación' : 'Asignar apoderado'}
                    </button>
                  )}
                  {(esAdmin || esSuperAdmin) && (u.tipo === 'cuenta' || cuentaPropiaJugador) && (() => {
                    const cuenta = u.tipo === 'cuenta' ? u.raw : cuentaPropiaJugador;
                    return (
                      <button type="button" role="menuitem" disabled={reseteandoClaveId === cuenta.id} onClick={() => { setMenuAccionesId(null); resetearClaveDesdeLista(cuenta); }}>
                        <Lock size={15} /> {reseteandoClaveId === cuenta.id ? 'Generando...' : 'Código de acceso'}
                      </button>
                    );
                  })()}
                  {u.tipo === 'jugador' && (esAdmin || esSuperAdmin) && !cuentaPropiaJugador && (
                    <span style={{ fontSize: '12px', color: 'var(--texto-secundario)', padding: '6px 10px' }}>Sin cuenta propia (no tiene código de acceso)</span>
                  )}
                  {esSuperAdmin && (
                    <button type="button" role="menuitem" className="peligro" disabled={eliminandoUsuarioId === u.id} onClick={() => { setMenuAccionesId(null); eliminarUsuarioDefinitivo(u); }}>
                      <Trash2 size={15} /> {eliminandoUsuarioId === u.id ? 'Borrando...' : 'Borrar definitivo'}
                    </button>
                  )}
                  <button type="button" onClick={() => setMenuAccionesId(null)} style={{ justifyContent: 'center', color: 'var(--texto-secundario)' }}>Cerrar</button>
                </div>
              </>,
              document.body,
            )}
          </div>
        </div>

        {mostrandoAsignar && (
          <div style={{ marginTop: '10px', paddingTop: '10px', borderTop: '1px dashed var(--borde-suave)', display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              className="form-input"
              style={{ flex: '1 1 240px' }}
              value={correoApoderadoParaAsignar}
              onChange={(e) => setCorreoApoderadoParaAsignar(e.target.value)}
            >
              <option value="">Selecciona un apoderado/socio...</option>
              {ordenarCandidatosApoderado(u.raw).map((c) => (
                <option key={c.correo} value={c.correo}>{c.sugerido ? '⭐ ' : ''}{c.nombre} · {c.correo}{c.sugerido ? ' (mismo apellido)' : ''}</option>
              ))}
            </select>
            <button
              className="btn-electric"
              style={{ width: 'auto' }}
              disabled={!correoApoderadoParaAsignar || guardandoAsignacionApoderado}
              onClick={() => asignarApoderadoAJugador(u.raw)}
            >
              {guardandoAsignacionApoderado ? 'Guardando...' : 'Confirmar asignación'}
            </button>
          </div>
        )}
      </div>
    );
  };


  // BarraFiltros: estado y orden se repiten en Deportistas y Cuentas.
  const filtroEstado = { clave: 'estado', etiqueta: 'Estado', valor: filtroEstadoUsuarios, porDefecto: 'activos', opciones: [['activos', 'Activos'], ['inactivos', 'Inactivos / baja'], ['todos', 'Todos']].map(([valor, etiqueta]) => ({ valor, etiqueta })), onCambiar: setFiltroEstadoUsuarios };
  const filtroOrden = (ids) => ({ clave: 'orden', etiqueta: 'Orden', valor: `${ordenUsuarios.orden}:${ordenUsuarios.dir}`, porDefecto: 'apellido:asc', opciones: opcionesOrdenMenu(ids), onCambiar: (v) => { const [orden, dir] = v.split(':'); setOrdenUsuarios({ orden, dir }); } });

  return (
    <>
      {visible && (
        <div className="fade-in">
          <BotonVolverAdmin onVolver={() => setVistaAdmin('inicio')} />
          <div className="tesoreria-cabecera">
            <h2>Usuarios y Cuentas</h2>
            <button type="button" className="btn-electric tesoreria-btn-pago" onClick={() => setVistaUsuarios('registrar')}>
              <Plus size={15} /> Registrar
            </button>
          </div>

          <div className="uc-tabs" role="tablist" aria-label="Secciones de Usuarios y Cuentas">
            <button type="button" role="tab" aria-selected={vistaUsuarios === 'deportistas'} className={`uc-tab ${vistaUsuarios === 'deportistas' ? 'active' : ''}`} onClick={() => setVistaUsuarios('deportistas')}>
              Deportistas <span className="uc-tab-n">{jugadoresAdminTodos.length}</span>
            </button>
            <button type="button" role="tab" aria-selected={vistaUsuarios === 'cuentas'} className={`uc-tab ${vistaUsuarios === 'cuentas' ? 'active' : ''}`} onClick={() => setVistaUsuarios('cuentas')}>
              Cuentas <span className="uc-tab-n">{cuentasAdminTodas.length}</span>
            </button>
            <button type="button" role="tab" aria-selected={vistaUsuarios === 'vincular'} className={`uc-tab ${vistaUsuarios === 'vincular' ? 'active' : ''}`} onClick={() => setVistaUsuarios('vincular')}>
              Vincular
              {jugadoresSinApoderado.filter(estaActivo).length > 0 && <span className="uc-tab-n alerta" aria-label={`${jugadoresSinApoderado.filter(estaActivo).length} sin apoderado`}>{jugadoresSinApoderado.filter(estaActivo).length}</span>}
            </button>
            {(esAdmin || esSuperAdmin) && (
              <button type="button" role="tab" aria-selected={vistaUsuarios === 'padron'} className={`uc-tab ${vistaUsuarios === 'padron' ? 'active' : ''}`} onClick={() => setVistaUsuarios('padron')}>
                Altas y bajas
              </button>
            )}
            {puedeGestionarStaff && (
              <button type="button" role="tab" aria-selected={vistaUsuarios === 'staff'} className={`uc-tab ${vistaUsuarios === 'staff' ? 'active' : ''}`} onClick={() => setVistaUsuarios('staff')}>
                Staff
              </button>
            )}
          </div>
          {/* Permisos individuales junto a las cuentas que afectan; fuera del
              tablist porque abre otra vista, no es una pestaña. */}
          {esDueno && (
            <div className="uc-tabs uc-tabs-extra">
              <button type="button" className="uc-tab" onClick={() => setVistaAdmin('permisos')}>
                <ShieldCheck size={14} aria-hidden="true" /> Permisos
              </button>
            </div>
          )}

          {(esAdmin || esSuperAdmin) && <SolicitudesAccesoAdmin onAprobada={recargarUsuariosAdmin} />}
          {(esAdmin || esSuperAdmin) && <SolicitudesJugadorAdmin onAprobada={recargarUsuariosAdmin} />}
          {(esAdmin || esSuperAdmin) && <SolicitudesBajaAdmin onAprobada={recargarUsuariosAdmin} />}

          {vistaUsuarios === 'deportistas' && (
            <>
              <div className="uc-resumen">
                <div className="verde"><strong>{jugadoresAdminTodos.length - jugadoresIncompletos.length}</strong><span>Completos</span></div>
                <div className="naranjo"><strong>{jugadoresIncompletos.length}</strong><span>Incompletos</span></div>
                <button type="button" className="rojo" onClick={() => setFiltroApoderadoJugadores('sin')} aria-label={`${jugadoresSinApoderado.length} sin apoderado: mostrar solo esos`}><strong>{jugadoresSinApoderado.length}</strong><span>Sin apoderado</span></button>
              </div>

              <div className="card">
                <BarraFiltros
                  busqueda={{ valor: filtroUsuariosTexto, onCambiar: setFiltroUsuariosTexto, placeholder: 'Nombre, RUT, rama o categoría', etiqueta: 'Buscar deportista' }}
                  filtros={[
                    filtroEstado,
                    { clave: 'rama', etiqueta: 'Rama', valor: filtroRamaJugadores, porDefecto: 'todas', opciones: [['todas', 'Todas'], ['masculina', 'Masculina'], ['femenina', 'Femenina'], ['mixta', 'Mixta']].map(([valor, etiqueta]) => ({ valor, etiqueta })), onCambiar: setFiltroRamaJugadores },
                    { clave: 'categoria', etiqueta: 'Categoría', multiple: true, valor: filtroCategoriaJugadores, opciones: categoriasUnicas.map((c) => ({ valor: c, etiqueta: c })), onCambiar: setFiltroCategoriaJugadores },
                    { clave: 'apoderado', etiqueta: 'Apoderado', valor: filtroApoderadoJugadores, porDefecto: 'todos', opciones: [['todos', 'Todos'], ['sin', 'Sin apoderado'], ['con', 'Con apoderado']].map(([valor, etiqueta]) => ({ valor, etiqueta })), onCambiar: setFiltroApoderadoJugadores },
                    filtroOrden(['apellido', 'nombre', 'nacimiento', 'edad', 'categoria']),
                  ]}
                />

                <div className="filter-chips">
                  <span className="uc-conteo">{deportistasFiltrados.length} {deportistasFiltrados.length === 1 ? 'deportista' : 'deportistas'}</span>
                </div>

                {barraSeleccionUsuarios(deportistasFiltrados)}
                <div className="uc-lista">
                  {deportistasFiltrados.length === 0 && (
                    <p className="text-muted" style={{ fontStyle: 'italic' }}>No hay deportistas con los filtros actuales.</p>
                  )}
                  {deportistasFiltrados.map(renderTarjetaUsuario)}
                </div>
              </div>
            </>
          )}
          {vistaUsuarios === 'cuentas' && (
            <>
              <div className="uc-resumen">
                <div className="verde"><strong>{cuentasAdminTodas.length - cuentasIncompletas.length}</strong><span>Completas</span></div>
                <div className="naranjo"><strong>{cuentasIncompletas.length}</strong><span>Incompletas</span></div>
                <div className="azul"><strong>{cuentasAdminTodas.length}</strong><span>Total</span></div>
              </div>

              <div className="card">
                <BarraFiltros
                  busqueda={{ valor: filtroCuentasTexto, onCambiar: setFiltroCuentasTexto, placeholder: 'Nombre, correo, RUT o rol', etiqueta: 'Buscar cuenta' }}
                  filtros={[
                    filtroEstado,
                    { clave: 'perfil', etiqueta: 'Perfil', valor: filtroTipoPerfil, porDefecto: 'todos', opciones: [['todos', 'Todos'], ['apoderado', 'Apoderado'], ['socio', 'Socio'], ['socio_apoderado', 'Socio / Apoderado'], ['directiva', 'Directiva'], ['staff', 'Staff'], ['admin', 'Admin'], ['super_admin', 'Super Admin'], ['jugador', 'Deportista con login propio']].map(([valor, etiqueta]) => ({ valor, etiqueta })), onCambiar: setFiltroTipoPerfil },
                    filtroOrden(['apellido', 'nombre', 'nacimiento', 'edad']),
                  ]}
                />

                <div className="filter-chips">
                  <span className="uc-conteo">{cuentasUsuariosFiltradas.length} {cuentasUsuariosFiltradas.length === 1 ? 'cuenta' : 'cuentas'}</span>
                </div>
                {barraSeleccionUsuarios(cuentasUsuariosFiltradas)}
                <div className="uc-lista">
                  {cuentasUsuariosFiltradas.length === 0 && (
                    <p className="text-muted" style={{ fontStyle: 'italic' }}>No hay cuentas con los filtros actuales.</p>
                  )}
                  {cuentasUsuariosFiltradas.map(renderTarjetaUsuario)}
                </div>
              </div>
            </>
          )}

          {vistaUsuarios === 'staff' && puedeGestionarStaff && (
            <StaffCategoriasPanel
              cuentas={cuentasAdminTodas || []}
              jugadores={jugadoresAdminTodos || []}
              onRecargar={recargarUsuariosAdmin}
              onEditar={(c) => iniciarEdicion({ tipo: 'cuenta', raw: c })}
            />
          )}
          {vistaUsuarios === 'padron' && (esAdmin || esSuperAdmin) && (
            <RevisionPadronPanel
              jugadores={jugadoresAdminTodos || []}
              cuentas={cuentasAdminTodas || []}
              onRecargar={recargarUsuariosAdmin}
              onVerFicha={(j) => setFichaPersona({ tipo: 'jugador', raw: j })}
            />
          )}
          {vistaUsuarios === 'vincular' && esSuperAdmin && (
            <ImportarJugadoresPlanilla onAplicado={recargarUsuariosAdmin} />
          )}
          {vistaUsuarios === 'vincular' && (
            <VincularApoderadosPanel
              jugadores={jugadoresAdmin}
              cuentas={cuentasAdmin}
              onRecargar={recargarUsuariosAdmin}
              onVerFicha={(j) => setFichaPersona({ tipo: 'jugador', raw: j })}
            />
          )}

          {vistaUsuarios === 'registrar' && formularioRegistrar}
          {children}
        </div>
      )}

    </>
  );
}
