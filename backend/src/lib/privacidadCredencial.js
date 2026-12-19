import { query } from '../db/pool.js';

/**
 * 🆕 PRIVACIDAD — FOTOS DE CREDENCIAL PARA VOTAR (auditoría AUD-2026-12-01, hallazgo A4)
 *
 * La credencial del INE es un dato de identificación delicado. Hay dos
 * funciones del sistema que la tocan, y las dos quedan APAGADAS por
 * defecto en cada campaña:
 *
 *  1. foto_credencial_afiliacion — que el ciudadano pueda subir la foto
 *     de su credencial en el formulario público de afiliación. Esas
 *     fotos SÍ se guardan.
 *  2. lectura_credencial_ia — que el promotor tome una foto de la
 *     credencial para que la inteligencia artificial llene el formulario.
 *     La foto NO se guarda, pero sí se envía a un servicio externo.
 *
 * Solo el candidato o el jefe de campaña las pueden encender, aceptando
 * expresamente que la campaña es la responsable de esos datos. Queda
 * registrado quién lo cambió y cuándo.
 *
 * Las columnas se crean solas la primera vez (no hay que correr SQL).
 */
let columnasListas = false;
export async function asegurarColumnasPrivacidad() {
  if (columnasListas) return;
  await query(`ALTER TABLE campanas
    ADD COLUMN IF NOT EXISTS foto_credencial_afiliacion BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS lectura_credencial_ia BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS credencial_cambio_por UUID,
    ADD COLUMN IF NOT EXISTS credencial_cambio_en TIMESTAMPTZ`);
  columnasListas = true;
}

/** Lee los dos permisos de una campaña. Si algo falla, responde "apagado" (lo seguro). */
export async function leerPrivacidadCredencial(campanaId) {
  try {
    await asegurarColumnasPrivacidad();
    const r = await query(
      'SELECT foto_credencial_afiliacion, lectura_credencial_ia, credencial_cambio_en FROM campanas WHERE id=$1',
      [campanaId]
    );
    const c = r.rows[0] || {};
    return {
      foto_credencial_afiliacion: c.foto_credencial_afiliacion === true,
      lectura_credencial_ia: c.lectura_credencial_ia === true,
      cambiado_en: c.credencial_cambio_en || null,
    };
  } catch (e) {
    console.error('No se pudieron leer los permisos de credencial:', e.message);
    return { foto_credencial_afiliacion: false, lectura_credencial_ia: false, cambiado_en: null };
  }
}

/** Guarda los permisos. Devuelve cómo quedaron. */
export async function guardarPrivacidadCredencial(campanaId, usuarioId, cambios) {
  await asegurarColumnasPrivacidad();
  const columnas = [], valores = [];
  let i = 1;
  for (const campo of ['foto_credencial_afiliacion', 'lectura_credencial_ia']) {
    if (typeof cambios[campo] === 'boolean') { columnas.push(`${campo}=$${i++}`); valores.push(cambios[campo]); }
  }
  if (columnas.length === 0) return leerPrivacidadCredencial(campanaId);
  const esUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(usuarioId || ''));
  columnas.push(`credencial_cambio_por=$${i++}`); valores.push(esUuid ? usuarioId : null);
  columnas.push('credencial_cambio_en=now()');
  valores.push(campanaId);
  await query(`UPDATE campanas SET ${columnas.join(', ')} WHERE id=$${i}`, valores);
  return leerPrivacidadCredencial(campanaId);
}
