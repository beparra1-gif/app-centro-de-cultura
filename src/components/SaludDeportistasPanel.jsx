import { useMemo, useState } from 'react';
import BarraFiltros from './BarraFiltros';
import FichaMedicaRapida from './FichaMedicaRapida';
import { tieneAlergias } from '../utils/alertasStaff';
import { claveTexto, coincideAlguna, mismoTexto, unicosSinMayusculas } from '../utils/texto';
import { ordenarCategorias } from '../utils/informeDeuda';

// Panel > Deportistas > Salud: alergias, previsión y contacto de emergencia de
// los deportistas activos, con la ficha médica rápida (y llamar) a mano.
const sinDato = (v) => !String(v || '').trim();

const MOSTRAR = [
  ['alergias', 'Con alergias'],
  ['sinEmergencia', 'Sin contacto de emergencia'],
  ['sinPrevision', 'Sin previsión'],
  ['todos', 'Todos'],
];
const RAMAS = [['todas', 'Todas'], ['masculina', 'Masculina'], ['femenina', 'Femenina'], ['mixta', 'Mixta']];

export default function SaludDeportistasPanel({ jugadores = [] }) {
  const [texto, setTexto] = useState('');
  const [rama, setRama] = useState('todas');
  const [categorias, setCategorias] = useState([]);
  const [mostrar, setMostrar] = useState('alergias');

  const filas = useMemo(() => jugadores.map((j) => ({
    j,
    // Igual que Usuarios y Cuentas: la lista de jugadores trae nombres/apellido, no "nombre".
    nombre: `${j.nombres || ''} ${j.apellido_paterno || ''}`.trim() || j.nombre || j.rut_jugador || 'Sin nombre',
    alergias: tieneAlergias(j.alergias),
    sinEmergencia: sinDato(j.num_emergencia),
    sinPrevision: sinDato(j.prevision),
  })), [jugadores]);

  const opcionesCategoria = useMemo(
    () => unicosSinMayusculas(jugadores.map((j) => j.categoria)).sort(ordenarCategorias),
    [jugadores],
  );

  const visibles = useMemo(() => {
    const q = claveTexto(texto);
    return filas
      .filter((f) => (mostrar === 'todos' || f[mostrar])
        && (rama === 'todas' || mismoTexto(f.j.rama, rama))
        && coincideAlguna(categorias, f.j.categoria)
        && (!q || claveTexto(`${f.nombre} ${f.j.rut_jugador}`).includes(q)))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  }, [filas, mostrar, rama, categorias, texto]);

  const contador = (clave, etiqueta, color) => (
    <button
      type="button"
      className={color}
      aria-pressed={mostrar === clave}
      onClick={() => setMostrar(mostrar === clave ? 'todos' : clave)}
    >
      <strong>{filas.filter((f) => f[clave]).length}</strong>
      <span>{etiqueta}</span>
    </button>
  );

  const vacio = {
    alergias: 'Nadie tiene alergias registradas con estos filtros.',
    sinEmergencia: 'Todos tienen contacto de emergencia con estos filtros.',
    sinPrevision: 'Todos tienen previsión registrada con estos filtros.',
    todos: 'Sin deportistas para esta búsqueda.',
  }[mostrar];

  return (
    <div className="sd-panel">
      <h3 className="section-title" style={{ marginBottom: '4px' }}>Salud de los deportistas</h3>
      <p className="sd-ayuda">Alergias, previsión y contacto de emergencia de los {jugadores.length} deportistas activos. Toca un número para ver solo esos.</p>

      <div className="uc-resumen">
        {contador('alergias', 'Con alergias', 'rojo')}
        {contador('sinEmergencia', 'Sin contacto de emergencia', 'naranjo')}
        {contador('sinPrevision', 'Sin previsión', 'naranjo')}
      </div>

      <div className="card">
        <BarraFiltros
          busqueda={{ valor: texto, onCambiar: setTexto, placeholder: 'Nombre o RUT', etiqueta: 'Buscar deportista' }}
          filtros={[
            { clave: 'mostrar', etiqueta: 'Mostrar', valor: mostrar, porDefecto: 'alergias', opciones: MOSTRAR.map(([valor, etiqueta]) => ({ valor, etiqueta })), onCambiar: setMostrar },
            { clave: 'rama', etiqueta: 'Rama', valor: rama, porDefecto: 'todas', opciones: RAMAS.map(([valor, etiqueta]) => ({ valor, etiqueta })), onCambiar: setRama },
            { clave: 'categoria', etiqueta: 'Categoría', multiple: true, valor: categorias, opciones: opcionesCategoria.map((c) => ({ valor: c, etiqueta: c })), onCambiar: setCategorias },
          ]}
        />

        <p className="uc-conteo" style={{ margin: '10px 0 0' }}>
          {visibles.length} {visibles.length === 1 ? 'deportista' : 'deportistas'}
        </p>

        <div className="uc-lista">
          {visibles.length === 0 && <p className="tc-vacio">{vacio}</p>}
          {visibles.map(({ j, nombre, alergias, sinEmergencia, sinPrevision }) => (
            <div
              key={j.id || j.rut_jugador}
              className="uc-fila"
              style={{ '--uc-color': alergias ? 'var(--rojo-alerta)' : (sinEmergencia || sinPrevision ? '#FF9500' : 'var(--verde-victoria)') }}
            >
              <div className="uc-fila-titulo">
                <strong className="sd-nombre">{nombre}</strong>
                {sinEmergencia && <span className="uc-chip naranjo">Sin contacto de emergencia</span>}
                {sinPrevision && <span className="uc-chip naranjo">Sin previsión</span>}
              </div>
              <div className="uc-fila-detalle">{j.rut_jugador || '-'} · {j.rama || 'Sin rama'} · {j.categoria || 'Sin categoría'}</div>
              {alergias && <p className="sd-alergia"><strong>Alergias:</strong> {j.alergias}</p>}
              <div style={{ marginTop: '6px' }}><FichaMedicaRapida jugador={j} /></div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
