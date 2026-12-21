import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, SlidersHorizontal, X } from 'lucide-react';

// Barra compacta de filtros: una lupa que se expande al tocarla (el campo
// existe siempre; colapsado mide lo que el ícono) y un botón por cada tipo de
// filtro que abre su menú. Reemplaza las filas de chips que ocupaban media
// pantalla en celular.
//
// busqueda: { valor, onCambiar, placeholder, etiqueta }
// filtros: [{ clave, etiqueta, valor, porDefecto, opciones: [{ valor, etiqueta }], onCambiar }]
//   multiple: true → valor es un arreglo, se marcan varias y el menú queda abierto.

function MenuFiltro({ filtro, ancla, onCerrar }) {
  const menuRef = useRef(null);
  // Se ubica bajo su botón y lo sigue si la pantalla se mueve (p. ej. la
  // lista se achica al filtrar); se cierra solo si el botón sale de la vista.
  const ubicar = useCallback(() => {
    const r = ancla.getBoundingClientRect();
    const ancho = Math.min(280, window.innerWidth - 16);
    // Abre hacia donde haya más espacio (en celular, abajo suele estar la barra de navegación).
    const reservaAbajo = window.innerWidth < 768 ? 110 : 12;
    const abajo = window.innerHeight - r.bottom - reservaAbajo;
    const arriba = r.top - 12;
    const haciaArriba = abajo < 220 && arriba > abajo;
    return {
      ...(haciaArriba ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }),
      maxHeight: Math.max(140, Math.min(420, (haciaArriba ? arriba : abajo) - 6)),
      left: Math.max(8, Math.min(r.left, window.innerWidth - ancho - 8)),
      width: ancho,
      fuera: r.bottom < 0 || r.top > window.innerHeight,
    };
  }, [ancla]);
  const [pos, setPos] = useState(ubicar);

  useEffect(() => {
    menuRef.current?.querySelector('[aria-checked="true"], [role^="menuitem"]')?.focus({ preventScroll: true });
    const fuera = (e) => { if (!menuRef.current?.contains(e.target) && !ancla.contains(e.target)) onCerrar(); };
    const tecla = (e) => {
      if (e.key === 'Escape') { onCerrar(); ancla.focus(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = [...menuRef.current.querySelectorAll('[role^="menuitem"]')];
        const i = items.indexOf(document.activeElement);
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus({ preventScroll: true });
        e.preventDefault();
      }
    };
    document.addEventListener('pointerdown', fuera);
    document.addEventListener('keydown', tecla);
    const scroll = (e) => {
      if (menuRef.current?.contains(e.target)) return;
      const p = ubicar();
      if (p.fuera) onCerrar(); else setPos(p);
    };
    window.addEventListener('resize', onCerrar);
    window.addEventListener('scroll', scroll, true);
    return () => {
      window.removeEventListener('scroll', scroll, true);
      document.removeEventListener('pointerdown', fuera);
      document.removeEventListener('keydown', tecla);
      window.removeEventListener('resize', onCerrar);
    };
  }, [ancla, onCerrar, ubicar]);

  return createPortal(
    <div ref={menuRef} className="bf-menu" role="menu" aria-label={filtro.etiqueta} style={{ top: pos.top, bottom: pos.bottom, left: pos.left, width: pos.width, maxHeight: pos.maxHeight }}>
      {filtro.multiple && (
        <button type="button" role="menuitemradio" aria-checked={filtro.valor.length === 0} className={`bf-opcion ${filtro.valor.length === 0 ? 'marcada' : ''}`} onClick={() => filtro.onCambiar([])}>
          <span>Todas</span>
          {filtro.valor.length === 0 && <Check size={16} aria-hidden="true" />}
        </button>
      )}
      {filtro.opciones.map((o) => {
        const marcado = filtro.multiple ? filtro.valor.includes(o.valor) : o.valor === filtro.valor;
        return (
          <button
            key={o.valor}
            type="button"
            role={filtro.multiple ? 'menuitemcheckbox' : 'menuitemradio'}
            aria-checked={marcado}
            className={`bf-opcion ${marcado ? 'marcada' : ''}`}
            onClick={() => {
              if (filtro.multiple) {
                filtro.onCambiar(marcado ? filtro.valor.filter((v) => v !== o.valor) : [...filtro.valor, o.valor]);
                return;
              }
              filtro.onCambiar(o.valor); onCerrar(); ancla.focus();
            }}
          >
            <span>{o.etiqueta}</span>
            {marcado && <Check size={16} aria-hidden="true" />}
          </button>
        );
      })}
    </div>,
    document.body
  );
}

export default function BarraFiltros({ busqueda, filtros = [], className = '' }) {
  const [abierto, setAbierto] = useState(null);
  const [ancla, setAncla] = useState(null);
  const inputRef = useRef(null);
  const cerrar = useCallback(() => setAbierto(null), []);
  const visibles = filtros.filter((f) => f.opciones?.length > (f.multiple ? 0 : 1));
  // En celular los filtros van plegados tras un solo botón "Filtros".
  const [verFiltros, setVerFiltros] = useState(false);
  const cambiados = visibles.filter((f) => (f.multiple ? f.valor.length > 0 : (f.porDefecto !== undefined && f.valor !== f.porDefecto))).length;

  return (
    <div className={`bf-barra ${busqueda?.valor ? 'bf-con-texto' : ''} ${verFiltros ? 'bf-filtros-abiertos' : ''} ${className}`}>
      {busqueda && (
        <label className="bf-busqueda">
          <Search size={18} className="bf-lupa" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            className="bf-input"
            placeholder={busqueda.placeholder || 'Buscar…'}
            aria-label={busqueda.etiqueta || 'Buscar'}
            value={busqueda.valor}
            onChange={(e) => busqueda.onCambiar(e.target.value)}
          />
          {busqueda.valor && (
            <button type="button" className="bf-limpiar" onClick={() => { busqueda.onCambiar(''); inputRef.current?.focus(); }} aria-label="Limpiar búsqueda">
              <X size={14} />
            </button>
          )}
        </label>
      )}
      {visibles.length > 0 && (
        <button type="button" className={`bf-toggle ${cambiados ? 'activo' : ''}`} aria-expanded={verFiltros} onClick={() => setVerFiltros((v) => !v)}>
          <SlidersHorizontal size={16} aria-hidden="true" /> Filtros
          {cambiados > 0 && <span className="bf-toggle-n" aria-label={`${cambiados} activos`}>{cambiados}</span>}
        </button>
      )}
      <div className="bf-botones">
        {visibles.map((f) => {
          const actual = f.multiple
            ? { etiqueta: f.valor.length === 0 ? 'Todas' : f.valor.length === 1 ? (f.opciones.find((o) => o.valor === f.valor[0])?.etiqueta || f.valor[0]) : `${f.valor.length} elegidas` }
            : (f.opciones.find((o) => o.valor === f.valor) || f.opciones[0]);
          const cambiado = f.multiple ? f.valor.length > 0 : (f.porDefecto !== undefined && f.valor !== f.porDefecto);
          return (
            <button
              key={f.clave}
              type="button"
              className={`bf-boton ${cambiado ? 'activo' : ''}`}
              aria-haspopup="menu"
              aria-expanded={abierto === f.clave}
              aria-label={`${f.etiqueta}: ${actual.etiqueta}`}
              onClick={(e) => {
                if (abierto === f.clave) { setAbierto(null); return; }
                setAncla(e.currentTarget);
                setAbierto(f.clave);
              }}
            >
              <span className="bf-boton-tipo">{f.etiqueta}</span>
              <span className="bf-boton-valor">{actual.etiqueta}</span>
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          );
        })}
      </div>
      {abierto && ancla && visibles.some((f) => f.clave === abierto) && (
        <MenuFiltro filtro={visibles.find((f) => f.clave === abierto)} ancla={ancla} onCerrar={cerrar} />
      )}
    </div>
  );
}
