import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Menu, X } from 'lucide-react';
import useModalAccesible from '../utils/useModalAccesible';
import { claveSeccion } from '../utils/seccionesAdmin';

function BotonNav({ item, activo, onIr, className = '' }) {
  const { Icon } = item;
  return (
    <button
      type="button"
      className={`nav-item ${activo ? 'active' : ''} ${className}`}
      aria-current={activo ? 'page' : undefined}
      onClick={() => onIr(item)}
    >
      <Icon size={24} strokeWidth={1.6} aria-hidden="true" />
      <span className="mt-5">{item.corto || item.titulo}</span>
    </button>
  );
}

function HojaMas({ grupos, activa, onIr, onCerrar }) {
  useModalAccesible(true, onCerrar);
  return createPortal(
    <div className="na-fondo" role="presentation" onClick={onCerrar}>
      <div className="na-hoja" role="dialog" aria-modal="true" aria-label="Todas las secciones" onClick={(e) => e.stopPropagation()}>
        <header className="na-hoja-cabecera">
          <strong>Secciones</strong>
          <button type="button" className="fp-cerrar" onClick={onCerrar} aria-label="Cerrar"><X size={20} /></button>
        </header>
        {grupos.map((g) => (
          <section key={g.titulo || 'principal'} aria-label={g.titulo || 'Principal'} style={{ '--pn-color': g.color }}>
            {g.titulo && <h3 className="na-grupo">{g.titulo}</h3>}
            <div className="na-grilla">
              {g.items.map((item) => {
                const { Icon } = item;
                const activo = claveSeccion(item) === activa;
                return (
                  <button key={claveSeccion(item)} type="button" className={`na-tile ${activo ? 'active' : ''}`} aria-current={activo ? 'page' : undefined} onClick={() => { onCerrar(); onIr(item); }}>
                    <span className="na-app" aria-hidden="true"><Icon size={26} strokeWidth={2} /></span>
                    <span>{item.titulo}</span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>,
    document.body
  );
}

// Contenido del <nav className="ios-bottom-nav"> para admin/super admin.
export default function NavegacionAdmin({ grupos, activa, onIr }) {
  const [masAbierto, setMasAbierto] = useState(false);
  const activaEnMas = !grupos.some((g) => g.items.some((i) => i.movil && claveSeccion(i) === activa));
  return (
    <>
      {grupos.map((g) => (
        <div key={g.titulo || 'principal'} className="na-seccion" role="group" aria-label={g.titulo || 'Principal'}>
          {g.titulo && <span className="na-grupo-nav">{g.titulo}</span>}
          {g.items.map((item) => (
            <BotonNav key={claveSeccion(item)} item={item} activo={claveSeccion(item) === activa} onIr={onIr} className={item.movil ? '' : 'na-solo-escritorio'} />
          ))}
        </div>
      ))}
      <button type="button" className={`nav-item na-mas ${activaEnMas ? 'active' : ''}`} aria-haspopup="dialog" onClick={() => setMasAbierto(true)}>
        <Menu size={24} strokeWidth={1.6} aria-hidden="true" />
        <span className="mt-5">Más</span>
      </button>
      {masAbierto && <HojaMas grupos={grupos} activa={activa} onIr={onIr} onCerrar={() => setMasAbierto(false)} />}
    </>
  );
}
