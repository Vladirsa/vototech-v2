import { Resend } from 'resend';
import { aMXN } from './cotizacion.js';

const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Manda por correo la liga de la cotización. Si no hay RESEND_API_KEY no hace nada (y lo dice). */
export async function enviarCorreoCotizacion({ para, nombre, urlPagina, urlPdf, basico, premium, territorio }) {
  if (!process.env.RESEND_API_KEY) return { enviado: false, motivo: 'sin_resend' };
  const resend = new Resend(process.env.RESEND_API_KEY);
  try {
    await resend.emails.send({
      from: process.env.RESEND_FROM || 'VotoTech <onboarding@resend.dev>',
      to: para,
      subject: 'Tu cotización de VotoTech',
      html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#1e293b">
        <h2 style="color:#1e1b4b">Hola ${esc(String(nombre).split(' ')[0])}, aquí está tu cotización</h2>
        <p>Preparamos tu propuesta para <b>${esc(territorio)}</b>:</p>
        <ul><li>Plan Básico: <b>${esc(aMXN(basico))}</b> al mes</li><li>Plan Premium: <b>${esc(aMXN(premium))}</b> al mes</li></ul>
        <p><a href="${esc(urlPagina)}" style="background:#4338ca;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Ver mi cotización</a></p>
        <p><a href="${esc(urlPdf)}">Descargar el PDF</a></p>
        <p style="color:#94a3b8;font-size:11px">Es un estimado con vigencia de 15 días. Si no pediste esta cotización, ignora este correo.</p></div>`,
    });
    return { enviado: true };
  } catch (e) {
    return { enviado: false, motivo: 'error_resend' };
  }
}
