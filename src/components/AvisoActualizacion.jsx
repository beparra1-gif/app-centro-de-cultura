import { useEffect } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';

// Cada deploy publica un service worker nuevo. El navegador solo lo busca al
// recargar, así que una app abierta (o instalada) se quedaba en la versión
// vieja: se revisa cada minuto y al volver a la pestaña.
const CADA_MS = 60 * 1000;
// Recién abierta no hay nada escrito que perder: se aplica sin preguntar.
const RECIEN_ABIERTA_MS = 15 * 1000;

export default function AvisoActualizacion() {
  const { needRefresh: [hayNueva], updateServiceWorker } = useRegisterSW({
    immediate: true,
    onRegisteredSW(_url, registro) {
      if (!registro) return;
      const revisar = () => { if (navigator.onLine) registro.update().catch(() => {}); };
      setInterval(revisar, CADA_MS);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') revisar();
      });
    },
  });

  useEffect(() => {
    if (!hayNueva) return undefined;
    const aplicar = () => updateServiceWorker(true);
    // Sin cortar a nadie a mitad de un formulario: se actualiza al abrir, o
    // cuando la app queda en segundo plano; mientras tanto, el aviso.
    if (document.visibilityState === 'hidden' || performance.now() < RECIEN_ABIERTA_MS) {
      aplicar();
      return undefined;
    }
    const alOcultar = () => { if (document.visibilityState === 'hidden') aplicar(); };
    document.addEventListener('visibilitychange', alOcultar);
    return () => document.removeEventListener('visibilitychange', alOcultar);
  }, [hayNueva, updateServiceWorker]);

  if (!hayNueva) return null;
  return (
    <div className="aviso-actualizacion" role="status">
      <span>Hay una versión nueva de la app</span>
      <button type="button" onClick={() => updateServiceWorker(true)}>Actualizar</button>
    </div>
  );
}
