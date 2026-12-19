import crypto from 'crypto';
import { query } from '../db/pool.js';
import { borrarPrivado } from './almacenamientoPrivado.js';
import { registrarAuditoria } from './auditoria.js';

/**
 * 🆕 BAJA DE DATOS DE UN CIUDADANO (auditoría AUD-2026-12-01, hallazgo A6)
 *
 * Cuando una persona pide que se borren sus datos, la campaña tiene que
 * poder hacerlo de verdad. Este módulo:
 *
 *  1. Borra el registro de la persona y sus notas de conversación.
 *  2. Borra las fotos de su credencial, si las había.
 *  3. Limpia el historial de cambios que guardaba sus datos anteriores.
 *  4. Si fue la persona quien lo pidió, deja su teléfono en la lista de
 *     "no volver a registrar", para que nadie del equipo la capture otra
 *     vez. El teléfono NO se guarda tal cual: se guarda una huella
 *     (un código que no se puede leer) que solo sirve para comparar.
 *  5. Deja constancia de quién hizo la baja, cuándo y por qué, sin
 *     guardar ningún dato de la persona.
 *
 * La tabla se crea sola la primera vez (no hay que correr SQL).
 */
export const MOTIVOS_BAJA = {
  solicitud_titular: 'La persona pidió que se borraran sus datos',
  duplicado: 'Registro duplicado',
  error_captura: 'Error de captura',
};

let tablaLista = false;
export async function asegurarTablaBajas() {
  if (tablaLista) return;
  await query(`CREATE TABLE IF NOT EXISTS bajas_datos (
    id BIGSERIAL PRIMARY KEY,
    campana_id UUID NOT NULL REFERENCES campanas(id) ON DELETE CASCADE,
    telefono_huella TEXT,
    motivo VARCHAR(30) NOT NULL,
    hecho_por UUID,
    creado_en TIMESTAMPTZ DEFAULT now()
  )`);
  await query('CREATE INDEX IF NOT EXISTS idx_bajas_datos_huella ON bajas_datos(campana_id, telefono_huella)');
  tablaLista = true;
}

/** Deja el teléfono en sus últimos 10 dígitos (o null si no es un teléfono completo). */
function telefonoNormalizado(telefono) {
  const digitos = String(telefono || '').replace(/\D/g, '');
  return digitos.length >= 10 ? digitos.slice(-10) : null;
}

/** Huella del teléfono: sirve para comparar, no para leer el número. */
export function huellaTelefono(campanaId, telefono) {
  const tel = telefonoNormalizado(telefono);
  if (!tel) return null;
  const llave = `${process.env.HUELLA_SECRETO || 'vototech-no-contactar'}:${campanaId}`;
  return crypto.createHmac('sha256', llave).update(tel).digest('hex');
}

/** ¿Esta persona pidió que se borraran sus datos en esta campaña? */
export async function estaEnListaNoRegistrar(campanaId, telefono) {
  const huella = huellaTelefono(campanaId, telefono);
  if (!huella) return false;
  try {
    await asegurarTablaBajas();
    const r = await query('SELECT 1 FROM bajas_datos WHERE campana_id=$1 AND telefono_huella=$2 LIMIT 1', [campanaId, huella]);
    return r.rows.length > 0;
  } catch (e) {
    console.error('No se pudo revisar la lista de no registrar:', e.message);
    return false;
  }
}

/** Todas las huellas de la campaña (para revisar una importación grande de un jalón). */
export async function huellasNoRegistrar(campanaId) {
  try {
    await asegurarTablaBajas();
    const r = await query('SELECT telefono_huella FROM bajas_datos WHERE campana_id=$1 AND telefono_huella IS NOT NULL', [campanaId]);
    return new Set(r.rows.map((f) => f.telefono_huella));
  } catch { return new Set(); }
}

/** La propia persona volvió a registrarse (afiliación pública): sale de la lista. */
export async function quitarDeListaNoRegistrar(campanaId, telefono) {
  const huella = huellaTelefono(campanaId, telefono);
  if (!huella) return;
  try {
    await asegurarTablaBajas();
    await query('UPDATE bajas_datos SET telefono_huella=NULL WHERE campana_id=$1 AND telefono_huella=$2', [campanaId, huella]);
  } catch (e) { console.error('No se pudo actualizar la lista de no registrar:', e.message); }
}

/**
 * Borra a una persona de la campaña. Regresa null si no existe.
 * NO revisa permisos: eso lo hace la ruta que la llama.
 */
export async function darDeBajaPromovido({ campanaId, promovidoId, motivo, usuario, ip }) {
  await asegurarTablaBajas();
  const r = await query('SELECT * FROM promovidos WHERE id=$1 AND campana_id=$2', [promovidoId, campanaId]);
  const persona = r.rows[0];
  if (!persona) return null;

  // 1. Fotos de credencial (si las había). Si el almacenamiento falla,
  //    se avisa: el registro se borra igual, pero queda dicho.
  let fotosBorradas = 0, fotosConError = 0;
  for (const valor of [persona.credencial_frente_url, persona.credencial_reverso_url]) {
    if (!valor) continue;
    if (await borrarPrivado(valor)) fotosBorradas++; else fotosConError++;
  }

  // 2. Historial de cambios: se conserva QUE hubo cambios, sin los datos.
  try {
    await query(`UPDATE auditoria SET detalle=NULL WHERE campana_id=$1 AND tabla='promovidos' AND registro_id=$2`, [campanaId, String(promovidoId)]);
  } catch (e) { console.error('No se pudo limpiar el historial de la persona:', e.message); }

  // 3. El registro. Sus notas de conversación se borran con él; sus
  //    respuestas de encuesta quedan anónimas.
  await query('DELETE FROM promovidos WHERE id=$1 AND campana_id=$2', [promovidoId, campanaId]);

  // 4. Constancia y lista de no volver a registrar.
  const bloquear = motivo === 'solicitud_titular';
  const esUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(usuario?.sub || ''));
  const huella = bloquear ? huellaTelefono(campanaId, persona.telefono) : null;
  await query('INSERT INTO bajas_datos (campana_id, telefono_huella, motivo, hecho_por) VALUES ($1,$2,$3,$4)',
    [campanaId, huella, motivo, esUuid ? usuario.sub : null]);
  await registrarAuditoria({
    campanaId, usuarioId: usuario?.sub, usuarioNombre: usuario?.nombre,
    accion: 'eliminar', tabla: 'promovidos', registroId: promovidoId,
    detalle: { baja_de_datos: true, motivo, fotos_borradas: fotosBorradas, fotos_con_error: fotosConError },
    ip,
  });

  return { fotos_borradas: fotosBorradas, fotos_con_error: fotosConError, no_volver_a_registrar: Boolean(huella) };
}
