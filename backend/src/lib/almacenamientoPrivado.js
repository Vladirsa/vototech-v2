import { createClient } from '@supabase/supabase-js';

/**
 * 🔒 ALMACENAMIENTO PRIVADO para documentos sensibles (fotos de INE,
 * actas de nacimiento, comprobantes de domicilio).
 *
 * Antes estos archivos iban a carpetas PÚBLICAS de Supabase: cualquiera
 * con el enlace podía verlos para siempre, aunque ya no trabajara en la
 * campaña. Ahora van a la carpeta "privado" (no pública) y solo se
 * pueden ver con un enlace temporal que caduca en 30 minutos, generado
 * por el servidor después de revisar que quien lo pide tiene permiso.
 *
 * En la base de datos se guarda "privado:<ruta>" en lugar de la URL,
 * así se distingue de archivos viejos que sí tenían URL pública.
 */
const BUCKET = 'privado';
const PREFIJO = 'privado:';
let bucketListo = false;

function cliente() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return null;
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
}

/** Crea la carpeta privada la primera vez que se necesita (si no existe). */
async function asegurarBucket(supabase) {
  if (bucketListo) return;
  const { data } = await supabase.storage.getBucket(BUCKET);
  if (!data) {
    const { error } = await supabase.storage.createBucket(BUCKET, { public: false, fileSizeLimit: 10 * 1024 * 1024 });
    if (error && !/already exists/i.test(error.message)) throw error;
  }
  bucketListo = true;
}

/**
 * Sube un archivo a la carpeta privada. Regresa el texto a guardar en
 * la base ("privado:<ruta>") o null si falló.
 */
export async function subirPrivado(ruta, buffer, contentType) {
  const supabase = cliente();
  if (!supabase) return null;
  try {
    await asegurarBucket(supabase);
    const { error } = await supabase.storage.from(BUCKET).upload(ruta, buffer, { contentType, upsert: true });
    if (error) return null;
    return `${PREFIJO}${ruta}`;
  } catch (e) {
    // Si el almacenamiento falla, no se cae todo el registro: solo
    // no se guarda la foto (quien llama decide qué hacer).
    console.error('Error subiendo archivo privado:', e.message);
    return null;
  }
}

/**
 * Convierte lo guardado en la base en un enlace que se puede abrir:
 * - "privado:<ruta>" → enlace temporal de 30 minutos;
 * - cualquier otra cosa (archivos viejos con URL pública) → igual.
 */
export async function enlaceParaVer(valorGuardado, segundos = 1800) {
  if (!valorGuardado || !valorGuardado.startsWith(PREFIJO)) return valorGuardado || null;
  const supabase = cliente();
  if (!supabase) return null;
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(valorGuardado.slice(PREFIJO.length), segundos);
  return error ? null : data.signedUrl;
}

/**
 * 🆕 Borra un archivo de la carpeta privada. Regresa true si quedó
 * borrado (o si no había nada que borrar), false si no se pudo.
 * Los archivos viejos con URL pública no se pueden borrar desde aquí.
 */
export async function borrarPrivado(valorGuardado) {
  if (!valorGuardado) return true;
  if (!valorGuardado.startsWith(PREFIJO)) return false;
  const supabase = cliente();
  if (!supabase) return false;
  try {
    const { error } = await supabase.storage.from(BUCKET).remove([valorGuardado.slice(PREFIJO.length)]);
    return !error;
  } catch (e) {
    console.error('Error borrando archivo privado:', e.message);
    return false;
  }
}

/**
 * 🆕 Borra muchos archivos privados de un jalón (de 100 en 100).
 * Regresa cuántos se borraron y cuántos no se pudieron borrar.
 */
export async function borrarPrivadosEnLote(valoresGuardados) {
  const rutas = [], noBorrables = [];
  for (const v of valoresGuardados || []) {
    if (!v) continue;
    if (v.startsWith(PREFIJO)) rutas.push(v.slice(PREFIJO.length)); else noBorrables.push(v);
  }
  let borrados = 0, conError = noBorrables.length;
  if (rutas.length === 0) return { borrados, conError };
  const supabase = cliente();
  if (!supabase) return { borrados, conError: conError + rutas.length };
  for (let i = 0; i < rutas.length; i += 100) {
    const lote = rutas.slice(i, i + 100);
    try {
      const { error } = await supabase.storage.from(BUCKET).remove(lote);
      if (error) conError += lote.length; else borrados += lote.length;
    } catch (e) {
      console.error('Error borrando archivos privados en lote:', e.message);
      conError += lote.length;
    }
  }
  return { borrados, conError };
}

/** Tipos de archivo permitidos para documentos: fotos y PDF. */
export const TIPOS_DOCUMENTO_PERMITIDOS = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'];
