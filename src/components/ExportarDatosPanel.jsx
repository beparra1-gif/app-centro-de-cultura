import { useMemo, useState } from 'react';
import { Download, FileSpreadsheet, FileText, IdCard, Users } from 'lucide-react';
import BarraFiltros from './BarraFiltros';
import { descargarExcel, descargarPdf, filtrarParaExportar, listadoCuentas, listadoDeportistas } from '../utils/exportarDeportistas';
import { fechaLocalISO } from '../utils/fechas';
import { showToast } from '../utils/toast';

// Panel → Sistema → "Exportar datos": un solo lugar para elegir qué
// exportar, con qué filtros y en qué formato (antes había botones de
// Excel/PDF repartidos dentro de cada lista y ocupaban mucho espacio).

const QUE = [
  { id: 'deportistas', titulo: 'Deportistas', desc: 'Con su apoderado, teléfono y estado', Icon: IdCard },
  { id: 'cuentas', titulo: 'Cuentas', desc: 'Apoderados, socios y staff con sus deportistas', Icon: Users },
];
const FORMATOS = [
  { id: 'excel', titulo: 'Excel', desc: '.xlsx, con filtros por columna', Icon: FileSpreadsheet },
  { id: 'pdf', titulo: 'PDF', desc: 'Para imprimir, agrupado por categoría', Icon: FileText },
];
const ESTADOS = { activos: 'Solo activos', inactivos: 'Solo inactivos / baja', todos: 'Activos e inactivos' };
const PERFILES = [['todos', 'Todos'], ['apoderado', 'Apoderado'], ['socio', 'Socio'], ['socio_apoderado', 'Socio / Apoderado'], ['directiva', 'Directiva'], ['staff', 'Staff'], ['admin', 'Admin'], ['super_admin', 'Super Admin'], ['jugador', 'Deportista con login propio']];
function Opciones({ titulo, opciones, valor, onCambiar }) {
  return (
    <fieldset className="ex-paso">
      <legend>{titulo}</legend>
      <div className="ex-opciones" role="radiogroup" aria-label={titulo}>
        {opciones.map(({ id, titulo: t, desc, Icon }) => (
          <button key={id} type="button" role="radio" aria-checked={valor === id} className={`ex-opcion ${valor === id ? 'activa' : ''}`} onClick={() => onCambiar(id)}>
            <span className="ex-opcion-icono" aria-hidden="true"><Icon size={20} /></span>
            <span className="ex-opcion-texto"><strong>{t}</strong><small>{desc}</small></span>
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export default function ExportarDatosPanel({ jugadores = [], cuentas = [], categorias = [] }) {
  const [que, setQue] = useState('deportistas');
  const [formato, setFormato] = useState('excel');
  const [estado, setEstado] = useState('activos');
  const [rama, setRama] = useState('todas');
  const [cats, setCats] = useState([]);
  const [perfil, setPerfil] = useState('todos');
  const [generando, setGenerando] = useState(false);

  const seleccion = useMemo(
    () => filtrarParaExportar({ que, jugadores, cuentas, estado, rama, categorias: cats, perfil }),
    [que, jugadores, cuentas, estado, rama, cats, perfil]
  );

  const filtros = [
    { clave: 'estado', etiqueta: 'Estado', valor: estado, porDefecto: 'activos', opciones: Object.entries(ESTADOS).map(([valor, etiqueta]) => ({ valor, etiqueta })), onCambiar: setEstado },
    ...(que === 'deportistas' ? [
      { clave: 'rama', etiqueta: 'Rama', valor: rama, porDefecto: 'todas', opciones: [['todas', 'Todas'], ['masculina', 'Masculina'], ['femenina', 'Femenina'], ['mixta', 'Mixta']].map(([valor, etiqueta]) => ({ valor, etiqueta })), onCambiar: setRama },
      { clave: 'categoria', etiqueta: 'Categoría', multiple: true, valor: cats, opciones: categorias.map((c) => ({ valor: c, etiqueta: c })), onCambiar: setCats },
    ] : [
      { clave: 'perfil', etiqueta: 'Perfil', valor: perfil, porDefecto: 'todos', opciones: PERFILES.map(([valor, etiqueta]) => ({ valor, etiqueta })), onCambiar: setPerfil },
    ]),
  ];

  const descargar = async () => {
    const deportistas = que === 'deportistas';
    const listado = deportistas ? listadoDeportistas(seleccion, cuentas) : listadoCuentas(seleccion, jugadores);
    const titulo = deportistas ? 'Deportistas y apoderados' : 'Cuentas y deportistas';
    const partes = deportistas
      ? [rama !== 'todas' && `Rama ${rama}`, cats.length > 0 && `Categoría ${cats.join(', ')}`, ESTADOS[estado]]
      : [perfil !== 'todos' && `Perfil ${perfil}`, ESTADOS[estado]];
    const archivo = `${que}-${[deportistas && rama !== 'todas' && rama, ...(deportistas ? cats : []), !deportistas && perfil !== 'todos' && perfil, estado].filter(Boolean).join('-')}-${fechaLocalISO()}`.toLowerCase();
    setGenerando(true);
    try {
      if (formato === 'excel') await descargarExcel(`${archivo}.xlsx`, listado, titulo);
      else await descargarPdf(`${archivo}.pdf`, listado, titulo, partes.filter(Boolean).join(' · '));
    } catch (error) {
      showToast({ message: `No se pudo exportar: ${error.message}`, type: 'error' });
    } finally {
      setGenerando(false);
    }
  };

  return (
    <div className="ex-panel fade-in">
      <h2 className="pn-titulo">Exportar datos</h2>
      <Opciones titulo="1. ¿Qué quieres exportar?" opciones={QUE} valor={que} onCambiar={setQue} />
      <fieldset className="ex-paso">
        <legend>2. Filtra lo que necesitas</legend>
        <BarraFiltros filtros={filtros} />
      </fieldset>
      <Opciones titulo="3. Formato del archivo" opciones={FORMATOS} valor={formato} onCambiar={setFormato} />
      <div className="ex-descargar">
        <span aria-live="polite"><strong>{seleccion.length}</strong> {seleccion.length === 1 ? 'registro' : 'registros'}</span>
        <button type="button" className="btn-electric" disabled={!seleccion.length || generando} onClick={descargar}>
          <Download size={16} /> {generando ? 'Generando…' : `Descargar ${formato === 'excel' ? 'Excel' : 'PDF'}`}
        </button>
      </div>
    </div>
  );
}
