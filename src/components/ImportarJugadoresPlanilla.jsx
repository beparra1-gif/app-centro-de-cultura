import { useState } from 'react';
import { Download, RefreshCcw, Upload, UserPlus } from 'lucide-react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import { confirmAction } from '../utils/confirmDialog';
import { RAMAS_DISPONIBLES } from '../utils/categoriasDeportivas';
import { leerPrimeraHojaXlsx } from '../utils/leerXlsx';

const COLUMNAS_PLANTILLA = ['Nombre jugador', 'RUT jugador', 'Fecha nacimiento', 'Nombre apoderado', 'RUT apoderado', 'Correo apoderado'];

// Plantilla CSV con ";" (Excel en español la abre en columnas); solo encabezados.
const descargarPlantilla = () => {
  const csv = `\uFEFF${COLUMNAS_PLANTILLA.join(';')}\n`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: 'plantilla-carga-deportistas.csv' });
  a.click();
  URL.revokeObjectURL(url);
};

// .xlsx o .csv → filas separadas por tabulador (lo mismo que pegar desde Excel).
const leerArchivo = async (file) => {
  if (/\.xlsx$/i.test(file.name)) return (await leerPrimeraHojaXlsx(await file.arrayBuffer())).map((f) => f.join('\t')).join('\n');
  const lineas = (await file.text()).replace(/^\uFEFF/, '').split(/\r?\n/);
  const sep = lineas[0].includes(';') ? ';' : ',';
  return lineas.map((l) => l.split(sep).map((c) => c.replace(/^"|"$/g, '').trim()).join('\t')).join('\n');
};

// Usuarios y Cuentas → Vincular apoderados (solo super admin): pega las filas
// copiadas de la planilla "Datos jugadores" (Nombre, RUT, Nacimiento,
// Ingreso, Nombre apoderado, RUT apoderado). Revisar muestra el plan; nada
// cambia hasta "Aplicar". Ver backend/lib/importarJugadoresPlanilla.js.

function Lista({ titulo, items, render, abierta = false }) {
  if (!items?.length) return null;
  return (
    <details className="ip-lista" open={abierta}>
      <summary>{titulo} ({items.length})</summary>
      <ul>{items.map((it, i) => <li key={i}>{render(it)}</li>)}</ul>
    </details>
  );
}

const fecha = (iso) => (iso ? iso.split('-').reverse().join('-') : '—');
const avisos = (a) => (a?.length ? <> · <span className="ip-error">{a.join('; ')}</span></> : null);

export default function ImportarJugadoresPlanilla({ onAplicado }) {
  const [abierto, setAbierto] = useState(false);
  const [texto, setTexto] = useState('');
  const [rama, setRama] = useState('');
  const [plan, setPlan] = useState(null);
  const [cargando, setCargando] = useState(false);

  const cargarArchivo = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      setTexto(await leerArchivo(file));
      setPlan(null);
      showToast({ message: `Archivo "${file.name}" cargado. Revisa antes de aplicar.`, type: 'success' });
    } catch (error) {
      showToast({ message: error.message || 'No se pudo leer el archivo.', type: 'error' });
    }
  };

  const revisar = async () => {
    if (!texto.trim()) { showToast({ message: 'Pega las filas de la planilla.', type: 'error' }); return; }
    setCargando(true);
    setPlan(null);
    try {
      setPlan(await api.jugadoresAPI.importarPlanilla({ texto, rama: rama || null }));
    } catch (error) {
      showToast({ message: error.message || 'No se pudieron revisar las filas.', type: 'error' });
    } finally {
      setCargando(false);
    }
  };

  const aplicar = async () => {
    const r = plan.resumen;
    const confirmado = await confirmAction({
      title: 'Importar deportistas',
      message: `Se crearán ${r.crear} fichas de deportistas, se completarán ${r.completar} fichas existentes (solo datos vacíos) y se crearán ${r.crearApoderados} cuentas de apoderado (sin clave: activan con el código del club)${r.completarCorreos ? ` y se agregará el correo a ${r.completarCorreos} cuentas que no lo tenían` : ''}. ¿Continuar?`,
      confirmText: 'Aplicar',
    });
    if (!confirmado) return;
    setCargando(true);
    try {
      const res = await api.jugadoresAPI.importarPlanilla({ texto, rama: rama || null, aplicar: true, resumen: r });
      showToast({ message: `Listo: ${res.creados} deportistas creados, ${res.completados} completados y ${res.apoderadosCreados} apoderados creados.`, type: 'success' });
      setPlan(null);
      setTexto('');
      await onAplicado?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo aplicar la importación.', type: 'error' });
    } finally {
      setCargando(false);
    }
  };

  const r = plan?.resumen;
  const hayCambios = r && r.crear + r.completar + r.crearApoderados + (r.completarCorreos || 0) > 0;

  return (
    <section className="ip-card">
      <button type="button" className="ip-toggle" onClick={() => setAbierto((v) => !v)} aria-expanded={abierto}>
        <UserPlus size={18} color="var(--azul-electrico)" />
        <span>
          <strong>Carga masiva de deportistas y apoderados</strong>
          <small>Sube un Excel o pega filas: crea los deportistas que falten y los vincula con su apoderado (uno por RUT, aunque tenga varios hijos).</small>
        </span>
      </button>

      {abierto && (
        <div className="ip-cuerpo">
          <p className="ip-ayuda">Columnas: <b>{COLUMNAS_PLANTILLA.join(' · ')}</b>. También sirve la planilla del formulario (Nombre, RUT, Nacimiento, Ingreso, Nombre apoderado, RUT apoderado).</p>
          <div className="ip-fila-url" style={{ marginBottom: 8 }}>
            <button type="button" className="btn-secondary tc-btn" onClick={descargarPlantilla}><Download size={13} /> Descargar plantilla</button>
            <label className="btn-secondary tc-btn" style={{ cursor: 'pointer' }}>
              <Upload size={13} /> Subir Excel o CSV
              <input type="file" accept=".xlsx,.csv" onChange={cargarArchivo} style={{ display: 'none' }} aria-label="Subir planilla de deportistas" />
            </label>
          </div>
          <label htmlFor="ijp-texto" className="ip-label">Filas de la planilla (o pégalas desde Excel / Google Sheets)</label>
          <textarea id="ijp-texto" className="form-input" rows={6} value={texto} onChange={(e) => { setTexto(e.target.value); setPlan(null); }} placeholder="Selecciona las celdas en Excel o Google Sheets, copia y pega aquí" />
          <div className="ip-fila-url" style={{ marginTop: 8 }}>
            <select aria-label="Rama de los deportistas nuevos" className="form-input" value={rama} onChange={(e) => { setRama(e.target.value); setPlan(null); }}>
              <option value="">Rama de los nuevos: sin rama</option>
              {RAMAS_DISPONIBLES.map((x) => <option key={x} value={x}>Rama de los nuevos: {x}</option>)}
            </select>
            <button type="button" className="btn-secondary tc-btn" onClick={revisar} disabled={cargando}>
              <RefreshCcw size={13} /> {cargando && !plan ? 'Revisando…' : 'Revisar'}
            </button>
          </div>
          <p className="ip-ayuda">Los deportistas que ya existen no se sobrescriben: solo se completan fecha de nacimiento, fecha de ingreso y apoderado si están vacíos. La categoría de los nuevos se calcula por edad.</p>

          {r && (
            <>
              <div className="ip-resumen">
                <div><span>Deportistas nuevos</span><strong>{r.crear}</strong></div>
                <div><span>Fichas a completar</span><strong>{r.completar}</strong></div>
                <div><span>Ya estaban</span><strong>{r.yaEstaban}</strong></div>
                <div><span>Apoderados</span><strong>{r.apoderados}</strong></div>
                <div><span>Apoderados nuevos</span><strong>{r.crearApoderados}</strong></div>
                {r.completarCorreos > 0 && <div><span>Correos a completar</span><strong>{r.completarCorreos}</strong></div>}
                <div><span>Omitidos</span><strong>{r.omitidos}</strong></div>
              </div>

              <Lista
                titulo="Deportistas que se crean"
                items={plan.crear}
                abierta
                render={(c) => <><b>{c.nombre}</b> · {c.ficha.rut_jugador} · nac. {fecha(c.ficha.fecha_nacimiento)} · ingreso {fecha(c.ficha.fecha_ingreso)} · {[c.ficha.rama, c.ficha.categoria].filter(Boolean).join(' ') || 'sin categoría'} · apoderado: {c.apoderado || 'ninguno'}{avisos(c.avisos)}</>}
              />
              <Lista
                titulo="Fichas que se completan"
                items={plan.completar}
                render={(f) => <><b>{f.nombre}</b> · {f.rut} — {Object.keys(f.cambios).filter((k) => k !== 'correo_apoderado').map((k) => k.replace('_', ' ')).join(', ')}{avisos(f.avisos)}</>}
              />
              <Lista
                titulo="Apoderados (uno por RUT)"
                items={plan.apoderados}
                abierta
                render={(a) => <><b>{a.nombre}</b> · {a.rut}{a.correo ? ` · ${a.correo}` : ''} · {a.existe ? (a.completarCorreo ? 'cuenta existente (se agrega correo)' : 'cuenta existente') : 'cuenta nueva'} · {a.hijos.length > 1 ? `${a.hijos.length} hijos` : '1 hijo'}{a.variantes.length > 1 ? ` · escrito como: ${a.variantes.join(' / ')}` : ''}</>}
              />
              <Lista
                titulo="Apoderado distinto al registrado (no se cambia)"
                items={plan.conflictos}
                abierta
                render={(c) => <><b>{c.nombre}</b> · {c.rut} — registrado {c.actual}, planilla {c.planilla}</>}
              />
              <Lista titulo="Ya estaban completos" items={plan.yaEstaban} render={(y) => <><b>{y.nombre}</b> · {y.rut}{avisos(y.avisos)}</>} />
              <Lista titulo="Omitidos" items={plan.omitidos} abierta render={(o) => <>Fila {o.fila} · <b>{o.nombre || o.rut}</b> — {o.motivo}</>} />

              <button type="button" className="btn-electric ip-aplicar" onClick={aplicar} disabled={cargando || !hayCambios}>
                {cargando ? 'Aplicando…' : hayCambios ? 'Aplicar' : 'No hay cambios que aplicar'}
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
