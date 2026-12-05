import { useEffect, useRef, useState } from 'react';
import { FileDown, Megaphone, Trash2 } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import { confirmAction } from '../utils/confirmDialog';
import { absolutizarLogoUrl } from '../utils/logoResolver';

// Como imagen suelta, un SVG sin xmlns no carga (en la página sí se ve).
const svgConXmlns = (svg) => {
  const copia = svg.cloneNode(true);
  copia.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  return copia.outerHTML;
};

// Carga una imagen (logo o SVG del QR) y la pasa a PNG para jsPDF.
const imagenComoPng = (src, lado) => new Promise((resolve, reject) => {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    const ancho = lado || img.naturalWidth || 300;
    const alto = lado || img.naturalHeight || 300;
    const canvas = Object.assign(document.createElement('canvas'), { width: ancho, height: alto });
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 0, 0, ancho, alto);
    resolve({ dataUrl: canvas.toDataURL('image/png'), ancho, alto });
  };
  img.onerror = () => reject(new Error('No se pudo cargar la imagen.'));
  img.src = src;
});

// Avisos del torneo (salen arriba del muro) y QR imprimible que abre directo
// el acceso con club + RUT.
export default function TorneoAvisosQR({ torneo }) {
  const idTorneo = torneo.id_torneo;
  const [avisos, setAvisos] = useState([]);
  const [texto, setTexto] = useState('');
  const [importante, setImportante] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const qrRef = useRef(null);
  const [generando, setGenerando] = useState(false);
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

  // PDF armado dentro de la app (sin abrir otra ventana: en el iPhone esa
  // ventana no tenía cómo volver). Se comparte (Guardar en Archivos, Imprimir,
  // WhatsApp) o se descarga.
  const descargarQR = async () => {
    setGenerando(true);
    try {
      const { jsPDF } = await import('jspdf');
      const doc = new jsPDF({ unit: 'pt', format: 'a4' });
      const ancho = doc.internal.pageSize.getWidth();
      let y = 60;
      const logo = torneo.logo_url ? await imagenComoPng(absolutizarLogoUrl(torneo.logo_url)).catch(() => null) : null;
      if (logo) {
        const alto = 100;
        const w = Math.min(300, alto * (logo.ancho / logo.alto));
        doc.addImage(logo.dataUrl, 'PNG', (ancho - w) / 2, y, w, alto);
        y += alto + 30;
      }
      doc.setTextColor(11, 26, 51);
      doc.setFont('helvetica', 'bold').setFontSize(30);
      doc.splitTextToSize(torneo.nombre_torneo || 'Torneo', ancho - 80).forEach((l) => { doc.text(l, ancho / 2, y, { align: 'center' }); y += 34; });
      doc.setFontSize(18).text('Fixture, resultados, votaciones y fotos', ancho / 2, y, { align: 'center' });
      y += 24;
      const qr = await imagenComoPng(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgConXmlns(qrRef.current?.querySelector('svg')))}`, 1000);
      doc.addImage(qr.dataUrl, 'PNG', (ancho - 300) / 2, y, 300, 300);
      y += 340;
      doc.setFont('helvetica', 'normal').setFontSize(16);
      ['1. Escanea el código con la cámara del celular.', '2. Elige tu club.', '3. Entra con tu RUT.'].forEach((l) => { doc.text(l, 110, y); y += 26; });
      doc.setFontSize(11).setTextColor(85, 85, 85).text(enlace, ancho / 2, y + 14, { align: 'center' });

      const nombre = `QR ${torneo.nombre_torneo || 'torneo'}.pdf`.replace(/[\\/:*?"<>|]/g, '');
      const archivo = new File([doc.output('blob')], nombre, { type: 'application/pdf' });
      if (navigator.canShare?.({ files: [archivo] })) {
        try { await navigator.share({ files: [archivo], title: nombre }); return; } catch (e) { if (e?.name === 'AbortError') return; }
      }
      doc.save(nombre);
    } catch (err) {
      showToast({ message: err.message || 'No se pudo generar el PDF del QR.', type: 'error' });
    } finally {
      setGenerando(false);
    }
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
      <button type="button" className="btn-secondary mt-10" style={{ width: 'auto' }} onClick={descargarQR} disabled={generando}><FileDown size={16} /> {generando ? 'Generando PDF…' : 'Descargar afiche PDF con QR'}</button>
    </div>
  );
}
