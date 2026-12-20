import { ordenarCategorias } from '../utils/informeDeuda';
import { FotoPersona } from './MuroCumpleanos';
import { colorBadgePorRama } from '../utils/coloresRama';

// Ficha de un entrenador con foto y categorías por rama (Muro → staff técnico y Conócenos).
const titulo = (t = '') => String(t).charAt(0).toUpperCase() + String(t).slice(1).toLowerCase();
const corta = (c) => String(c).replace(/\s*\/\s*SUB-/i, '/'); // "SUB-17 / SUB-18" → "SUB-17/18"

// Pares "RAMA|CATEGORÍA" agrupados en una línea por rama (antes era una
// etiqueta por categoría y la ficha se llenaba de texto).
const categoriasPorRama = (p = {}) => {
  if (!p.categorias?.length) return [[p.ramas?.length ? p.ramas.map(titulo).join(' y ') : 'Todas las ramas', ['Todas las categorías']]];
  const grupos = new Map();
  p.categorias.forEach((c) => {
    const [rama, cat] = c.includes('|') ? c.split('|') : [p.ramas?.length ? p.ramas.map(titulo).join(' y ') : 'Ambas ramas', c];
    const clave = rama.includes(' ') ? rama : titulo(rama);
    grupos.set(clave, [...(grupos.get(clave) || []), cat]);
  });
  return [...grupos.entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'es'))
    .map(([rama, cats]) => [rama, cats.sort(ordenarCategorias).map(corta)]);
};

export default function FichaProfesor({ p }) {
  return (
    <article className="ms-ficha">
      <div className="ms-ficha-banda" aria-hidden="true" />
      <FotoPersona foto={p.foto} nombre={p.nombre} size={96} />
      <strong className="ms-ficha-nombre">{p.nombre}</strong>
      <span className="ms-ficha-nivel">{p.nivel || 'Staff técnico'}</span>
      <dl className="ms-ficha-categorias">
        {categoriasPorRama(p).map(([rama, cats]) => {
          const { bg, color } = colorBadgePorRama(rama);
          return (
            <div key={rama} style={{ '--ms-rama-bg': bg, '--ms-rama-color': color }}>
              <dt>{rama}</dt>
              <dd>{cats.map((c) => <span key={c} className="ms-chip">{c}</span>)}</dd>
            </div>
          );
        })}
      </dl>
    </article>
  );
}
