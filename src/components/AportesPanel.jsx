import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, FileText, HandHeart, Handshake, Mail, MessageCircle, RotateCcw, X } from 'lucide-react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import { telefonoParaWhatsApp } from '../utils/codigoActivacion';

// Panel → Comunicación → "Donaciones y auspicios": lo que llega del
// formulario público de Conócenos, con lo acumulado por cada concepto.
const pesos = (n) => `$${Number(n || 0).toLocaleString('es-CL')}`;
const FILTROS = [['todos', 'Todos'], ['donacion', 'Donaciones'], ['auspicio', 'Auspicios']];
const ESTADOS = { nuevo: 'Por revisar', confirmado: 'Confirmado', descartado: 'Descartado' };

export default function AportesPanel() {
  const [lista, setLista] = useState(null);
  const [filtro, setFiltro] = useState('todos');

  const cargar = useCallback(() => {
    api.aportesAPI.listar()
      .then((l) => setLista(Array.isArray(l) ? l : []))
      .catch((err) => { setLista([]); showToast({ message: err.message, type: 'error' }); });
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  const totales = useMemo(() => {
    const t = { donado: 0, donaciones: 0, porRevisar: 0, auspicioConfirmado: 0, auspicios: 0, interesados: 0 };
    for (const a of lista || []) {
      if (a.estado === 'nuevo') t.porRevisar += 1;
      if (a.estado !== 'confirmado') { if (a.tipo === 'auspicio' && a.estado === 'nuevo') t.interesados += 1; continue; }
      if (a.tipo === 'auspicio') { t.auspicios += 1; t.auspicioConfirmado += Number(a.monto) || 0; }
      else { t.donaciones += 1; t.donado += Number(a.monto) || 0; }
    }
    return t;
  }, [lista]);

  const cambiar = async (a, estado) => {
    try {
      await api.aportesAPI.cambiarEstado(a.id, { estado });
      setLista((prev) => prev.map((x) => (x.id === a.id ? { ...x, estado } : x)));
    } catch (err) {
      showToast({ message: err.message, type: 'error' });
    }
  };

  const verComprobante = async (a) => {
    // La pestaña se abre antes del await: si no, el navegador la bloquea como ventana emergente.
    const ventana = window.open('', '_blank');
    try {
      const blob = await api.aportesAPI.comprobante(a.id);
      const url = URL.createObjectURL(blob);
      if (ventana) ventana.location.href = url; else window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      ventana?.close();
      showToast({ message: err.message, type: 'error' });
    }
  };

  if (!lista) return <p className="text-muted text-center mt-20">Cargando...</p>;
  const visibles = lista.filter((a) => filtro === 'todos' || a.tipo === filtro);

  return (
    <section className="ap fade-in" aria-labelledby="ap-titulo">
      <h2 id="ap-titulo" className="ap-titulo">Donaciones y auspicios</h2>
      <div className="ap-totales">
        <div className="ap-total verde"><HandHeart size={18} aria-hidden="true" /><strong>{pesos(totales.donado)}</strong><span>Donado · {totales.donaciones} confirmada{totales.donaciones === 1 ? '' : 's'}</span></div>
        <div className="ap-total azul"><Handshake size={18} aria-hidden="true" /><strong>{pesos(totales.auspicioConfirmado)}</strong><span>Auspicios · {totales.auspicios} confirmado{totales.auspicios === 1 ? '' : 's'}</span></div>
        <div className="ap-total naranjo"><strong>{totales.porRevisar}</strong><span>Por revisar{totales.interesados ? ` · ${totales.interesados} quieren auspiciar` : ''}</span></div>
      </div>
      <p className="ap-ayuda">Solo suma lo confirmado: confirma cuando veas el dinero en la cuenta o el acuerdo firmado.</p>

      <div className="ap-filtros" role="radiogroup" aria-label="Mostrar">
        {FILTROS.map(([v, t]) => (
          <button key={v} type="button" role="radio" aria-checked={filtro === v} className={filtro === v ? 'activo' : ''} onClick={() => setFiltro(v)}>{t}</button>
        ))}
      </div>

      {visibles.length === 0 && <p className="ap-vacio">Todavía no llega nada por aquí. Cuando alguien llene el formulario de Conócenos aparecerá en esta lista.</p>}
      <ul className="ap-lista">
        {visibles.map((a) => {
          const wa = telefonoParaWhatsApp(a.telefono);
          return (
            <li key={a.id} className={`ap-item estado-${a.estado}`}>
              <div className="ap-item-cabeza">
                <span className={`ap-chip ${a.tipo}`}>{a.tipo === 'auspicio' ? <Handshake size={13} aria-hidden="true" /> : <HandHeart size={13} aria-hidden="true" />}{a.tipo === 'auspicio' ? 'Auspicio' : 'Donación'}</span>
                <span className={`ap-estado ${a.estado}`}>{ESTADOS[a.estado] || a.estado}</span>
                <time className="ap-fecha" dateTime={a.created_at}>{new Date(a.created_at).toLocaleDateString('es-CL', { day: 'numeric', month: 'short', year: 'numeric' })}</time>
              </div>
              <strong className="ap-nombre">{a.nombre}{a.empresa ? ` · ${a.empresa}` : ''}</strong>
              {a.monto > 0 && <span className="ap-monto">{pesos(a.monto)}{a.tipo === 'auspicio' ? ' aprox.' : ''}</span>}
              {a.anonimo && <span className="ap-anonimo">Pidió que sea anónima: no se publica su nombre</span>}
              {a.descripcion && <p className="ap-desc">{a.descripcion}</p>}
              <div className="ap-contacto">
                {wa && <a href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer"><MessageCircle size={16} aria-hidden="true" /> {a.telefono}</a>}
                {!wa && a.telefono && <span>{a.telefono}</span>}
                {a.correo && <a href={`mailto:${a.correo}`}><Mail size={16} aria-hidden="true" /> {a.correo}</a>}
                {a.tiene_comprobante && <button type="button" onClick={() => verComprobante(a)}><FileText size={16} aria-hidden="true" /> Ver comprobante</button>}
              </div>
              <div className="ap-acciones">
                {a.estado !== 'confirmado' && <button type="button" className="ap-confirmar" onClick={() => cambiar(a, 'confirmado')}><Check size={16} aria-hidden="true" /> Confirmar</button>}
                {a.estado === 'nuevo' && <button type="button" className="ap-descartar" onClick={() => cambiar(a, 'descartado')}><X size={16} aria-hidden="true" /> Descartar</button>}
                {a.estado !== 'nuevo' && <button type="button" className="ap-reabrir" onClick={() => cambiar(a, 'nuevo')}><RotateCcw size={16} aria-hidden="true" /> Volver a revisar</button>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
