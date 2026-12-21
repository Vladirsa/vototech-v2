import { registrarEventoSeguridad } from './eventosSeguridad.js';

/**
 * 🔒 CAPTCHA DE CLOUDFLARE (Turnstile) para los formularios públicos.
 *
 * Cómo se activa (los dos pasos van juntos; mientras no los hagas, todo sigue como hoy):
 *   1. En Vercel: variable VITE_TURNSTILE_SITE_KEY (la llave PÚBLICA del sitio).
 *   2. En Render: variable TURNSTILE_OBLIGATORIO = true
 *      (el secreto CLOUDFLARE_TURNSTILE_SECRET ya está en Render).
 *
 * Si TURNSTILE_OBLIGATORIO no es "true" no se exige nada. Si Cloudflare no responde
 * (caída de red) se deja pasar la solicitud y se anota; así una falla de ellos no tumba
 * tus formularios de ventas.
 */
const URL_VERIFICACION = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export function turnstileObligatorio() {
  return process.env.TURNSTILE_OBLIGATORIO === 'true' && !!process.env.CLOUDFLARE_TURNSTILE_SECRET;
}

/** Devuelve true si la persona pasó el CAPTCHA (o si no se exige). */
export async function verificarTurnstile(token, ip, peticion = fetch) {
  if (!turnstileObligatorio()) return true;
  if (!token || typeof token !== 'string' || token.length > 2048) return false;
  try {
    const cuerpo = new URLSearchParams({ secret: process.env.CLOUDFLARE_TURNSTILE_SECRET, response: token });
    if (ip) cuerpo.set('remoteip', ip);
    const r = await peticion(URL_VERIFICACION, { method: 'POST', body: cuerpo, signal: AbortSignal.timeout(5000) });
    const datos = await r.json();
    return datos.success === true;
  } catch (e) {
    console.error('⚠️ Turnstile no respondió, se deja pasar la solicitud:', e.message);
    registrarEventoSeguridad({ tipo: 'turnstile_sin_respuesta', ip, detalle: { error: String(e.message).slice(0, 120) } });
    return true;
  }
}

/** Middleware: úsalo antes del manejador de cada formulario público. */
export async function exigirTurnstile(req, res, next) {
  if (!turnstileObligatorio()) return next();
  const ok = await verificarTurnstile(req.headers['x-turnstile-token'], req.ip);
  if (ok) return next();
  registrarEventoSeguridad({ tipo: 'turnstile_rechazado', ip: req.ip, detalle: { ruta: req.originalUrl.split('?')[0].slice(0, 120) } });
  return res.status(403).json({ ok: false, error: 'No pudimos comprobar que eres una persona. Recarga la página e inténtalo de nuevo.' });
}
