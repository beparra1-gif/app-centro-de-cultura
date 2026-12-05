import { CalendarDays, CirclePlay, Clock, Edit2, MapPin, Trash2, Trophy, Users } from 'lucide-react';
import LogoAvatar from './LogoAvatar';
import { partesFechaCalendario } from '../utils/fechas';
import { absolutizarLogoUrl } from '../utils/logoResolver';
import { esEnlaceYoutube } from '../utils/contenidoMultimedia';

const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// "Domingo 29 de noviembre" leyendo la fecha calendario (en producción la
// DATE llega como medianoche UTC y new Date() en Chile daría el día anterior).
const fechaLarga = (valor) => {
  const f = partesFechaCalendario(valor);
  if (!f) return 'Fecha por confirmar';
  return `${DIAS[new Date(f.anio, f.mes - 1, f.dia).getDay()]} ${f.dia} de ${MESES[f.mes - 1]}`;
};

const SIN_MARCO = { border: 'none', background: 'transparent', boxShadow: 'none' };
const conProtocolo = (url) => (/^https?:\/\//i.test(url) ? url : `https://${url}`);

// Partido publicado antes de jugarse, con el mismo diseño que la tarjeta de
// resultado (logos grandes sin marco); luego el admin lo edita y pasa a ser
// un resultado normal. Si tiene enlace de YouTube, el botón abre la
// transmisión (en el teléfono abre la app de YouTube).
export default function ProximoPartidoCard({ partido, puedeEditar = false, onEditar, onCargarResultado, onBorrar }) {
  const femenina = String(partido.rama || '').toLowerCase().includes('femen');
  const enlace = esEnlaceYoutube(partido.linkTransmision) ? conProtocolo(partido.linkTransmision.trim()) : '';
  return (
    <article className={`pp-card ${femenina ? 'pp-femenina' : ''}`} aria-label={`Próximo partido contra ${partido.nombreRival}`}>
      <header className="pp-cabecera">
        {partido.torneoLogoUrl && (
          <LogoAvatar nombre={partido.torneo || 'Torneo'} logoUrl={partido.torneoLogoUrl} size={56} borderRadius="12px" objectFit="contain" style={SIN_MARCO} />
        )}
        <div className="pp-torneo">
          <strong>{partido.torneo || 'Competencia'}</strong>
          <span>{partido.categoria || 'General'}</span>
        </div>
        <span className="pp-rama">{partido.rama}</span>
      </header>
      {partido.aficheUrl && <img className="pp-afiche" src={absolutizarLogoUrl(partido.aficheUrl)} alt={`Afiche: ${partido.equipoLocalNombre} vs ${partido.nombreRival}`} />}
      <div className="pp-equipos">
        <div>
          <LogoAvatar nombre={partido.equipoLocalNombre} logoUrl={partido.equipoLocalLogoUrl || '/logos/club-logo.png'} size={82} borderRadius="14px" objectFit="contain" style={SIN_MARCO} />
          <strong>{partido.equipoLocalNombre}</strong>
        </div>
        <span className="pp-vs">VS</span>
        <div>
          <LogoAvatar nombre={partido.nombreRival} logoUrl={partido.rivalLogoUrl} size={82} borderRadius="14px" objectFit="contain" fallbackText={partido.nombreRival?.substring(0, 3).toUpperCase()} style={partido.rivalLogoUrl ? SIN_MARCO : undefined} />
          <strong>{partido.nombreRival}</strong>
        </div>
      </div>
      <div className="pp-estado">
        <span className="pp-etiqueta">Próximo partido</span>
        <span className="pp-cuando">
          <CalendarDays size={15} aria-hidden="true" /> {fechaLarga(partido.fechaISO)}
          {partido.hora && <><Clock size={15} aria-hidden="true" /> {partido.hora} hrs</>}
        </span>
      </div>
      {partido.ubicacion && <p className="pp-lugar"><MapPin size={15} aria-hidden="true" /> {partido.ubicacion}</p>}
      {enlace && (
        <a className="pp-youtube" href={enlace} target="_blank" rel="noopener noreferrer">
          <CirclePlay size={20} aria-hidden="true" /> Ver transmisión en YouTube
        </a>
      )}
      {puedeEditar && (
        <footer className="pp-admin">
          {partido.audienciaTexto && <span><Users size={14} aria-hidden="true" /> {partido.audienciaTexto}</span>}
          <div>
            {onCargarResultado && <button type="button" className="btn-electric tc-btn" onClick={() => onCargarResultado(partido)}><Trophy size={14} /> Cargar resultado</button>}
            <button type="button" className="btn-secondary tc-btn" onClick={() => onEditar?.(partido)}><Edit2 size={14} /> Editar partido</button>
            <button type="button" className="btn-secondary tc-btn" onClick={() => onBorrar?.(partido.id)} aria-label="Borrar partido"><Trash2 size={14} /></button>
          </div>
        </footer>
      )}
    </article>
  );
}
