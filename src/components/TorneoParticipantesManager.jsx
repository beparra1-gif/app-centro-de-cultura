import { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, Trash2 } from 'lucide-react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import { confirmAction } from '../utils/confirmDialog';
import { leerHojasXlsx } from '../utils/leerXlsx';
import { CAMPOS_QUINTETO, leerParticipantesDesdeHojas } from '../utils/torneoFixture';

// Planillas de deportistas y staff (una hoja por categoría) que habilitan el
// ingreso con club + RUT, y el resultado de la votación del quinteto ideal.
export default function TorneoParticipantesManager({ torneo, onCambio }) {
  const idTorneo = torneo.id_torneo;
  const [lista, setLista] = useState([]);
  const [importacion, setImportacion] = useState(null);
  const [reemplazar, setReemplazar] = useState(false);
  const [importando, setImportando] = useState(false);
  const [votacion, setVotacion] = useState(null);

  const cargar = () => Promise.all([
    api.torneosAPI.participantes.getAll(idTorneo).then(setLista),
    api.torneosAPI.resultadosVotacion(idTorneo).then(setVotacion),
  ]).catch((e) => showToast({ message: e.message, type: 'error' }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { cargar(); }, [idTorneo]);

  const leerArchivo = async (archivo) => {
    if (!archivo) return;
    try {
      setImportacion({ nombre: archivo.name, ...leerParticipantesDesdeHojas(await leerHojasXlsx(await archivo.arrayBuffer())) });
    } catch (e) {
      showToast({ message: e.message || 'No se pudo leer el Excel.', type: 'error' });
    }
  };

  const importar = async () => {
    setImportando(true);
    try {
      const r = await api.torneosAPI.participantes.importar(idTorneo, importacion.filas, reemplazar);
      showToast({ message: `Planilla cargada: ${r.importados} personas.${r.errores?.length ? ` ${r.errores.length} con error.` : ''}`, type: r.errores?.length ? 'warning' : 'success' });
      setImportacion(r.errores?.length ? { nombre: importacion.nombre, filas: [], errores: r.errores } : null);
      await cargar();
      onCambio?.();
    } catch (e) {
      showToast({ message: e.message, type: 'error' });
    } finally {
      setImportando(false);
    }
  };

  const quitar = async (p) => {
    if (!(await confirmAction({ title: 'Quitar participante', message: `¿Quitar a ${p.nombre} (${p.nombre_equipo} ${p.categoria})? Ya no podrá entrar con su RUT.`, confirmText: 'Quitar', danger: true }))) return;
    try {
      await api.torneosAPI.participantes.remove(idTorneo, p.id);
      cargar();
    } catch (e) {
      showToast({ message: e.message, type: 'error' });
    }
  };

  const publicar = async (valor) => {
    try {
      await api.torneosAPI.update(idTorneo, { quinteto_publicado: valor });
      showToast({ message: valor ? 'Quinteto publicado en el muro. La votación quedó cerrada.' : 'Quinteto oculto: la votación vuelve a estar abierta.', type: 'success' });
      onCambio?.();
    } catch (e) {
      showToast({ message: e.message, type: 'error' });
    }
  };

  const votosTxt = (n) => `${n} voto${n === 1 ? '' : 's'}`;
  const grupos = lista.reduce((acc, p) => {
    const k = `${p.categoria || 'Sin categoría'} · ${p.nombre_equipo}`;
    (acc[k] ||= []).push(p);
    return acc;
  }, {});

  return (
    <div>
      <h4 style={{ marginTop: 0 }}>Deportistas y staff</h4>
      <p className="text-caption">Quien esté en la planilla entra al torneo eligiendo su club y escribiendo su RUT. El staff puede además editar la planilla de su equipo y votar el quinteto ideal.</p>
      <a className="btn-secondary" href="/plantillas/plantilla-participantes-torneo.xlsx" download style={{ display: 'inline-flex', gap: '6px', alignItems: 'center', textDecoration: 'none' }}>
        <Download size={16} /> Descargar plantilla Excel
      </a>
      <label className="btn-secondary mt-10" style={{ display: 'inline-flex', gap: '6px', alignItems: 'center', marginLeft: '8px', cursor: 'pointer' }}>
        <FileSpreadsheet size={16} /> Subir planilla
        <input type="file" accept=".xlsx" hidden onChange={(e) => { leerArchivo(e.target.files?.[0]); e.target.value = ''; }} />
      </label>

      {importacion && (
        <div className="card mt-10" style={{ borderRadius: 'var(--radius-md)' }}>
          <p style={{ margin: 0 }}><strong>{importacion.nombre}</strong>: {importacion.filas.length} personas listas para cargar.</p>
          {importacion.errores.length > 0 && (
            <ul className="text-caption" style={{ color: 'var(--rojo-error, #b91c1c)', margin: '6px 0', paddingLeft: '18px' }}>
              {importacion.errores.slice(0, 20).map((e) => <li key={e}>{e}</li>)}
              {importacion.errores.length > 20 && <li>… y {importacion.errores.length - 20} más</li>}
            </ul>
          )}
          {importacion.filas.length > 0 && (
            <>
              <label style={{ display: 'flex', gap: '8px', alignItems: 'center', margin: '8px 0' }}>
                <input type="checkbox" checked={reemplazar} onChange={(e) => setReemplazar(e.target.checked)} />
                Reemplazar toda la planilla actual (si no, se agregan y actualizan por RUT)
              </label>
              <button type="button" className="btn-electric" disabled={importando} onClick={importar}>{importando ? 'Cargando…' : 'Cargar planilla'}</button>
            </>
          )}
          <button type="button" className="btn-secondary" style={{ marginLeft: '8px' }} onClick={() => setImportacion(null)}>Cerrar</button>
        </div>
      )}

      {Object.keys(grupos).length === 0
        ? <p className="text-muted mt-10">Aún no hay planillas cargadas.</p>
        : Object.entries(grupos).map(([titulo, personas]) => (
          <details key={titulo} className="tm-grupo mt-10">
            <summary style={{ cursor: 'pointer', fontWeight: 800 }}>
              {titulo} · {personas.filter((p) => p.tipo === 'jugador').length} jugadoras, {personas.filter((p) => p.tipo === 'staff').length} staff
            </summary>
            {personas.map((p) => (
              <div key={p.id} className="tm-persona">
                <span className="tm-persona-num">{p.tipo === 'staff' ? '★' : (p.numero || '–')}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <strong>{p.nombre}</strong>
                  <span className="text-caption" style={{ display: 'block' }}>{p.rut} · {p.tipo === 'staff' ? (p.cargo || 'Staff') : (p.posicion || 'Jugadora')}</span>
                </span>
                <button type="button" className="btn-secondary" style={{ padding: '6px 8px' }} aria-label={`Quitar a ${p.nombre}`} onClick={() => quitar(p)}><Trash2 size={16} /></button>
              </div>
            ))}
          </details>
        ))}

      <h4 style={{ marginTop: '24px' }}>Quinteto ideal y MVP</h4>
      <p className="text-caption">Vota el staff de cada equipo, solo por jugadoras de otros equipos de su categoría. Al publicar, el resultado aparece en Posiciones y la votación se cierra.</p>
      {votacion && Object.keys(votacion).length === 0 && <p className="text-muted">Todavía no hay votos.</p>}
      {votacion && Object.entries(votacion).map(([cat, r]) => (
        <section key={cat} className="tm-grupo">
          <h4 className="tm-grupo-titulo">{cat} · {r.votantes} voto{r.votantes === 1 ? '' : 's'}</h4>
          {CAMPOS_QUINTETO.map(([c, etiqueta]) => (
            <p key={c} style={{ margin: '2px 0' }}>
              <strong>{etiqueta}:</strong> {r.quinteto[c] ? `${r.quinteto[c].nombre} (${r.quinteto[c].nombre_equipo}) · ${votosTxt(r.quinteto[c].votos)}` : '—'}
            </p>
          ))}
          <p style={{ margin: '2px 0' }}><strong>MVP:</strong> {r.mvp ? `${r.mvp.nombre} (${r.mvp.nombre_equipo}) · ${votosTxt(r.mvp.votos)}` : '—'}</p>
        </section>
      ))}
      <label style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '10px', fontWeight: 700 }}>
        <input type="checkbox" checked={Boolean(torneo.quinteto_publicado)} onChange={(e) => publicar(e.target.checked)} />
        Publicar quinteto ideal y MVP en el muro
      </label>
    </div>
  );
}
