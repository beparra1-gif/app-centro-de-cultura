import { useState } from 'react';
import { Plus } from 'lucide-react';
import { CATEGORIAS_POR_RAMA } from '../utils/categoriasDeportivas';
import { RAMAS_TORNEO, etiquetasCategorias } from '../utils/categoriasTorneo';

const CATEGORIAS_CLUB = [...new Set(Object.values(CATEGORIAS_POR_RAMA).flat())];

// Formulario del torneo: una o más ramas, una o más categorías (las del club
// o nuevas) y cuántos equipos se esperan en cada una.
export default function CategoriasTorneoEditor({ ramas, bases, esperados, onCambiar }) {
  const [nueva, setNueva] = useState('');
  const opciones = [...new Set([...CATEGORIAS_CLUB, ...bases])];
  const alternar = (lista, valor) => (lista.includes(valor) ? lista.filter((x) => x !== valor) : [...lista, valor]);
  const agregarNueva = () => {
    const c = nueva.trim().toUpperCase();
    if (!c) return;
    if (!bases.includes(c)) onCambiar({ bases: [...bases, c] });
    setNueva('');
  };
  const etiquetas = etiquetasCategorias(ramas, bases);
  const total = etiquetas.reduce((a, e) => a + (Number(esperados[e]) || 0), 0);

  return (
    <div className="cte">
      <fieldset>
        <legend>Ramas del torneo</legend>
        {RAMAS_TORNEO.map((r) => (
          <label key={r} className="cte-chip">
            <input type="checkbox" checked={ramas.includes(r)} onChange={() => { const n = alternar(ramas, r); if (n.length) onCambiar({ ramas: n }); }} /> {r}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Categorías del torneo</legend>
        {opciones.map((c) => (
          <label key={c} className="cte-chip">
            <input type="checkbox" checked={bases.includes(c)} onChange={() => onCambiar({ bases: alternar(bases, c) })} /> {c}
          </label>
        ))}
        <div className="cte-nueva">
          <input className="form-input" value={nueva} onChange={(e) => setNueva(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); agregarNueva(); } }} placeholder="Nueva categoría (ej. U-18)" aria-label="Nueva categoría" />
          <button type="button" className="btn-secondary tc-btn" onClick={agregarNueva}><Plus size={14} /> Agregar categoría</button>
        </div>
      </fieldset>
      {etiquetas.length > 0 && (
        <fieldset>
          <legend>Equipos esperados por categoría{total ? ` (total ${total})` : ''}</legend>
          <div className="cte-esperados">
            {etiquetas.map((e) => (
              <label key={e}>
                <span>{e}</span>
                <input type="number" min="0" max="64" inputMode="numeric" className="form-input" aria-label={`Equipos esperados en ${e}`} value={esperados[e] ?? ''} onChange={(ev) => onCambiar({ esperados: { ...esperados, [e]: ev.target.value } })} />
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </div>
  );
}
