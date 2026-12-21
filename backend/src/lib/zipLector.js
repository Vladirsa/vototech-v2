// Lector mínimo de archivos ZIP (sin librerías externas).
// Soporta archivos guardados o comprimidos (deflate), que es lo normal en WinRAR/Windows.
// No guarda nada en disco: todo se lee en memoria y con límites de tamaño.
import zlib from 'node:zlib';

const TABLA_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = TABLA_CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Devuelve la lista de entradas del ZIP: [{ nombre, metodo, comprimido, tamano, crc, desplazamiento }] */
export function listarZip(buf, { maxEntradas = 3000 } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('El archivo no parece un ZIP válido.');
  const minimo = Math.max(0, buf.length - 65557);
  let i = buf.length - 22;
  for (; i >= minimo; i--) if (buf.readUInt32LE(i) === 0x06054b50) break;
  if (i < minimo) throw new Error('El archivo no parece un ZIP válido.');
  const total = buf.readUInt16LE(i + 10);
  const inicioCentral = buf.readUInt32LE(i + 16);
  if (total === 0xffff || inicioCentral === 0xffffffff) throw new Error('Este ZIP es demasiado grande (formato ZIP64). Divídelo en partes más pequeñas.');
  if (total > maxEntradas) throw new Error(`El ZIP trae demasiados archivos (${total}).`);
  const entradas = [];
  let p = inicioCentral;
  for (let n = 0; n < total; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('El ZIP está dañado (directorio central).');
    const banderas = buf.readUInt16LE(p + 8);
    const metodo = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const comprimido = buf.readUInt32LE(p + 20);
    const tamano = buf.readUInt32LE(p + 24);
    const lNombre = buf.readUInt16LE(p + 28), lExtra = buf.readUInt16LE(p + 30), lComent = buf.readUInt16LE(p + 32);
    const desplazamiento = buf.readUInt32LE(p + 42);
    const nombre = buf.toString((banderas & 0x800) ? 'utf8' : 'latin1', p + 46, p + 46 + lNombre).replace(/\\/g, '/');
    entradas.push({ nombre, metodo, comprimido, tamano, crc, desplazamiento, cifrado: !!(banderas & 1), esCarpeta: nombre.endsWith('/') });
    p += 46 + lNombre + lExtra + lComent;
  }
  return entradas;
}

/** Descomprime una entrada. Límite de tamaño para evitar "bombas" de compresión. */
export function leerEntrada(buf, e, { maxBytes = 120 * 1024 * 1024 } = {}) {
  if (e.cifrado) throw new Error(`"${e.nombre}" está protegido con contraseña.`);
  if (e.tamano > maxBytes) throw new Error(`"${e.nombre}" es demasiado grande.`);
  const o = e.desplazamiento;
  if (o + 30 > buf.length || buf.readUInt32LE(o) !== 0x04034b50) throw new Error('El ZIP está dañado (archivo local).');
  const ini = o + 30 + buf.readUInt16LE(o + 26) + buf.readUInt16LE(o + 28);
  const datos = buf.subarray(ini, ini + e.comprimido);
  let sal;
  if (e.metodo === 0) sal = Buffer.from(datos);
  else if (e.metodo === 8) sal = zlib.inflateRawSync(datos, { maxOutputLength: maxBytes });
  else throw new Error(`"${e.nombre}" usa un tipo de compresión no soportado.`);
  if (sal.length !== e.tamano || crc32(sal) !== e.crc) throw new Error(`"${e.nombre}" está dañado (no coincide su verificación).`);
  return sal;
}
