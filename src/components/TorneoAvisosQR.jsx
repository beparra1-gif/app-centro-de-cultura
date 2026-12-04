import { useEffect, useRef, useState } from 'react';
import { Megaphone, Printer, Trash2 } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import { confirmAction } from '../utils/confirmDialog';
import { absolutizarLogoUrl } from '../utils/logoResolver';

const escaparHtml = (t) => String(t || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Avisos del torneo (salen arriba del muro) y QR imprimible que abre directo
// el acceso con club + RUT.
export default function TorneoAvisosQR({ torneo }) {
  const idTorneo = torneo.id_torneo;
  const [avisos, setAvisos] = useState([]);
  const [texto, setTexto] = useState('');
  const [importante, setImportante] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const qrRef = useRef(null);
  const enlace = `${window.location.origin}/?torneo=${idTorneo}`;

  const cargar = () => api.torneosAPI.muro(idTorneo).then((d) => setAvisos(d.avisos || [])).catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { cargar(); }, [idTorneo]);

  const publicar = async (e) => {
    e.preventDefault();
    if (!texto.trim()) return;
    setEnviando(true);
    try {
      await api.torneosAPI.avisos.create(idTorneo, texto.trim(), importante);
      setTexto('');
      setImportante(false);
      showToast({ message: 'Aviso publicado en el muro del torneo.', type: 'success' });
      cargar();
    } catch (err) {
      showToast({ message: err.message, type: 'error' });
    } finally {
      setEnviando(false);
    }
  };

  const borrar = async (a) => {
    if (!(await confirmAction({ title: 'Borrar aviso', message: `¿Borrar el aviso "${a.texto.slice(0, 60)}"?`, confirmText: 'Borrar', danger: true }))) return;
    try {
      await api.torneosAPI.avisos.remove(idTorneo, a.id);
      cargar();
    } catch (err) {
      showToast({ message: err.message, type: 'error' });
    }
  };

  const imprimirQR = () => {
    const svg = qrRef.current?.querySelector('svg')?.outerHTML || '';
    const ventana = window.open('', '_blank');
    if (!ventana) { showToast({ message: 'Permite las ventanas emergentes para imprimir.', type: 'error' }); return; }
    const logo = torneo.logo_url ? `<img src="${escaparHtml(absolutizarLogoUrl(torneo.logo_url))}" alt="" style="height:120px;object-fit:contain" />` : '';
    ventana.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>QR ${escaparHtml(torneo.nombre_torneo)}</title>
      <style>body{font-family:Arial,sans-serif;text-align:center;margin:0;padding:40px 24px;color:#0b1a33}
      h1{font-size:40px;margin:16px 0 4px}h2{font-size:26px;margin:0 0 28px;font-weight:600}
      .qr svg{width:420px;height:420px}.pasos{font-size:22px;line-height:1.6;margin:28px auto 0;max-width:620px;text-align:left}
      .url{font-size:16px;color:#555;margin-top:18px;word-break:break-all}</style></head><body>
      ${logo}<h1>${escaparHtml(torneo.nombre_torneo)}</h1><h2>Fixture, resultados, votaciones y fotos</h2>
      <div class="qr">${svg}</div>
      <ol class="pasos"><li>Escanea el código con la cámara del celular.</li><li>Elige tu club.</li><li>Entra con tu RUT.</li></ol>
      <p class="url">${escaparHtml(enlace)}</p>
      <script>window.onload=function(){setTimeout(function(){window.print()},300)}</script></body></html>`);
    ventana.document.close();
  };

  return (
    <div>
      <h4 style={{ marginTop: 0 }}><Megaphone size={16} /> Avisos del torneo</h4>
      <p className="text-caption">Salen arriba del muro del torneo (por ejemplo: cambio de horario o de cancha).</p>
      <form onSubmit={publicar} style={{ display: 'grid', gap: '8px' }}>
        <textarea className="form-input" rows={2} maxLength={500} placeholder="Ej: El partido U-15 de las 11:00 se juega en la cancha 2." value={texto} onChange={(e) => setTexto(e.target.value)} />
        <label style={{ display: 'flex', gap: '8px', alignItems: 'center', fontWeight: 700 }}>
          <input type="checkbox" checked={importante} onChange={(e) => setImportante(e.target.checked)} /> Importante (se destaca en rojo)
        </label>
        <button type="submit" className="btn-electric" disabled={enviando || !texto.trim()}>{enviando ? 'Publicando...' : 'Publicar aviso'}</button>
      </form>
      {avisos.map((a) => (
        <div key={a.id} className={`tm-aviso ${a.importante ? 'importante' : ''}`} style={{ marginTop: '8px' }}>
          <span style={{ flex: 1 }}>{a.texto}</span>
          <button type="button" className="btn-secondary" style={{ width: 'auto', padding: '6px 8px' }} aria-label="Borrar aviso" onClick={() => borrar(a)}><Trash2 size={16} /></button>
        </div>
      ))}

      <h4 style={{ marginTop: '24px' }}>QR de acceso</h4>
      <p className="text-caption">Imprímelo para el gimnasio y las graderías: abre directo el ingreso con club + RUT.</p>
      {!torneo.mostrar_en_portada && (
        <p className="text-caption" style={{ color: 'var(--rojo-error, #b91c1c)', fontWeight: 700 }}>
          Ojo: el torneo no está marcado "Mostrar en la portada", así que el QR todavía no abre el acceso.
        </p>
      )}
      <div ref={qrRef} style={{ display: 'flex', justifyContent: 'center', background: '#fff', padding: '12px', borderRadius: 'var(--radius-md)', width: 'fit-content' }}>
        <QRCodeSVG value={enlace} size={180} level="M" includeMargin />
      </div>
      <button type="button" className="btn-secondary mt-10" style={{ width: 'auto' }} onClick={imprimirQR}><Printer size={16} /> Imprimir afiche con QR</button>
    </div>
  );
}
