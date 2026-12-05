import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { QRCodeSVG } from 'qrcode.react';
import { Camera, QrCode, User, X } from 'lucide-react';
import * as api from '../api/client';
import LogoAvatar from './LogoAvatar';
import { showToast } from '../utils/toast';
import { resolverUrlFoto } from '../utils/tarjetaColeccionable';
import { estiloTema, temaDeEquipo } from '../utils/coloresEquipo';
import useModalAccesible from '../utils/useModalAccesible';

const SIN_MARCO = { border: 'none', background: 'transparent', boxShadow: 'none' };

// 12345678K -> 12.345.678-K (el servidor guarda el RUT sin puntos ni guion).
const rutLegible = (rut = '') => {
  const limpio = String(rut).replace(/[^0-9kK]/g, '').toUpperCase();
  if (limpio.length < 2) return limpio;
  return `${limpio.slice(0, -1).replace(/\B(?=(\d{3})+(?!\d))/g, '.')}-${limpio.slice(-1)}`;
};

// Fotos del teléfono pesan varios MB: se achican a 800px en JPEG antes de subir.
const achicarFoto = (archivo) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => {
    const escala = Math.min(1, 800 / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * escala);
    canvas.height = Math.round(img.height * escala);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(img.src);
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('No se pudo leer la foto.'))), 'image/jpeg', 0.85);
  };
  img.onerror = () => reject(new Error('No se pudo leer la foto.'));
  img.src = URL.createObjectURL(archivo);
});

// Pase del torneo (sesión club + RUT): foto que sube la misma persona y QR de
// asistencia con RUT, nombre y club. Sin tarjeta coleccionable.
export default function PaseTorneoPanel({ usuarioAutenticado }) {
  const idTorneo = usuarioAutenticado.id_torneo;
  const participaciones = usuarioAutenticado.participaciones || [];
  const principal = participaciones[0] || {};
  const [foto, setFoto] = useState(principal.foto_url || '');
  const [subiendo, setSubiendo] = useState(false);
  const [verQr, setVerQr] = useState(false);
  const inputFoto = useRef(null);
  useModalAccesible(verQr, () => setVerQr(false));

  const sesion = api.torneosAPI.conSesion(usuarioAutenticado.torneo_token);
  useEffect(() => {
    let activo = true;
    sesion.miSesion(idTorneo).then((s) => { if (activo && s?.participaciones?.[0]?.foto_url) setFoto(s.participaciones[0].foto_url); }).catch(() => {});
    return () => { activo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idTorneo]);

  const nombre = principal.nombre || usuarioAutenticado.nombre || 'Participante';
  const club = principal.nombre_equipo || usuarioAutenticado.club_nombre || '';
  const rut = rutLegible(principal.rut);
  const categorias = [...new Set(participaciones.map((p) => p.categoria).filter(Boolean))].join(' · ');
  const puedeSubirFoto = participaciones.some((p) => p.id);
  const qrPayload = JSON.stringify({ tipo: 'asistencia_torneo', torneo: idTorneo, rut, nombre, club });

  const subirFoto = async (e) => {
    const archivo = e.target.files?.[0];
    e.target.value = '';
    if (!archivo) return;
    setSubiendo(true);
    try {
      const formData = new FormData();
      formData.append('archivo', await achicarFoto(archivo), 'foto-pase.jpg');
      const r = await sesion.subirMiFoto(idTorneo, formData);
      setFoto(r.foto_url);
      showToast({ message: 'Foto actualizada.', type: 'success' });
    } catch (error) {
      showToast({ message: error.message || 'No se pudo subir la foto.', type: 'error' });
    } finally {
      setSubiendo(false);
    }
  };

  return (
    <div className="mt-20">
      <section className="pt-pase" style={estiloTema(temaDeEquipo(principal))} aria-label="Pase del torneo">
        <div className="pt-pase-top">
          <span>{usuarioAutenticado.torneo_nombre || 'Torneo'}</span>
          <span className="pt-pase-tipo">{principal.tipo === 'staff' ? 'Staff' : 'Jugador'}</span>
        </div>
        <div className="pt-pase-foto">
          {foto ? <img src={resolverUrlFoto(foto)} alt={`Foto de ${nombre}`} /> : <span><User size={34} /> Sin foto</span>}
          {puedeSubirFoto && (
            <button type="button" className="pt-pase-camara" onClick={() => inputFoto.current?.click()} disabled={subiendo} aria-label={foto ? 'Cambiar foto' : 'Subir foto'}>
              <Camera size={18} />
            </button>
          )}
          <input ref={inputFoto} type="file" accept="image/*" hidden onChange={subirFoto} data-testid="pase-foto-input" />
        </div>
        <h2>{nombre}</h2>
        <p className="pt-pase-rut">RUT {rut}</p>
        <div className="pt-pase-club">
          <LogoAvatar nombre={club} logoUrl={principal.logo_url} tipo="club" size={44} borderRadius="10px" objectFit="contain" style={principal.logo_url ? SIN_MARCO : undefined} />
          <div><strong>{club}</strong>{categorias && <span>{categorias}{principal.numero ? ` · N° ${principal.numero}` : ''}</span>}</div>
        </div>
        {subiendo && <p className="pt-pase-estado">Subiendo foto…</p>}
        {!foto && puedeSubirFoto && !subiendo && (
          <button type="button" className="btn-secondary pt-pase-subir" onClick={() => inputFoto.current?.click()}>
            <Camera size={16} /> Subir mi foto
          </button>
        )}
      </section>

      <button type="button" className="btn-electric pt-pase-qr" onClick={() => setVerQr(true)}>
        <QrCode size={20} /> QR asistencia
      </button>

      {verQr && createPortal(
        <div className="attendance-overlay" role="dialog" aria-modal="true" aria-label="QR de asistencia" onClick={() => setVerQr(false)}>
          <div className="attendance-card" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="attendance-close" onClick={() => setVerQr(false)} aria-label="Cerrar"><X size={18} /></button>
            <div className="attendance-eyebrow">Credencial de asistencia</div>
            {foto && <img className="pt-qr-foto" src={resolverUrlFoto(foto)} alt="" />}
            <h3>{nombre}</h3>
            <div className="attendance-meta">
              <span>RUT {rut}</span>
              <span>{club}</span>
              {categorias && <span>{categorias}</span>}
            </div>
            <div className="attendance-qr-wrap">
              <QRCodeSVG value={qrPayload} size={178} bgColor="#FFFFFF" fgColor="#0D2244" level="M" includeMargin />
            </div>
            <p>Presenta este QR en la mesa para registrar tu asistencia.</p>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
