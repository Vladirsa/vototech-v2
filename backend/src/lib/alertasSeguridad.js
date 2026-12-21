import { Resend } from 'resend';
import { query } from '../db/pool.js';
import { registrarEventoSeguridad } from './eventosSeguridad.js';

/**
 * 🔒 ALERTAS AUTOMÁTICAS DE SEGURIDAD
 *
 * Cada 5 minutos revisa las bitácoras que ya existen y, si ve algo raro,
 * te manda UN correo con el resumen (solo si pusiste ALERTAS_EMAIL en Render).
 * Sin ALERTAS_EMAIL no manda correo, pero igual deja la alerta guardada en la
 * tabla eventos_seguridad.
 *
 * Reglas (todas sobre ventanas de tiempo cortas, para no mandar ruido):
 *  1. Una cuenta con 5 o más contraseñas incorrectas en 10 minutos.
 *  2. Una IP con 20 o más contraseñas incorrectas en 10 minutos.
 *  3. Entrada correcta justo después de 5 o más fallos de esa cuenta (cuenta adivinada).
 *  4. Cualquier clave de super admin incorrecta o IP bloqueada.
 *  5. La misma persona con 3 o más descargas (Excel / respaldo) en 60 minutos.
 *  6. La misma persona con 3 o más cambios de rol/activación en 30 minutos.
 *
 * Una misma alerta no se repite durante 60 minutos. Si algo falla aquí, NUNCA
 * se detiene el sistema.
 */

export const REGLAS = [
  {
    id: 'cuenta_fuerza_bruta',
    titulo: 'Posible adivinación de contraseña en una cuenta',
    sql: `SELECT a.usuario_id::text AS clave, COUNT(*)::int AS n, MAX(u.nombre) AS quien, MAX(a.ip) AS ip
          FROM registro_accesos a JOIN usuarios u ON u.id=a.usuario_id
          WHERE a.pagina='login_fallido' AND a.creado_en > now() - interval '10 minutes'
          GROUP BY a.usuario_id HAVING COUNT(*) >= 5`,
    texto: (f) => `${f.n} contraseñas incorrectas en 10 min para la cuenta de ${f.quien} (última IP ${f.ip}).`,
  },
  {
    id: 'ip_fuerza_bruta',
    titulo: 'Una IP está probando muchas contraseñas',
    sql: `SELECT ip AS clave, COUNT(*)::int AS n, COUNT(DISTINCT usuario_id)::int AS cuentas
          FROM registro_accesos
          WHERE pagina='login_fallido' AND creado_en > now() - interval '10 minutes' AND ip IS NOT NULL
          GROUP BY ip HAVING COUNT(*) >= 20`,
    texto: (f) => `La IP ${f.clave} falló ${f.n} veces en 10 min sobre ${f.cuentas} cuenta(s).`,
  },
  {
    id: 'entrada_tras_fallos',
    titulo: 'Entrada correcta justo después de muchos fallos',
    sql: `SELECT ok.usuario_id::text AS clave, MAX(u.nombre) AS quien, MAX(ok.ip) AS ip, COUNT(DISTINCT f.id)::int AS n
          FROM registro_accesos ok
          JOIN usuarios u ON u.id=ok.usuario_id
          JOIN registro_accesos f ON f.usuario_id=ok.usuario_id AND f.pagina='login_fallido'
               AND f.creado_en BETWEEN ok.creado_en - interval '15 minutes' AND ok.creado_en
          WHERE ok.pagina IN ('login_ok','login_2fa_ok') AND ok.creado_en > now() - interval '10 minutes'
          GROUP BY ok.usuario_id HAVING COUNT(DISTINCT f.id) >= 5`,
    texto: (f) => `${f.quien} entró desde ${f.ip} después de ${f.n} intentos fallidos. Confirma con la persona que fue ella.`,
  },
  {
    id: 'superadmin',
    titulo: 'Intento de entrar al panel de administración de VotoTech',
    sql: `SELECT ip AS clave, COUNT(*)::int AS n, MAX(tipo) AS tipo
          FROM eventos_seguridad
          WHERE tipo IN ('superadmin_clave_incorrecta','superadmin_ip_bloqueada') AND creado_en > now() - interval '10 minutes'
          GROUP BY ip`,
    texto: (f) => `La IP ${f.clave} tuvo ${f.n} intento(s) con clave de super admin incorrecta o bloqueada.`,
  },
  {
    id: 'descargas_masivas',
    titulo: 'Varias descargas de información en poco tiempo',
    sql: `SELECT usuario_id::text AS clave, COUNT(*)::int AS n, MAX(usuario_nombre) AS quien, MAX(ip) AS ip
          FROM auditoria
          WHERE accion IN ('exportar','descargar') AND creado_en > now() - interval '60 minutes'
          GROUP BY usuario_id HAVING COUNT(*) >= 3`,
    texto: (f) => `${f.quien} hizo ${f.n} descargas en 60 min (IP ${f.ip}).`,
  },
  {
    id: 'cambios_de_rol',
    titulo: 'Varios cambios de rol o activación seguidos',
    sql: `SELECT usuario_id::text AS clave, COUNT(*)::int AS n, MAX(usuario_nombre) AS quien
          FROM auditoria
          WHERE tabla='usuarios' AND accion='editar' AND creado_en > now() - interval '30 minutes'
          GROUP BY usuario_id HAVING COUNT(*) >= 3`,
    texto: (f) => `${f.quien} cambió el rol o el estado de ${f.n} personas en 30 min.`,
  },
];

const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Evalúa las reglas y devuelve solo las alertas NUEVAS (que no se avisaron en la última hora). */
export async function evaluarAlertas(consultar = query) {
  const nuevas = [];
  for (const regla of REGLAS) {
    let filas = [];
    try {
      filas = (await consultar(regla.sql)).rows;
    } catch (e) {
      // Si una tabla aún no existe (por ejemplo, nadie ha tocado la auditoría), se omite esa regla.
      continue;
    }
    for (const f of filas) {
      const tipo = `alerta:${regla.id}:${f.clave}`.slice(0, 60);
      const ya = await consultar(
        `SELECT 1 FROM eventos_seguridad WHERE tipo=$1 AND creado_en > now() - interval '60 minutes' LIMIT 1`, [tipo]
      );
      if (ya.rows[0]) continue;
      nuevas.push({ regla: regla.id, titulo: regla.titulo, texto: regla.texto(f), tipo });
    }
  }
  return nuevas;
}

export async function revisarAlertasSeguridad() {
  try {
    // La tabla se crea sola con la primera escritura.
    await registrarEventoSeguridad({ tipo: 'revision_alertas', ip: '', detalle: null });
    await query(`DELETE FROM eventos_seguridad WHERE tipo='revision_alertas'`);
    const nuevas = await evaluarAlertas();
    if (nuevas.length === 0) return nuevas;
    for (const a of nuevas) {
      await registrarEventoSeguridad({ tipo: a.tipo, ip: '', detalle: { titulo: a.titulo, texto: a.texto } });
      console.warn(`🚨 ALERTA DE SEGURIDAD — ${a.titulo}: ${a.texto}`);
    }
    const para = process.env.ALERTAS_EMAIL;
    if (para && process.env.RESEND_API_KEY) {
      const resend = new Resend(process.env.RESEND_API_KEY);
      await resend.emails.send({
        from: process.env.RESEND_FROM || 'VotoTech <onboarding@resend.dev>',
        to: para.split(',').map((x) => x.trim()).filter(Boolean),
        subject: `🚨 VotoTech: ${nuevas.length} alerta(s) de seguridad`,
        html: `<div style="font-family:Arial,sans-serif;max-width:560px;color:#1e293b">
          <h2 style="color:#b91c1c">Alertas de seguridad</h2>
          ${nuevas.map((a) => `<p><b>${esc(a.titulo)}</b><br>${esc(a.texto)}</p>`).join('')}
          <p style="color:#64748b;font-size:12px">Qué hacer: si no reconoces la actividad, desactiva a la persona en Estructura (cierra sus sesiones al instante) o cambia JWT_SECRET en Render para cerrar TODAS las sesiones.</p></div>`,
      });
    }
    return nuevas;
  } catch (e) {
    console.error('⚠️ Revisión de alertas de seguridad falló (el sistema sigue):', e.message);
    return [];
  }
}
