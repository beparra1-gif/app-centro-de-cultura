import { useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import * as api from '../api/client';
import LogoAvatar from './LogoAvatar';
import { showToast } from '../utils/toast';
import { resolverMarcador } from '../utils/marcadorCuartos';

const SIN_MARCO = { border: 'none', background: 'transparent', boxShadow: 'none' };
const aTexto = (n) => (n === null || n === undefined ? '' : String(n));
const etiqueta = (i) => (i < 4 ? `cuarto ${i + 1}` : `alargue ${i - 3}`);

// Ventana solo para el marcador: totales y cuartos. Lo demás del partido
// (hora, sede, afiche…) se cambia con "Editar partido".
export default function CargarResultadoModal({ partido, onCerrar, onGuardado }) {
  const pendiente = partido.estado_juego === 'pendiente';
  const cargados = (Array.isArray(partido.cuartos) ? partido.cuartos : []).map((q) => ({ l: aTexto(q.l), v: aTexto(q.v) }));
  const [cuartos, setCuartos] = useState([...cargados, ...Array.from({ length: 4 }, () => ({ l: '', v: '' }))].slice(0, Math.max(4, cargados.length)));
  const [pts, setPts] = useState({ l: pendiente ? '' : aTexto(partido.pts_local), v: pendiente ? '' : aTexto(partido.pts_visitante) });
  const [guardando, setGuardando] = useState(false);
  const local = partido.equipo_local || 'Local';
  const visita = partido.equipo_visitante || 'Visita';

  const guardar = async (e) => {
    e.preventDefault();
    const marcador = resolverMarcador({ cuartos, ptsLocal: pts.l, ptsVisitante: pts.v });
    if (marcador.error) { showToast({ message: marcador.error, type: 'error' }); return; }
    setGuardando(true);
    try {
      await api.partidosLiveAPI.update(partido.id_partido || partido.id, { ...marcador, estado_juego: 'finalizado' });
      showToast({ message: `Resultado ${pendiente ? 'cargado' : 'actualizado'}: ${local} ${marcador.pts_local} – ${marcador.pts_visitante} ${visita}.`, type: 'success' });
      await onGuardado?.();
      onCerrar();
    } catch (error) {
      showToast({ message: `No se pudo guardar el resultado: ${error.message}`, type: 'error' });
    } finally {
      setGuardando(false);
    }
  };

  return createPortal(
    <div className="fp-fondo" onClick={onCerrar} role="presentation">
      <form className="fp-ventana cr-ventana" role="dialog" aria-modal="true" aria-labelledby="cr-titulo" onClick={(e) => e.stopPropagation()} onSubmit={guardar}>
        <header className="fp-cabecera">
          <div className="fp-cabecera-texto">
            <h3 id="cr-titulo">{pendiente ? 'Cargar resultado' : 'Actualizar resultado'}</h3>
            <p>{[partido.torneo_nombre, partido.rama, partido.categoria].filter(Boolean).join(' · ')}</p>
          </div>
          <button type="button" className="fp-cerrar" onClick={onCerrar} aria-label="Cerrar"><X size={20} /></button>
        </header>
        <div className="fp-cuerpo">
          <div className="cr-marcador">
            {[['l', local, partido.logo_local_url], ['v', visita, partido.logo_visitante_url]].map(([lado, nombre, logo], i) => (
              <div key={lado} className="cr-equipo">
                {i === 1 && <span className="cr-separador" aria-hidden="true">:</span>}
                <LogoAvatar nombre={nombre} logoUrl={logo} size={64} borderRadius="12px" objectFit="contain" style={logo ? SIN_MARCO : undefined} />
                <label htmlFor={`cr-pts-${lado}`}>{nombre}</label>
                <input id={`cr-pts-${lado}`} type="number" min="0" inputMode="numeric" className="form-input" placeholder="Total" value={pts[lado]} onChange={(e) => setPts((p) => ({ ...p, [lado]: e.target.value }))} />
              </div>
            ))}
          </div>
          <fieldset className="rf-cuartos">
            <legend>Puntos por cuarto (opcional)</legend>
            <table>
              <thead><tr><th aria-label="Equipo" />{cuartos.map((_, i) => <th key={i} scope="col">{i < 4 ? `Q${i + 1}` : `T${i - 3}`}</th>)}</tr></thead>
              <tbody>
                {[['l', local], ['v', visita]].map(([lado, nombre]) => (
                  <tr key={lado}>
                    <th scope="row">{nombre}</th>
                    {cuartos.map((q, i) => (
                      <td key={i}>
                        <input type="number" min="0" inputMode="numeric" className="form-input" aria-label={`${nombre} ${etiqueta(i)}`} value={q[lado]}
                          onChange={(e) => setCuartos((cs) => cs.map((c, j) => (j === i ? { ...c, [lado]: e.target.value } : c)))} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="rf-cuartos-pie">
              <span>Si dejas vacío el total, se usa la suma de los cuartos.</span>
              {cuartos.length < 8 && <button type="button" className="btn-secondary tc-btn" onClick={() => setCuartos((cs) => [...cs, { l: '', v: '' }])}>+ Alargue</button>}
            </div>
          </fieldset>
          <button type="submit" className="btn-electric" disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar resultado'}</button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
