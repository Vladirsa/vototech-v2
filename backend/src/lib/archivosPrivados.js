import { createClient } from '@supabase/supabase-js';
import { query } from '../db/pool.js';

/**
 * 🔒 ARCHIVOS DE CAMPAÑA CON ENLACE TEMPORAL
 *
 * Fotos de evidencia, comprobantes de gasto, recibos y documentos
 * jurídicos vivían en carpetas PÚBLICAS: quien tuviera el enlace los
 * abría para siempre. Ahora las carpetas son privadas y el servidor
 * entrega un enlace que caduca.
 *
 * En la base de datos se sigue guardando la dirección de siempre (nada
 * que migrar). Aquí se convierte en temporal al responder, y de regreso
 * a la original si la pantalla la vuelve a mandar.
 */
const PRIVADOS = ['documentos', 'fotos'];
const TODOS = ['documentos', 'fotos', 'privado', 'blog-publico', 'respaldos'];
const SEGUNDOS = 2 * 60 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PUBLICA = /https:\/\/[a-z0-9.-]+\/storage\/v1\/object\/public\/(documentos|fotos)\/([^"\\?\s]+)/g;
const FIRMADA = /(https:\/\/[a-z0-9.-]+\/storage\/v1\/object\/)sign\/(documentos|fotos)\/([^"\\?\s]+)\?token=[^"\\\s]+/g;

let unCliente;
function cliente() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return null;
  return (unCliente ||= createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY));
}
const rutaReal = (r) => { try { return decodeURIComponent(r); } catch { return r; } };

/**
 * Cambia las direcciones guardadas por enlaces temporales. Solo firma
 * archivos de la carpeta de ESA campaña: aunque alguien escriba a mano
 * la dirección de un archivo ajeno, no obtiene acceso.
 */
export async function firmarTexto(texto, campanaId, segundos = SEGUNDOS) {
  const supabase = cliente();
  if (!supabase || !campanaId || !texto) return texto;
  const hallados = new Map();
  for (const [url, carpeta, ruta] of texto.matchAll(PUBLICA)) {
    const real = rutaReal(ruta);
    if (real.startsWith(`${campanaId}/`) && !real.includes('..')) hallados.set(url, { carpeta, real });
  }
  if (!hallados.size) return texto;
  const nuevos = new Map();
  for (const carpeta of PRIVADOS) {
    const lista = [...hallados].filter(([, v]) => v.carpeta === carpeta);
    if (!lista.length) continue;
    const { data, error } = await supabase.storage.from(carpeta).createSignedUrls(lista.map(([, v]) => v.real), segundos);
    if (error) { console.error('Error creando enlaces temporales:', error.message); continue; }
    lista.forEach(([url], i) => { if (data[i]?.signedUrl) nuevos.set(url, data[i].signedUrl); });
  }
  return texto.replace(PUBLICA, (url) => nuevos.get(url) || url);
}

/** Para todo /api: enlaces temporales al responder, originales al recibir. */
export function enlacesTemporales(req, res, next) {
  if (req.body && typeof req.body === 'object') {
    const crudo = JSON.stringify(req.body);
    if (crudo.includes('/object/sign/')) req.body = JSON.parse(crudo.replace(FIRMADA, '$1public/$2/$3'));
  }
  const original = res.json.bind(res);
  res.json = (cuerpo) => {
    const texto = JSON.stringify(cuerpo);
    if (!req.usuario?.campana_id || !texto?.includes('/object/public/')) return original(cuerpo);
    firmarTexto(texto, req.usuario.campana_id)
      .then((t) => original(JSON.parse(t)))
      .catch((e) => { console.error('Error con enlaces temporales:', e.message); original(cuerpo); });
    return res;
  };
  next();
}

/** Al arrancar: las carpetas de archivos de campaña quedan privadas. */
export async function hacerPrivadas() {
  const supabase = cliente();
  if (!supabase) return;
  for (const carpeta of PRIVADOS) {
    try {
      const { data } = await supabase.storage.getBucket(carpeta);
      if (!data?.public) continue;
      const { error } = await supabase.storage.updateBucket(carpeta, { public: false });
      if (error) throw error;
      console.log(`🔒 Carpeta "${carpeta}" ahora es privada`);
    } catch (e) { console.error(`⚠️ No se pudo hacer privada la carpeta "${carpeta}":`, e.message); }
  }
}

export async function borrarArchivo(url, campanaId) {
  const supabase = cliente();
  const m = supabase && [...String(url || '').matchAll(PUBLICA)][0];
  if (!m || !rutaReal(m[2]).startsWith(`${campanaId}/`)) return false;
  const { error } = await supabase.storage.from(m[1]).remove([rutaReal(m[2])]);
  return !error;
}

async function listarTodo(supabase, carpeta, prefijo) {
  const rutas = [];
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await supabase.storage.from(carpeta).list(prefijo, { limit: 100, offset });
    if (error) throw error;
    for (const f of data) {
      const ruta = prefijo ? `${prefijo}/${f.name}` : f.name;
      if (f.id) rutas.push(ruta); else if (prefijo) rutas.push(...await listarTodo(supabase, carpeta, ruta));
    }
    if (data.length < 100) return rutas;
  }
}

/**
 * Cláusula Octava del contrato: 30 días después de borrar una campaña se
 * eliminan sus archivos y respaldos. La fecha sale de la bitácora
 * (detalle "id:<campaña>"). Las borradas ANTES de existir este registro
 * no se tocan, salvo que LIMPIAR_HUERFANOS='true' en el servidor.
 */
export async function limpiarCampanasBorradas() {
  const supabase = cliente();
  if (!supabase) return { carpetas: 0, archivos: 0 };
  const vivas = new Set((await query('SELECT id FROM campanas')).rows.map((r) => r.id));
  if (!vivas.size) return { carpetas: 0, archivos: 0 };
  const borradas = new Map((await query(
    `SELECT substr(detalle, 4) AS id, creado_en < now() - interval '30 days' AS vencida
     FROM admin_bitacora WHERE accion='borrada' AND detalle LIKE 'id:%'`)).rows.map((r) => [r.id, r.vencida]));
  let carpetas = 0, archivos = 0;
  for (const cajon of TODOS) {
    const raiz = [];
    for (let offset = 0; ; offset += 100) {
      const { data, error } = await supabase.storage.from(cajon).list('', { limit: 100, offset });
      if (error || !data) break;
      raiz.push(...data);
      if (data.length < 100) break;
    }
    for (const { name } of raiz) {
      if (!UUID.test(name) || vivas.has(name)) continue;
      const toca = borradas.has(name) ? borradas.get(name) : process.env.LIMPIAR_HUERFANOS === 'true';
      if (!toca) continue;
      try {
        const rutas = await listarTodo(supabase, cajon, name);
        for (let i = 0; i < rutas.length; i += 100) {
          const { error } = await supabase.storage.from(cajon).remove(rutas.slice(i, i + 100));
          if (error) throw error;
        }
        carpetas += 1; archivos += rutas.length;
      } catch (e) { console.error('⚠️ No se pudieron borrar archivos de una campaña eliminada:', e.message); }
    }
  }
  if (archivos) {
    console.log(`🗑️ Borrados ${archivos} archivos de campañas eliminadas`);
    await query(`INSERT INTO admin_bitacora (nombre_campana, accion, detalle) VALUES ('(campañas eliminadas)','archivos_borrados',$1)`,
      [`${archivos} archivos en ${carpetas} carpetas`]);
  }
  return { carpetas, archivos };
}
