import { useEffect, useRef } from 'react';

// Llave PÚBLICA del sitio (Cloudflare Turnstile). Si no existe, el CAPTCHA no se muestra
// y los formularios funcionan igual que antes.
export const TURNSTILE_SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY || '';
export const CAPTCHA_ACTIVO = !!TURNSTILE_SITE_KEY;

let cargaScript = null;
function cargarScript() {
  if (window.turnstile) return Promise.resolve();
  if (!cargaScript) {
    cargaScript = new Promise((resolver, rechazar) => {
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.onload = resolver;
      s.onerror = () => { cargaScript = null; rechazar(new Error('turnstile')); };
      document.head.appendChild(s);
    });
  }
  return cargaScript;
}

/**
 * Casilla "no soy un robot". Entrega el código con onToken(codigo).
 * Cada código sirve UNA vez: si el formulario falla, sube `reinicio` en 1 para pedir otro.
 */
export default function Turnstile({ onToken, reinicio = 0 }) {
  const caja = useRef(null);
  const idWidget = useRef(null);

  useEffect(() => {
    if (!CAPTCHA_ACTIVO || !caja.current) return undefined;
    let vivo = true;
    cargarScript().then(() => {
      if (!vivo || !caja.current || !window.turnstile) return;
      onToken('');
      idWidget.current = window.turnstile.render(caja.current, {
        sitekey: TURNSTILE_SITE_KEY,
        theme: 'dark',
        callback: (t) => onToken(t),
        'expired-callback': () => onToken(''),
        'error-callback': () => onToken(''),
      });
    }).catch(() => {});
    return () => {
      vivo = false;
      if (idWidget.current != null && window.turnstile) { try { window.turnstile.remove(idWidget.current); } catch { /* sin widget */ } }
      idWidget.current = null;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reinicio]);

  if (!CAPTCHA_ACTIVO) return null;
  return <div ref={caja} className="flex justify-center my-2" />;
}
