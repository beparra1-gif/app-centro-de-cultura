import { useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { ChevronRight, X } from 'lucide-react';
import useModalAccesible from '../utils/useModalAccesible';
import { claveSeccion } from '../utils/seccionesAdmin';

// Inicio del Panel: cada grupo de seccionesAdmin es un "menú" en tarjetas del
// mismo tamaño que caben en la pantalla; al tocarlo se abre una hoja con lo
// que contiene. Un menú de una sola sección (Kiosco) entra directo.
function HojaMenu({ grupo, badges, badgeTxt, onIr, onCerrar }) {
  useModalAccesible(true, onCerrar);
  const { Icon } = grupo;
  return createPortal(
    <div className="na-fondo" role="presentation" onClick={onCerrar}>
      <div className="na-hoja mn-hoja" role="dialog" aria-modal="true" aria-label={grupo.titulo} onClick={(e) => e.stopPropagation()} style={{ '--pn-color': grupo.color }}>
        <header className="na-hoja-cabecera">
          <strong className="mn-hoja-titulo">
            {Icon && <span className="pn-icono" aria-hidden="true"><Icon size={18} strokeWidth={2.2} /></span>}
            {grupo.titulo}
          </strong>
          <button type="button" className="fp-cerrar" onClick={onCerrar} aria-label="Cerrar"><X size={20} /></button>
        </header>
        <div className="pn-items">
          {grupo.items.map((item) => {
            const { Icon: IconItem } = item;
            const badge = badges[item.vista] || 0;
            // flushSync: la hoja se cierra antes de navegar; si la sección aún cargaba, la hoja (portal) seguía abierta hasta que llegara.
            return (
              <button key={claveSeccion(item)} type="button" className="pn-item" onClick={() => { flushSync(onCerrar); onIr(item); }}>
                <span className="pn-icono" aria-hidden="true"><IconItem size={18} strokeWidth={2.2} /></span>
                <span className="pn-texto">
                  <strong>{item.titulo}</strong>
                  <small>{item.desc}</small>
                </span>
                {badge > 0 && <span className="pn-badge" aria-label={`${badge} ${badgeTxt[item.vista]}`}>{badge}</span>}
                <ChevronRight size={18} className="pn-flecha" aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default function MenusAdmin({ grupos, badges = {}, badgeTxt = {}, onIr }) {
  const [abierto, setAbierto] = useState(null);
  const grupoAbierto = grupos.find((g) => g.titulo === abierto);
  return (
    <>
      <div className="mn-grilla">
        {grupos.map((g) => {
          const total = g.items.reduce((suma, i) => suma + (badges[i.vista] || 0), 0);
          const unico = g.items.length === 1;
          // Un menú de una sola sección se muestra como esa sección (staff ve "Citaciones", no "Deportistas").
          const { titulo, Icon } = unico ? g.items[0] : g;
          const resumen = unico ? g.items[0].desc : `${g.items.length} opciones`;
          return (
            <button
              key={g.titulo}
              type="button"
              className="mn-tarjeta"
              style={{ '--pn-color': g.color }}
              aria-haspopup={unico ? undefined : 'dialog'}
              aria-label={`${titulo}: ${resumen}${total ? `, ${total} pendientes` : ''}`}
              onClick={() => (unico ? onIr(g.items[0]) : setAbierto(g.titulo))}
            >
              {Icon && <span className="mn-icono" aria-hidden="true"><Icon size={24} strokeWidth={2} /></span>}
              <strong>{titulo}</strong>
              <small>{resumen}</small>
              {total > 0 && <span className="pn-badge mn-badge" aria-hidden="true">{total}</span>}
            </button>
          );
        })}
      </div>
      {grupoAbierto && (
        <HojaMenu grupo={grupoAbierto} badges={badges} badgeTxt={badgeTxt} onIr={onIr} onCerrar={() => setAbierto(null)} />
      )}
    </>
  );
}
