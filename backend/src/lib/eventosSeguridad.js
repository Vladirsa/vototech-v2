import { query } from '../db/pool.js';

/**
 * 🔒 BITÁCORA DE SEGURIDAD DE LA PLATAFORMA
 *
 * Guarda eventos que NO pertenecen a una campaña (por ejemplo, alguien
 * probando la clave de administrador de VotoTech). Las otras bitácoras
 * (auditoria y registro_accesos) exigen una campaña, por eso esta es aparte.
 *
 * La tabla se crea sola la primera vez que se necesita; no hay que correr
 * ningún SQL a mano. Si algo falla, NUNCA detiene la petición real.
 */
let tablaLista = null;
function asegurarTabla() {
  if (!tablaLista) {
    tablaLista = query(`
      CREATE TABLE IF NOT EXISTS eventos_seguridad (
        id        BIGSERIAL PRIMARY KEY,
        tipo      VARCHAR(60) NOT NULL,
        ip        VARCHAR(45),
        detalle   JSONB,
        creado_en TIMESTAMPTZ DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_eventos_seguridad_fecha ON eventos_seguridad(creado_en DESC);
    `).catch((e) => { tablaLista = null; throw e; });
  }
  return tablaLista;
}

export async function registrarEventoSeguridad({ tipo, ip, detalle }) {
  try {
    await asegurarTabla();
    await query(
      'INSERT INTO eventos_seguridad (tipo, ip, detalle) VALUES ($1,$2,$3)',
      [String(tipo).slice(0, 60), String(ip || '').slice(0, 45), detalle ? JSON.stringify(detalle) : null]
    );
  } catch (e) {
    console.error('⚠️ No se pudo guardar el evento de seguridad:', e.message);
  }
}
