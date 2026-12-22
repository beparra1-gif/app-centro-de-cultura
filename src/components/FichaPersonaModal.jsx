import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, Pencil, Plus, Trash2, User, Users, X } from 'lucide-react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import { confirmAction } from '../utils/confirmDialog';
import useModalAccesible from '../utils/useModalAccesible';
import { calcularCuotaDeportistasFamilia, obtenerCuotaJugador, obtenerPorcentajeBeca, noDebeMensualidad } from '../utils/beca';
import { ANIO_INFORME, ETIQUETA_ESTADO, MESES_INFORME, construirInformeDeportistas, construirInformeSocios } from '../utils/informeDeuda';
import { normalizarRol } from '../security/accessControl';
import { hermanosDe, normGrupoFamiliar } from '../utils/hermanos';
import { cambioDeEstado, estaActivo } from '../utils/estadoActivo';
import { hoyLocalISO } from '../utils/fechas';
import { absolutizarLogoUrl } from '../utils/logoResolver';

// Usuarios y Cuentas → "Ver ficha": ventana con todo lo de una persona
// (deportista o cuenta): datos, vínculo apoderado ↔ pupilos (navegable) y
// pagos (meses del año + historial). Solo lectura; "Editar" abre el
// formulario de siempre y "Registrar pago" el pago manual.

const norm = (rut = '') => String(rut || '').replace(/[.\s-]/g, '').trim().toUpperCase();
const correo = (c = '') => String(c || '').trim().toLowerCase();
const pesos = (n) => `$${Math.round(Number(n) || 0).toLocaleString('es-CL')}`;
const fecha = (v) => {
  const t = String(v || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t.split('-').reverse().join('-') : (v || '');
};
const edad = (v) => {
  const t = String(v || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  const [a, m, d] = t.split('-').map(Number);
  const hoy = new Date();
  return hoy.getFullYear() - a - ((hoy.getMonth() + 1 < m || (hoy.getMonth() + 1 === m && hoy.getDate() < d)) ? 1 : 0);
};
const SIMBOLO = { condonado: 'C', pagado: '✓', debe: '✕', parcial: '½', exento: 'B', 'no-aplica': '–', 'en-curso': '·', futuro: '' };
const ETIQUETA_ROL = {
  super_admin: 'Super admin', admin: 'Admin', directiva: 'Directiva', socio: 'Socio', socio_apoderado: 'Socio / Apoderado',
  apoderado: 'Apoderado', jugador: 'Deportista', staff: 'Staff', mesa: 'Mesa', visita: 'Visita',
};

function Dato({ etiqueta, valor }) {
  if (valor === null || valor === undefined || valor === '') return null;
  return (
    <div className="fp-dato">
      <span>{etiqueta}</span>
      <strong>{valor}</strong>
    </div>
  );
}

function GrillaMeses({ titulo, fila }) {
  if (!fila) return null;
  return (
    <div className="fp-grilla">
      <div className="fp-grilla-titulo">
        <strong>{titulo}</strong>
        <span className={fila.montoDeuda > 0 ? 'debe' : 'ok'}>
          {fila.montoDeuda > 0 ? `Debe ${pesos(fila.montoDeuda)} (${fila.mesesDeuda} ${fila.mesesDeuda === 1 ? 'mes' : 'meses'})` : 'Al día'}
        </span>
      </div>
      <div className="fp-meses">
        {fila.estados.map((e, i) => (
          <div key={MESES_INFORME[i]} className={`fp-mes id-${e}`} title={`${MESES_INFORME[i]}: ${ETIQUETA_ESTADO[e]}`}>
            <small>{MESES_INFORME[i]}</small>
            <b>{SIMBOLO[e]}</b>
          </div>
        ))}
      </div>
    </div>
  );
}

function TablaPagos({ pagos, puedeBorrar = false, onBorrar }) {
  if (!pagos.length) return <p className="tc-vacio">Sin pagos registrados.</p>;
  return (
    <div className="fp-tabla-scroll" tabIndex={0} role="region" aria-label="Pagos">
      <table className="fp-tabla">
        <thead>
          <tr><th>Mes</th><th>Concepto</th><th>Monto</th><th>Estado</th><th>Notas</th>{puedeBorrar && <th aria-label="Acciones" />}</tr>
        </thead>
        <tbody>
          {pagos.map((p) => (
            <tr key={p.id}>
              <td>{p.meses_correspondientes || '—'}</td>
              <td>{p.concepto_pago || 'Mensualidad'}</td>
              <td className="fp-num">{pesos(p.monto_total_pagado)}</td>
              <td><span className={`fp-estado fp-estado-${String(p.estado_pago || '').toLowerCase()}`}>{String(p.estado_pago || '').toLowerCase()}</span></td>
              <td className="fp-notas">
                {p.notas_tesoreria || ''}
                {/* URL del backend (no del frontend) y todos los comprobantes del pago. */}
                {[p.comprobante_url, ...(Array.isArray(p.comprobantes_adicionales) ? p.comprobantes_adicionales : [])].filter(Boolean).map((url, i, todos) => (
                  <span key={url}> <a href={absolutizarLogoUrl(url)} target="_blank" rel="noreferrer">comprobante{todos.length > 1 ? ` ${i + 1}` : ''} <ExternalLink size={11} /></a></span>
                ))}
              </td>
              {puedeBorrar && (
                <td>
                  <button type="button" className="fp-borrar" onClick={() => onBorrar(p)} aria-label={`Borrar pago de ${p.meses_correspondientes || 'sin mes'}`} title="Borrar este pago">
                    <Trash2 size={14} />
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function FichaPersonaModal({
  persona, jugadores = [], cuentas = [], pagos = [], morosos = [], sociosMorosos = [],
  onCerrar, onAbrir, onEditar, onRegistrarPago, puedeRegistrarPago = false,
  puedeBorrarPagos = false, onPagosCambiados, puedeEditarHermanos = false, onHermanosCambiados,
  puedeCambiarEstado = false, onEstadoCambiado,
}) {
  const [pestana, setPestana] = useState(persona?.pestana || 'datos');
  useModalAccesible(Boolean(persona), onCerrar);
  const esJugador = persona?.tipo === 'jugador';
  // Se toma la versión más reciente de la lista (tras agregar/quitar un
  // hermano se recargan los jugadores y la ficha abierta debe reflejarlo).
  const raw = useMemo(() => {
    const base = persona?.raw || {};
    // Se busca la versión recargada para que un cambio (estado, hermanos) se vea sin cerrar la ficha.
    if (persona?.tipo !== 'jugador') return cuentas.find((c) => c.id != null && c.id === base.id) || base;
    return jugadores.find((j) => norm(j.rut_jugador) === norm(base.rut_jugador)) || base;
  }, [persona, jugadores, cuentas]);
  const [guardandoEstado, setGuardandoEstado] = useState(false);

  const [hermanoNuevo, setHermanoNuevo] = useState('');
  const [guardandoHermano, setGuardandoHermano] = useState(false);

  // Vínculos: pagador/apoderado de un deportista y pupilos de una cuenta.
  const cuentaDe = useMemo(() => {
    const porRut = new Map(cuentas.map((c) => [norm(c.rut), c]));
    const porCorreo = new Map(cuentas.filter((c) => correo(c.correo).includes('@')).map((c) => [correo(c.correo), c]));
    return (j) => porRut.get(norm(j.rut_apoderado)) || porCorreo.get(correo(j.correo_apoderado)) || null;
  }, [cuentas]);

  const apoderado = esJugador ? cuentaDe(raw) : null;
  const cuentaPropia = esJugador ? cuentas.find((c) => norm(c.rut) === norm(raw.rut_jugador)) : null;
  const pupilos = useMemo(() => (esJugador ? [] : jugadores.filter((j) => (
    (norm(j.rut_apoderado) && norm(j.rut_apoderado) === norm(raw.rut))
    || (correo(raw.correo).includes('@') && correo(j.correo_apoderado) === correo(raw.correo))
    || norm(j.rut_jugador) === norm(raw.rut)
  ))), [esJugador, jugadores, raw]);
  // Hermanos: mismo apoderado (RUT o correo) o marcados a mano con el mismo
  // grupo_familiar (sirve para hermanos que aún no tienen apoderado).
  const hermanos = useMemo(() => (esJugador ? hermanosDe(raw, jugadores) : []), [esJugador, raw, jugadores]);
  const candidatosHermano = useMemo(() => {
    if (!esJugador) return [];
    const yaEstan = new Set([norm(raw.rut_jugador), ...hermanos.map((h) => norm(h.rut_jugador))]);
    return jugadores
      .filter((j) => norm(j.rut_jugador) && !yaEstan.has(norm(j.rut_jugador)))
      .map((j) => {
        const apellidos = `${j.apellido_paterno || ''} ${j.apellido_materno || ''}`.replace(/\s+/g, ' ').trim();
        const etiqueta = [apellidos, j.nombres].filter(Boolean).join(', ') || j.rut_jugador;
        return { j, etiqueta };
      })
      .sort((a, b) => a.etiqueta.localeCompare(b.etiqueta, 'es'));
  }, [esJugador, raw, hermanos, jugadores]);

  // Familia vinculada (cuentas.grupo_familiar, ej. ambos padres socios).
  const [cuentaFamiliaNueva, setCuentaFamiliaNueva] = useState('');
  const [guardandoFamilia, setGuardandoFamilia] = useState(false);
  const grupoCuenta = esJugador ? '' : normGrupoFamiliar(raw.grupo_familiar);
  const cuentasFamilia = useMemo(() => (grupoCuenta
    ? cuentas.filter((c) => norm(c.rut) !== norm(raw.rut) && normGrupoFamiliar(c.grupo_familiar) === grupoCuenta)
    : []), [grupoCuenta, cuentas, raw]);
  const candidatosFamilia = useMemo(() => {
    if (esJugador) return [];
    const yaEstan = new Set([norm(raw.rut), ...cuentasFamilia.map((c) => norm(c.rut))]);
    return cuentas
      .filter((c) => norm(c.rut) && !yaEstan.has(norm(c.rut)))
      .map((c) => ({ c, etiqueta: `${c.apellido_paterno || ''}, ${c.nombres || ''}`.replace(/^, |, $/g, '').trim() || c.rut }))
      .sort((a, b) => a.etiqueta.localeCompare(b.etiqueta, 'es'));
  }, [esJugador, raw, cuentasFamilia, cuentas]);
  const nombreDeCuenta = (c) => `${c?.nombres || ''} ${c?.apellido_paterno || ''}`.trim() || c?.rut || '';
  // Para pagos: también los deportistas a cargo del otro padre/madre vinculado.
  const pupilosConFamilia = useMemo(() => {
    if (!cuentasFamilia.length) return pupilos;
    const vistos = new Set(pupilos.map((p) => norm(p.rut_jugador)));
    const extra = jugadores.filter((j) => !vistos.has(norm(j.rut_jugador)) && cuentasFamilia.some((c) => (
      (norm(j.rut_apoderado) && norm(j.rut_apoderado) === norm(c.rut))
      || (correo(c.correo).includes('@') && correo(j.correo_apoderado) === correo(c.correo))
    )));
    return [...pupilos, ...extra];
  }, [pupilos, cuentasFamilia, jugadores]);

  const vincularFamilia = async () => {
    const otra = cuentas.find((c) => norm(c.rut) === norm(cuentaFamiliaNueva));
    if (!otra) return;
    setGuardandoFamilia(true);
    try {
      await api.cuentasAPI.vincularFamilia(raw.rut, otra.rut);
      showToast({ message: `${nombreDeCuenta(raw)} y ${nombreDeCuenta(otra)} quedaron vinculados como familia.`, type: 'success' });
      setCuentaFamiliaNueva('');
      await onHermanosCambiados?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo vincular la familia.', type: 'error' });
    } finally {
      setGuardandoFamilia(false);
    }
  };

  const desvincularFamilia = async (cuenta) => {
    const confirmado = await confirmAction({
      title: 'Desvincular familia',
      message: `${nombreDeCuenta(cuenta)} dejará de ver y pagar a los deportistas de esta familia, y saldrá de su fila en Tesorería. Los deportistas siguen siendo hermanos.`,
      confirmText: 'Desvincular',
    });
    if (!confirmado) return;
    setGuardandoFamilia(true);
    try {
      await api.cuentasAPI.desvincularFamilia(cuenta.rut);
      showToast({ message: `${nombreDeCuenta(cuenta)} salió de la familia.`, type: 'success' });
      await onHermanosCambiados?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo desvincular.', type: 'error' });
    } finally {
      setGuardandoFamilia(false);
    }
  };

  const cambiarEstado = async () => {
    const activo = estaActivo(raw);
    const nombreCorto = raw.nombres || raw.rut_jugador || raw.rut || 'esta persona';
    const confirmado = await confirmAction({
      title: activo ? 'Desactivar' : 'Reactivar',
      message: activo
        ? `${nombreCorto} quedará inactivo/a: sale de cobros, citaciones, pasar lista e informes${esJugador ? '' : ' y no podrá ingresar a la app'}. Se puede reactivar desde aquí cuando quieras.`
        : `${nombreCorto} vuelve a estar activo/a y aparece de nuevo en cobros, citaciones y listados.`,
      confirmText: activo ? 'Desactivar' : 'Reactivar',
      pedirTexto: activo ? { etiqueta: 'Motivo (opcional, no lo ve la familia)', placeholder: 'Ej: se cambió de club, económico, lesión' } : null,
    });
    if (confirmado === false) return;
    setGuardandoEstado(true);
    try {
      const cambio = cambioDeEstado(persona.tipo, !activo, hoyLocalISO(), typeof confirmado === 'string' ? confirmado : undefined);
      if (esJugador) await api.jugadoresAPI.update(raw.rut_jugador, cambio);
      else await api.cuentasAPI.update(raw.id, cambio);
      showToast({ message: `${nombreCorto} quedó ${activo ? 'inactivo/a' : 'activo/a'}.`, type: 'success' });
      // Apoderado puro que se queda sin ningún pupilo activo: se ofrece (no se
      // impone) desactivar su cuenta. Socios y otros perfiles pagan/ingresan igual.
      const apo = esJugador && activo ? cuentaDe(raw) : null;
      const quedanActivos = apo && jugadores.some((j) => norm(j.rut_jugador) !== norm(raw.rut_jugador) && estaActivo(j) && cuentaDe(j)?.id === apo.id);
      if (apo && estaActivo(apo) && !apo.es_socio && normalizarRol(apo.rol || apo.perfil_principal) === 'apoderado' && !quedanActivos) {
        const tambien = await confirmAction({
          title: 'Cuenta del apoderado',
          message: `${`${apo.nombres || ''} ${apo.apellido_paterno || ''}`.trim() || apo.rut} ya no tiene deportistas activos. ¿Desactivar también su cuenta? Si dices que no, sigue pudiendo ingresar.`,
          confirmText: 'Desactivar cuenta',
          cancelText: 'Dejarla activa',
        });
        if (tambien) {
          await api.cuentasAPI.update(apo.id, cambioDeEstado('cuenta', false, hoyLocalISO(), 'Sin deportistas activos'));
          showToast({ message: 'Cuenta del apoderado desactivada.', type: 'success' });
        }
      }
      await onEstadoCambiado?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo cambiar el estado.', type: 'error' });
    } finally {
      setGuardandoEstado(false);
    }
  };

  const agregarHermano = async () => {
    const otro = jugadores.find((j) => norm(j.rut_jugador) === norm(hermanoNuevo));
    if (!otro) return;
    const grupo = normGrupoFamiliar(raw.grupo_familiar) || normGrupoFamiliar(otro.grupo_familiar) || `fam-${norm(raw.rut_jugador)}`;
    // Si el otro ya estaba en otro grupo, se trae a todo ese grupo.
    const grupoOtro = normGrupoFamiliar(otro.grupo_familiar);
    const aActualizar = [raw, otro, ...(grupoOtro && grupoOtro !== grupo ? jugadores.filter((j) => normGrupoFamiliar(j.grupo_familiar) === grupoOtro) : [])]
      .filter((j, i, arr) => arr.findIndex((x) => norm(x.rut_jugador) === norm(j.rut_jugador)) === i)
      .filter((j) => normGrupoFamiliar(j.grupo_familiar) !== grupo);
    setGuardandoHermano(true);
    try {
      for (const j of aActualizar) {
        await api.jugadoresAPI.update(j.rut_jugador, { grupo_familiar: grupo });
      }
      showToast({ message: `${otro.nombres || otro.rut_jugador} quedó como hermano/a de ${raw.nombres || raw.rut_jugador}.`, type: 'success' });
      setHermanoNuevo('');
      await onHermanosCambiados?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo guardar el hermano.', type: 'error' });
    } finally {
      setGuardandoHermano(false);
    }
  };

  const quitarHermano = async (h) => {
    const grupo = normGrupoFamiliar(h.grupo_familiar);
    if (!grupo) return;
    const confirmado = await confirmAction({
      title: 'Quitar hermano',
      message: `${h.nombres || h.rut_jugador} dejará de figurar como hermano/a marcado a mano. Si comparten apoderado, seguirán apareciendo juntos.`,
      confirmText: 'Quitar',
    });
    if (!confirmado) return;
    setGuardandoHermano(true);
    try {
      await api.jugadoresAPI.update(h.rut_jugador, { grupo_familiar: '' });
      // Un grupo de una sola ficha no sirve: se limpia también.
      const restantes = jugadores.filter((j) => norm(j.rut_jugador) !== norm(h.rut_jugador) && normGrupoFamiliar(j.grupo_familiar) === grupo);
      if (restantes.length === 1) await api.jugadoresAPI.update(restantes[0].rut_jugador, { grupo_familiar: '' });
      showToast({ message: 'Hermano quitado.', type: 'success' });
      await onHermanosCambiados?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo quitar el hermano.', type: 'error' });
    } finally {
      setGuardandoHermano(false);
    }
  };

  // Cuota mensual con las tarifas del club (misma regla que Tesorería).
  const cuotaJugador = (j, familia, cuentaFamilia) => {
    const esSocio = Boolean(cuentaFamilia?.es_socio) || familia.some((p) => p.apoderado_socio);
    const { cuotaReferencial } = calcularCuotaDeportistasFamilia({
      pupilosFamilia: familia, esSocioApoderado: esSocio, montoAcordado: Number(cuentaFamilia?.monto_mensual_override || 0),
    });
    return { monto: obtenerCuotaJugador(j, cuotaReferencial), esSocio };
  };

  const filasMeses = useMemo(() => {
    if (!persona) return [];
    if (esJugador) return construirInformeDeportistas({ jugadores: [raw], morosos, pagos });
    const filas = [];
    if (raw.es_socio) filas.push({ titulo: cuentasFamilia.some((c) => c.es_socio) ? `Cuota de socio · ${nombreDeCuenta(raw)}` : 'Cuota de socio', fila: construirInformeSocios({ cuentas: [raw], sociosMorosos, pagos })[0] });
    // Familia vinculada: la cuota de socio del otro padre/madre también se revisa aquí.
    cuentasFamilia.filter((c) => c.es_socio).forEach((c) => filas.push({ titulo: `Cuota de socio · ${nombreDeCuenta(c)}`, fila: construirInformeSocios({ cuentas: [c], sociosMorosos, pagos })[0] }));
    construirInformeDeportistas({ jugadores: pupilosConFamilia, morosos, pagos }).forEach((f) => filas.push({ titulo: `Mensualidad · ${f.nombre}`, fila: f }));
    return filas;
  }, [persona, esJugador, raw, morosos, sociosMorosos, pagos, pupilosConFamilia, cuentasFamilia]);

  const pagosPersona = useMemo(() => {
    const ruts = new Set(esJugador ? [norm(raw.rut_jugador)] : [norm(raw.rut), ...pupilosConFamilia.map((p) => norm(p.rut_jugador))]);
    const rutsCuentas = new Set(esJugador ? [] : [norm(raw.rut), ...cuentasFamilia.map((c) => norm(c.rut))]);
    return pagos
      // Pagos antiguos sin rut_jugador (solo rut_pagos) también saldan meses en la deuda: se listan.
      .filter((p) => ruts.has(norm(p.rut_jugador)) || (!p.rut_jugador && ruts.has(norm(p.rut_pagos)))
        || rutsCuentas.has(norm(p.rut_pagos)))
      .sort((a, b) => Number(b.id) - Number(a.id));
  }, [pagos, esJugador, raw, pupilosConFamilia, cuentasFamilia]);

  if (!persona) return null;

  const nombre = esJugador
    ? `${raw.nombres || ''} ${raw.apellido_paterno || ''} ${raw.apellido_materno || ''}`.replace(/\s+/g, ' ').trim()
    : `${raw.nombres || ''} ${raw.apellido_paterno || ''}`.trim();
  const rol = normalizarRol(raw.rol || raw.perfil_principal || '');
  const familia = esJugador ? [raw, ...hermanos] : pupilos;
  const cuota = esJugador ? cuotaJugador(raw, familia, apoderado) : null;
  const beca = esJugador ? obtenerPorcentajeBeca(raw) : 0;
  const chips = esJugador
    ? [
      !estaActivo(raw) ? String(raw.estado).toUpperCase() : null,
      raw.apoderado_socio || apoderado?.es_socio ? 'Hijo de socio' : null,
      raw.exento_mensualidad ? 'Exento' : (beca > 0 ? `Beca ${beca}%` : null),
      !apoderado ? 'Sin cuenta de apoderado' : null,
    ].filter(Boolean)
    : [!estaActivo(raw) ? String(raw.estado).toUpperCase() : null, ETIQUETA_ROL[rol] || rol || 'Sin rol', raw.es_socio ? 'Socio' : null, pupilos.length ? `${pupilos.length} ${pupilos.length === 1 ? 'pupilo' : 'pupilos'}` : null].filter(Boolean);

  const pestanas = [
    { id: 'datos', label: 'Datos' },
    { id: 'pagos', label: `Pagos${pagosPersona.length ? ` (${pagosPersona.length})` : ''}` },
    { id: 'vinculos', label: esJugador ? 'Apoderado y hermanos' : `Deportistas (${pupilos.length})` },
  ];

  return createPortal(
    <div className="fp-fondo" onClick={onCerrar} role="presentation">
      <div className="fp-ventana" role="dialog" aria-modal="true" aria-labelledby="fp-titulo" onClick={(e) => e.stopPropagation()}>
        <header className="fp-cabecera">
          <span className="tc-avatar" aria-hidden="true">{esJugador ? <User size={18} /> : <Users size={18} />}</span>
          <div className="fp-cabecera-texto">
            <h3 id="fp-titulo">{nombre || 'Sin nombre'}</h3>
            <p>{esJugador ? `Deportista · ${raw.rut_jugador || ''}` : `Cuenta · ${raw.rut || ''}`}</p>
            <div className="tc-perfiles">
              {chips.map((c) => <span key={c} className={`tc-perfil ${c.startsWith('Sin cuenta') || c === String(raw.estado || '').toUpperCase() ? 'alerta' : ''}`}>{c}</span>)}
            </div>
          </div>
          <button type="button" className="fp-cerrar" onClick={onCerrar} aria-label="Cerrar ficha"><X size={20} /></button>
        </header>

        <div className="segment-control fp-pestanas" role="tablist">
          {pestanas.map((p) => (
            <button key={p.id} type="button" role="tab" aria-selected={pestana === p.id} className={`segment-btn ${pestana === p.id ? 'active' : ''}`} onClick={() => setPestana(p.id)}>
              {p.label}
            </button>
          ))}
        </div>

        <div className="fp-cuerpo">
          {pestana === 'datos' && (esJugador ? (
            <div className="fp-datos">
              <Dato etiqueta="Nacimiento" valor={raw.fecha_nacimiento ? `${fecha(raw.fecha_nacimiento)}${edad(raw.fecha_nacimiento) !== null ? ` (${edad(raw.fecha_nacimiento)} años)` : ''}` : 'Sin fecha'} />
              <Dato etiqueta="Rama" valor={raw.rama} />
              <Dato etiqueta="Categoría" valor={raw.categoria} />
              <Dato etiqueta="Estado" valor={estaActivo(raw) ? 'Activo' : `${raw.estado}${raw.fecha_inicio_baja ? ` desde ${fecha(raw.fecha_inicio_baja)}` : ''}`} />
              {!estaActivo(raw) && <Dato etiqueta="Motivo de baja" valor={raw.motivo_baja} />}
              <Dato etiqueta="Ingreso" valor={fecha(raw.fecha_ingreso)} />
              <Dato etiqueta="Cobra desde" valor={raw.mes_inicio_cobro} />
              <Dato
                etiqueta="Meses personalizados"
                valor={Object.keys(raw.cuotas_por_mes || {}).length
                  ? Object.entries(raw.cuotas_por_mes).sort().map(([m, v]) => `${m.slice(5)}/${m.slice(2, 4)}: ${pesos(v)}`).join(' · ')
                  : ''}
              />
              <Dato
                etiqueta="Cuota mensual"
                valor={noDebeMensualidad(raw) ? '$0 (no paga)' : `${pesos(cuota.monto)}${Number(raw.valor_mensualidad) > 0 ? ' (cuota especial)' : cuota.esSocio ? ' (hijo de socio)' : familia.length > 1 ? ' (hermanos)' : ''}`}
              />
              <Dato etiqueta="Correo apoderado" valor={raw.correo_apoderado} />
              <Dato etiqueta="Parentesco" valor={raw.parentesco_apoderado} />
              <Dato etiqueta="Correo deportista" valor={raw.correo_jugador} />
              <Dato etiqueta="Colegio" valor={raw.colegio} />
              <Dato etiqueta="Posición" valor={raw.posicion_de_juego} />
              <Dato etiqueta="N° camiseta" valor={raw.numero_camiseta} />
              <Dato etiqueta="Previsión" valor={raw.prevision} />
              <Dato etiqueta="Emergencia" valor={[raw.nombre_emergencia, raw.parentesco_emergencia, raw.num_emergencia].filter(Boolean).join(' · ')} />
              <Dato etiqueta="Cuenta propia" valor={cuentaPropia ? 'Sí (ingresa con su RUT)' : 'No'} />
            </div>
          ) : (
            <div className="fp-datos">
              <Dato etiqueta="Perfil" valor={ETIQUETA_ROL[rol] || rol || 'Sin rol'} />
              <Dato etiqueta="Estado" valor={estaActivo(raw) ? 'Activo' : raw.estado} />
              {!estaActivo(raw) && <Dato etiqueta="Motivo de baja" valor={raw.motivo_baja} />}
              <Dato etiqueta="Correo" valor={raw.correo} />
              <Dato etiqueta="Teléfono" valor={raw.telefono ? `${raw.prefijo_tel || '+56'} ${raw.telefono}` : ''} />
              <Dato etiqueta="Dirección" valor={[raw.direccion, raw.comuna].filter(Boolean).join(', ')} />
              <Dato etiqueta="Socio" valor={raw.es_socio ? `Sí${raw.fecha_ingreso_socio ? ` · desde ${fecha(raw.fecha_ingreso_socio)}` : ''}` : 'No'} />
              <Dato etiqueta="Cuota socio fija" valor={Number(raw.monto_mensual_base) > 0 ? pesos(raw.monto_mensual_base) : ''} />
              <Dato etiqueta="Monto acordado familia" valor={Number(raw.monto_mensual_override) > 0 ? pesos(raw.monto_mensual_override) : ''} />
              <Dato etiqueta="Condiciones de pago" valor={raw.condiciones_pago} />
            </div>
          ))}

          {pestana === 'pagos' && (
            <>
              {esJugador
                ? <GrillaMeses titulo={`Mensualidad ${ANIO_INFORME}`} fila={filasMeses[0]} />
                : filasMeses.map((g) => <GrillaMeses key={g.titulo} titulo={g.titulo} fila={g.fila} />)}
              {!esJugador && filasMeses.length === 0 && <p className="tc-vacio">Esta cuenta no paga cuotas (no es socia ni tiene deportistas).</p>}
              <h4 className="fp-subtitulo">Historial de pagos</h4>
              <TablaPagos
                pagos={pagosPersona}
                puedeBorrar={puedeBorrarPagos}
                onBorrar={async (p) => {
                  const confirmado = await confirmAction({
                    title: 'Borrar pago',
                    message: `Se borrará el pago de ${p.meses_correspondientes || 'sin mes'} (${p.concepto_pago || 'Mensualidad'}, $${Math.round(Number(p.monto_total_pagado) || 0).toLocaleString('es-CL')}). Esta acción no se puede deshacer y queda registrada en la auditoría.`,
                    confirmText: 'Borrar pago',
                  });
                  if (!confirmado) return;
                  try {
                    await api.pagosMensualidadesAPI.eliminar(p.id);
                    showToast({ message: 'Pago borrado.', type: 'success' });
                    await onPagosCambiados?.();
                  } catch (error) {
                    showToast({ message: error.message || 'No se pudo borrar el pago.', type: 'error' });
                  }
                }}
              />
            </>
          )}

          {pestana === 'vinculos' && (esJugador ? (
            <div className="fp-vinculos">
              <h4 className="fp-subtitulo">Apoderado</h4>
              {apoderado ? (
                <button type="button" className="fp-vinculo" onClick={() => onAbrir({ tipo: 'cuenta', raw: apoderado })}>
                  <Users size={15} /> {`${apoderado.nombres || ''} ${apoderado.apellido_paterno || ''}`.trim()} · {apoderado.rut}{apoderado.es_socio ? ' · socio' : ''}
                </button>
              ) : (
                <p className="fp-ayuda">Sin cuenta de apoderado vinculada{raw.correo_apoderado ? ` (correo registrado: ${raw.correo_apoderado})` : ''}. Vincúlala con “Asignar apoderado” o “Modificar”.</p>
              )}
              <h4 className="fp-subtitulo">Hermanos</h4>
              {hermanos.length ? hermanos.map((h) => (
                <div key={h.rut_jugador} className="fp-hermano">
                  <button type="button" className="fp-vinculo" onClick={() => onAbrir({ tipo: 'jugador', raw: h })}>
                    <User size={15} /> {`${h.nombres || ''} ${h.apellido_paterno || ''}`.trim()} · {h.categoria || ''}
                  </button>
                  {puedeEditarHermanos && normGrupoFamiliar(h.grupo_familiar) && normGrupoFamiliar(h.grupo_familiar) === normGrupoFamiliar(raw.grupo_familiar) && (
                    <button type="button" className="btn-secondary tc-btn" disabled={guardandoHermano} onClick={() => quitarHermano(h)} aria-label={`Quitar a ${h.nombres || h.rut_jugador} como hermano`}>
                      <X size={13} /> Quitar
                    </button>
                  )}
                </div>
              )) : <p className="fp-ayuda">Sin hermanos vinculados.</p>}
              {puedeEditarHermanos && (
                <div className="fp-agregar-hermano">
                  <label htmlFor="fp-hermano-nuevo">Agregar hermano/a (aunque aún no tenga apoderado)</label>
                  <div className="fp-agregar-hermano-fila">
                    <select id="fp-hermano-nuevo" className="form-input" value={hermanoNuevo} onChange={(e) => setHermanoNuevo(e.target.value)}>
                      <option value="">Elegir deportista…</option>
                      {candidatosHermano.map(({ j, etiqueta }) => (
                        <option key={j.rut_jugador} value={j.rut_jugador}>{etiqueta} · {j.categoria || 'sin categoría'}</option>
                      ))}
                    </select>
                    <button type="button" className="btn-electric tc-btn" disabled={!hermanoNuevo || guardandoHermano} onClick={agregarHermano}>
                      <Plus size={14} /> {guardandoHermano ? 'Guardando…' : 'Agregar'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="fp-vinculos">
              {pupilos.length ? pupilos.map((p) => (
                <button key={p.rut_jugador} type="button" className="fp-vinculo" onClick={() => onAbrir({ tipo: 'jugador', raw: p })}>
                  <User size={15} /> {`${p.nombres || ''} ${p.apellido_paterno || ''}`.trim()} · {p.rut_jugador} · {[p.rama, p.categoria].filter(Boolean).join(' ')}
                </button>
              )) : <p className="fp-ayuda">Esta cuenta no tiene deportistas vinculados.</p>}
              <h4 className="fp-subtitulo">Familia vinculada</h4>
              {cuentasFamilia.length ? cuentasFamilia.map((c) => (
                <div key={c.rut} className="fp-hermano">
                  <button type="button" className="fp-vinculo" onClick={() => onAbrir({ tipo: 'cuenta', raw: c })}>
                    <Users size={15} /> {nombreDeCuenta(c)} · {c.rut}{c.es_socio ? ' · Socio/a' : ''}
                  </button>
                  {puedeEditarHermanos && (
                    <button type="button" className="btn-secondary tc-btn" disabled={guardandoFamilia} onClick={() => desvincularFamilia(c)} aria-label={`Desvincular a ${nombreDeCuenta(c)} de la familia`}>
                      <X size={13} /> Quitar
                    </button>
                  )}
                </div>
              )) : <p className="fp-ayuda">Sin otra cuenta vinculada.</p>}
              {puedeEditarHermanos && (
                <div className="fp-agregar-hermano">
                  <label htmlFor="fp-familia-nueva">Vincular con otra cuenta de la familia (ej. el otro padre o madre)</label>
                  <div className="fp-agregar-hermano-fila">
                    <select id="fp-familia-nueva" className="form-input" value={cuentaFamiliaNueva} onChange={(e) => setCuentaFamiliaNueva(e.target.value)}>
                      <option value="">Elegir cuenta…</option>
                      {candidatosFamilia.map(({ c, etiqueta }) => (
                        <option key={c.rut} value={c.rut}>{etiqueta} · {c.rut}</option>
                      ))}
                    </select>
                    <button type="button" className="btn-electric tc-btn" disabled={!cuentaFamiliaNueva || guardandoFamilia} onClick={vincularFamilia}>
                      <Plus size={14} /> {guardandoFamilia ? 'Guardando…' : 'Vincular'}
                    </button>
                  </div>
                  <small className="fp-ayuda">Ambas cuentas ven y pagan a los deportistas de la otra, Tesorería las muestra en una sola fila y los deportistas quedan como hermanos.</small>
                </div>
              )}
            </div>
          ))}
        </div>

        <footer className="fp-pie">
          {puedeRegistrarPago && (esJugador || raw.es_socio) && (
            <button
              type="button"
              className="btn-secondary tc-btn"
              onClick={() => onRegistrarPago(esJugador ? { modoPago: 'deportista', rut: raw.rut_jugador } : { modoPago: 'socio', rut: raw.rut })}
            >
              <Plus size={13} /> Registrar pago
            </button>
          )}
          {puedeCambiarEstado && (
            <button type="button" className="btn-secondary tc-btn" disabled={guardandoEstado} onClick={cambiarEstado}>
              {guardandoEstado ? 'Guardando…' : (estaActivo(raw) ? 'Desactivar' : 'Reactivar')}
            </button>
          )}
          <button type="button" className="btn-electric tc-btn" onClick={() => onEditar({ ...persona, raw })}>
            <Pencil size={13} /> Editar ficha
          </button>
        </footer>
      </div>
    </div>,
    document.body
  );
}
