import { useState } from 'react';
import { Users } from 'lucide-react';
import { describirAudiencia, destinatariosPartido } from '../utils/audienciaPartido';
import { CATEGORIAS_POR_RAMA, categoriasDeRama } from '../utils/categoriasDeportivas';

// "¿Quién lo verá?" del formulario de Resultados: la categoría del partido,
// toda su rama, varias categorías de la rama, deportistas elegidos a mano o
// todo el club. Siempre muestra el resumen.
export default function AudienciaPartido({ partido, jugadores = [], onCambiar }) {
  const [busqueda, setBusqueda] = useState('');
  const audiencia = partido.audiencia || { tipo: 'todos' };
  const elegidos = new Set(audiencia.ruts || []);
  const cambiarTipo = (tipo) => onCambiar({
    tipo,
    ...(tipo === 'personas' ? { ruts: audiencia.ruts || [] } : {}),
    ...(tipo === 'categorias' ? { categorias: audiencia.categorias || [partido.categoria].filter(Boolean) } : {}),
  });
  const categoriasElegidas = new Set(audiencia.categorias || []);
  const alternarCategoria = (c) => onCambiar({
    tipo: 'categorias',
    categorias: categoriasElegidas.has(c) ? [...categoriasElegidas].filter((x) => x !== c) : [...categoriasElegidas, c],
  });
  // Rama Mixta/Adulto o sin rama: todas las categorías del club.
  const opcionesCategorias = categoriasDeRama(partido.rama).length > 1
    ? categoriasDeRama(partido.rama)
    : [...new Set(Object.values(CATEGORIAS_POR_RAMA).flat())];
  const alternar = (rut) => {
    const ruts = elegidos.has(rut) ? [...elegidos].filter((r) => r !== rut) : [...elegidos, rut];
    onCambiar({ tipo: 'personas', ruts });
  };
  const q = busqueda.trim().toLowerCase();
  const candidatos = q
    ? jugadores.filter((j) => `${j.nombres} ${j.apellido_paterno} ${j.rut_jugador} ${j.categoria}`.toLowerCase().includes(q)).slice(0, 30)
    : [];
  const seleccionados = destinatariosPartido({ audiencia: { tipo: 'personas', ruts: [...elegidos] } }, jugadores);
  const categoria = [partido.rama, partido.categoria].filter(Boolean).join(' ');

  return (
    <fieldset className="ap-audiencia">
      <legend><Users size={15} aria-hidden="true" /> ¿Quién lo verá?</legend>
      <label><input type="radio" name="audiencia-partido" checked={audiencia.tipo === 'categoria'} onChange={() => cambiarTipo('categoria')} /> Deportistas de {categoria || 'la categoría del partido'} y sus familias</label>
      <label><input type="radio" name="audiencia-partido" checked={audiencia.tipo === 'rama'} onChange={() => cambiarTipo('rama')} /> Toda la rama {partido.rama || ''} (todas sus categorías)</label>
      <label><input type="radio" name="audiencia-partido" checked={audiencia.tipo === 'categorias'} onChange={() => cambiarTipo('categorias')} /> Categorías que yo elija{partido.rama ? ` de la rama ${partido.rama}` : ''}</label>
      {audiencia.tipo === 'categorias' && (
        <div className="ap-categorias" role="group" aria-label="Categorías que verán el aviso">
          {opcionesCategorias.map((c) => (
            <label key={c} className="ap-candidato">
              <input type="checkbox" checked={categoriasElegidas.has(c)} onChange={() => alternarCategoria(c)} /> {c}
            </label>
          ))}
        </div>
      )}
      <label><input type="radio" name="audiencia-partido" checked={audiencia.tipo === 'personas'} onChange={() => cambiarTipo('personas')} /> Solo deportistas que yo elija</label>
      <label><input type="radio" name="audiencia-partido" checked={audiencia.tipo === 'todos'} onChange={() => cambiarTipo('todos')} /> Todo el club y la portada pública</label>

      {audiencia.tipo === 'personas' && (
        <div className="ap-personas">
          <input className="form-input" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Buscar deportista por nombre, RUT o categoría" aria-label="Buscar deportista" />
          {candidatos.map((j) => (
            <label key={j.rut_jugador} className="ap-candidato">
              <input type="checkbox" checked={elegidos.has(j.rut_jugador)} onChange={() => alternar(j.rut_jugador)} />
              {`${j.nombres || ''} ${j.apellido_paterno || ''}`.trim()} <small>{j.categoria}</small>
            </label>
          ))}
          {seleccionados.length > 0 && (
            <div className="ap-chips">
              {seleccionados.map((j) => (
                <button key={j.rut_jugador} type="button" onClick={() => alternar(j.rut_jugador)} aria-label={`Quitar a ${j.nombres}`}>
                  {`${j.nombres || ''} ${j.apellido_paterno || ''}`.trim()} ×
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <p className="ap-resumen" role="status">{describirAudiencia(partido, jugadores)}. El staff y quienes administran resultados siempre lo ven.</p>
    </fieldset>
  );
}
