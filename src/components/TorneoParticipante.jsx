import { useEffect, useState } from 'react';
import { Trash2, UserPlus } from 'lucide-react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import { confirmAction } from '../utils/confirmDialog';
import { CAMPOS_QUINTETO, ETIQUETA_POSICION } from '../utils/torneoFixture';


const FILA_VACIA = { tipo: 'jugador', rut: '', nombre: '', numero: '', posicion: '', cargo: '' };

// Planilla de los equipos de quien entró con su RUT. El staff agrega, corrige
// y quita; la deportista solo mira su plantel (sin RUT).
export function MiEquipoTorneo({ idTorneo, sesion }) {
  const conSesion = api.torneosAPI.conSesion(sesion.token);
  const [filas, setFilas] = useState(null);
  const [form, setForm] = useState(null);
  const staffDe = new Set(sesion.participaciones.filter((p) => p.tipo === 'staff').map((p) => p.id_equipo));
  const equipos = [...new Map(sesion.participaciones.map((p) => [p.id_equipo, p])).values()];

  const cargar = () => conSesion.miEquipo(idTorneo).then(setFilas).catch((e) => showToast({ message: e.message, type: 'error' }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { cargar(); }, [idTorneo, sesion.token]);

  const guardar = async (event) => {
    event.preventDefault();
    try {
      await conSesion.guardarEnMiEquipo(idTorneo, form.id_equipo, form);
      showToast({ message: 'Planilla actualizada.', type: 'success' });
      setForm(null);
      cargar();
    } catch (e) {
      showToast({ message: e.message, type: 'error' });
    }
  };

  const quitar = async (f) => {
    if (!(await confirmAction({ title: 'Quitar de la planilla', message: `¿Quitar a ${f.nombre} de la planilla?`, confirmText: 'Quitar', danger: true }))) return;
    try {
      await conSesion.quitarDeMiEquipo(idTorneo, f.id_equipo, f.id);
      cargar();
    } catch (e) {
      showToast({ message: e.message, type: 'error' });
    }
  };

  if (!filas) return <p className="text-muted text-center">Cargando planilla...</p>;
  return equipos.map((eq) => {
    const esStaff = staffDe.has(eq.id_equipo);
    const delEquipo = filas.filter((f) => f.id_equipo === eq.id_equipo);
    const editando = form && form.id_equipo === eq.id_equipo;
    return (
      <section key={eq.id_equipo} className="tm-grupo">
        <h4 className="tm-grupo-titulo">{eq.nombre_equipo} · {eq.categoria}</h4>
        {delEquipo.map((f) => (
          <div key={f.id} className="tm-persona">
            <span className="tm-persona-num">{f.tipo === 'staff' ? '★' : (f.numero || '–')}</span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <strong>{f.nombre}</strong>
              <span className="text-caption" style={{ display: 'block' }}>
                {f.tipo === 'staff' ? (f.cargo || 'Staff') : (ETIQUETA_POSICION[f.posicion] || 'Jugadora')}
              </span>
            </span>
            {esStaff && (
              <>
                <button type="button" className="btn-secondary" style={{ padding: '6px 10px' }} onClick={() => setForm({ ...FILA_VACIA, ...f, numero: f.numero || '', posicion: f.posicion || '', cargo: f.cargo || '' })}>Editar</button>
                {f.rut && f.rut !== sesion.participaciones[0]?.rut && (
                  <button type="button" className="btn-secondary" style={{ padding: '6px 8px' }} aria-label={`Quitar a ${f.nombre}`} onClick={() => quitar(f)}><Trash2 size={16} /></button>
                )}
              </>
            )}
          </div>
        ))}
        {esStaff && !editando && (
          <button type="button" className="btn-secondary mt-10" onClick={() => setForm({ ...FILA_VACIA, id_equipo: eq.id_equipo })}>
            <UserPlus size={16} /> Agregar a la planilla
          </button>
        )}
        {editando && (
          <form onSubmit={guardar} className="tm-form-persona">
            <select className="form-input" aria-label="Tipo" value={form.tipo} onChange={(e) => setForm({ ...form, tipo: e.target.value })}>
              <option value="jugador">Jugadora</option>
              <option value="staff">Staff</option>
            </select>
            <input className="form-input" placeholder="RUT" aria-label="RUT" value={form.rut} onChange={(e) => setForm({ ...form, rut: e.target.value })} required disabled={Boolean(form.id)} />
            <input className="form-input" placeholder="Nombre completo" aria-label="Nombre completo" value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} required />
            {form.tipo === 'jugador' ? (
              <>
                <input className="form-input" placeholder="N° camiseta" aria-label="N° camiseta" inputMode="numeric" value={form.numero} onChange={(e) => setForm({ ...form, numero: e.target.value })} />
                <select className="form-input" aria-label="Posición" value={form.posicion} onChange={(e) => setForm({ ...form, posicion: e.target.value })}>
                  <option value="">Posición (opcional)</option>
                  {CAMPOS_QUINTETO.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                </select>
              </>
            ) : (
              <input className="form-input" placeholder="Cargo (ej. Entrenadora)" aria-label="Cargo" value={form.cargo} onChange={(e) => setForm({ ...form, cargo: e.target.value })} />
            )}
            <div style={{ display: 'flex', gap: '8px' }}>
              <button type="submit" className="btn-electric" style={{ flex: 1 }}>Guardar</button>
              <button type="button" className="btn-secondary" onClick={() => setForm(null)}>Cancelar</button>
            </div>
          </form>
        )}
      </section>
    );
  });
}

// Papeleta del quinteto ideal + MVP: solo staff, solo jugadoras de otros equipos.
export function VotarQuintetoTorneo({ idTorneo, sesion, cerrado }) {
  const conSesion = api.torneosAPI.conSesion(sesion.token);
  const [papeletas, setPapeletas] = useState(null);

  useEffect(() => {
    conSesion.votacion(idTorneo)
      .then((lista) => setPapeletas(lista.map((p) => ({ ...p, votos: { ...p.votos } }))))
      .catch((e) => showToast({ message: e.message, type: 'error' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idTorneo, sesion.token]);

  const elegir = (categoria, campo, id) => setPapeletas((ps) => ps.map((p) => (
    p.categoria === categoria ? { ...p, votos: { ...p.votos, [campo]: id ? Number(id) : null } } : p
  )));

  const enviar = async (p) => {
    try {
      await conSesion.votar(idTorneo, p.categoria, p.votos);
      showToast({ message: `Voto ${p.categoria} guardado. Puedes cambiarlo hasta que se publique.`, type: 'success' });
    } catch (e) {
      showToast({ message: e.message, type: 'error' });
    }
  };

  if (!papeletas) return <p className="text-muted text-center">Cargando votación...</p>;
  if (cerrado) return <p className="text-muted text-center">La votación cerró: mira el quinteto ideal en Posiciones.</p>;
  return (
    <>
      <p className="text-caption">Elige una jugadora por posición y la MVP. No puedes votar por tu propio equipo ni repetir jugadora.</p>
      {papeletas.map((p) => {
        const usados = CAMPOS_QUINTETO.map(([c]) => p.votos[c]).filter(Boolean);
        return (
          <section key={p.categoria} className="tm-grupo">
            <h4 className="tm-grupo-titulo">Quinteto ideal {p.categoria}</h4>
            {p.elegibles.length === 0 && <p className="text-muted">Aún no hay planillas de otros equipos en {p.categoria}.</p>}
            {p.elegibles.length > 0 && [...CAMPOS_QUINTETO, ['mvp', 'MVP del torneo']].map(([campo, etiqueta]) => (
              <label key={campo} className="tm-voto">
                <span>{etiqueta}</span>
                <select className="form-input" value={p.votos[campo] || ''} onChange={(e) => elegir(p.categoria, campo, e.target.value)}>
                  <option value="">Sin voto</option>
                  {p.elegibles.map((j) => (
                    <option key={j.id} value={j.id} disabled={campo !== 'mvp' && usados.includes(j.id) && p.votos[campo] !== j.id}>
                      {j.numero ? `#${j.numero} ` : ''}{j.nombre} · {j.nombre_equipo}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            {p.elegibles.length > 0 && <button type="button" className="btn-electric mt-10" onClick={() => enviar(p)}>Guardar voto {p.categoria}</button>}
          </section>
        );
      })}
    </>
  );
}
