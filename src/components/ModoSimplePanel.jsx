import { useState } from 'react';
import { ArrowLeft, Camera, LogOut, Megaphone, User } from 'lucide-react';
import MuroCumpleanos from './MuroCumpleanos';
import PagoRapidoMuro from './PagoRapidoMuro';
import { absolutizarLogoUrl } from '../utils/logoResolver';

const BotonGrande = ({ icono, titulo, descripcion, onClick, color }) => (
  <button type="button" onClick={onClick} className="mf-boton" style={{ background: color }}>
    <span className="mf-boton-icono" aria-hidden="true">{icono}</span>
    <span>
      <span className="mf-boton-titulo">{titulo}</span>
      <span className="mf-boton-desc">{descripcion}</span>
    </span>
  </button>
);

const BotonVolver = ({ onClick }) => (
  <button type="button" onClick={onClick} className="mf-volver">
    <ArrowLeft size={26} /> Volver
  </button>
);

const nombreDe = (p) => p?.nombre || `${p?.nombres || ''} ${p?.apellido_paterno || ''}`.trim() || 'Deportista';

// Pantalla de inicio simplificada, letra grande: cumpleaños, aviso de pagos y
// 3 botones (Ficha, Pagar, Noticias) — para quien no está cómodo navegando la
// app completa. Vive aparte de las pantallas normales (ver App.jsx,
// modoSimpleActivo). "Pagar" usa el mismo panel de Mi Cuenta (panelPago): así
// cuenta todos los hijos, la cuota de socio y los montos reales de cada mes.
function ModoSimplePanel({
  pupiloActivo, setPupiloActivo, pupilosDisponibles = [], comunicaciones,
  resumenDeuda, onPrepararPago, panelPago, onSalir,
}) {
  const [vista, setVista] = useState('home');
  // Cada vista parte desde arriba (main conserva el scroll entre vistas).
  const irA = (v) => { setVista(v); document.querySelector('main.ios-main')?.scrollTo({ top: 0, behavior: 'instant' }); };
  const pupilos = pupilosDisponibles.length ? pupilosDisponibles : (pupiloActivo ? [pupiloActivo] : []);
  const fichaActiva = pupilos.find((p) => p.rut === pupiloActivo?.rut) || pupilos[0] || null;
  const nombres = pupilos.map((p) => nombreDe(p).split(' ')[0]).join(', ');

  return (
    <div className="mf-panel">
      <div className="mf-cabecera">
        <h1>Modo Fácil</h1>
        <button type="button" onClick={onSalir} className="mf-salir">
          <LogOut size={18} /> Salir del Modo Fácil
        </button>
      </div>

      {vista === 'home' && (
        <>
          {/* Igual que en el Muro: cumpleaños primero y, si hay deuda, solo un aviso pequeño. */}
          <MuroCumpleanos />
          {panelPago && resumenDeuda && (
            <PagoRapidoMuro resumen={resumenDeuda} onPagar={(lineas) => { onPrepararPago?.(lineas); irA('pagar'); }} />
          )}
          <p className="mf-pregunta">¿Qué quieres hacer?</p>
          <BotonGrande
            icono={<User size={40} />}
            titulo={pupilos.length > 1 ? 'Ver fichas' : 'Ver ficha'}
            descripcion={nombres ? `Datos de ${nombres}` : 'Datos del deportista'}
            color="linear-gradient(135deg, #0B1D3A 0%, #1B4B8F 100%)"
            onClick={() => irA('ficha')}
          />
          {panelPago && (
            <BotonGrande
              icono={<Camera size={40} />}
              titulo="Pagar"
              descripcion="Ver lo que debes y subir el comprobante"
              color="linear-gradient(135deg, #14612f 0%, #1D7A46 100%)"
              onClick={() => irA('pagar')}
            />
          )}
          <BotonGrande
            icono={<Megaphone size={40} />}
            titulo="Noticias"
            descripcion="Avisos del club"
            color="linear-gradient(135deg, #7A4B00 0%, #a35f00 100%)"
            onClick={() => irA('noticias')}
          />
        </>
      )}

      {vista === 'pagar' && (
        <div>
          <BotonVolver onClick={() => irA('home')} />
          {panelPago}
        </div>
      )}

      {vista === 'ficha' && (
        <div>
          <BotonVolver onClick={() => irA('home')} />
          {pupilos.length > 1 && (
            <div className="mf-hijos" role="group" aria-label="Elegir deportista">
              {pupilos.map((p) => (
                <button key={p.rut} type="button" aria-pressed={p.rut === fichaActiva?.rut} className={p.rut === fichaActiva?.rut ? 'activo' : ''} onClick={() => setPupiloActivo?.(p)}>
                  {nombreDe(p).split(' ')[0]}
                </button>
              ))}
            </div>
          )}
          {!fichaActiva ? (
            <p className="mf-texto">No encontramos datos de tu deportista.</p>
          ) : (
            <div className="mf-tarjeta mf-ficha">
              <div className="mf-foto">
                {fichaActiva.foto_jugador ? (
                  <img src={absolutizarLogoUrl(fichaActiva.foto_jugador)} alt={nombreDe(fichaActiva)} />
                ) : (
                  <User size={64} color="#999" aria-hidden="true" />
                )}
              </div>
              <h2>{nombreDe(fichaActiva)}</h2>
              <dl>
                <div><dt>Categoría</dt><dd>{fichaActiva.categoria || '—'}</dd></div>
                <div><dt>Rama</dt><dd>{fichaActiva.rama || '—'}</dd></div>
                <div><dt>Estado</dt><dd>{fichaActiva.estadoDeportivo || 'Activo'}</dd></div>
              </dl>
            </div>
          )}
        </div>
      )}

      {vista === 'noticias' && (
        <div>
          <BotonVolver onClick={() => irA('home')} />
          {(!comunicaciones || comunicaciones.length === 0) ? (
            <p className="mf-texto">No hay noticias por ahora.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* Mismo orden que el Muro (ya viene del más nuevo al más antiguo). */}
              {comunicaciones.slice(0, 15).map((c, i) => (
                <article key={c.id || i} className="mf-tarjeta">
                  {c.FECHA && <span className="mf-fecha">{c.FECHA}</span>}
                  <h3>{c.TITULO || 'Aviso'}</h3>
                  <p>{c.CUERPO_TEXTO || ''}</p>
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default ModoSimplePanel;
