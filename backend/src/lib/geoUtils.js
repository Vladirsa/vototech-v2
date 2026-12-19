import { query } from '../db/pool.js';

/**
 * 🔧 REHECHO (auditoría AUD-2026-12-01, hallazgo M5 — "solo Tlaxcala")
 *
 * Antes estas funciones leían un archivo fijo con el mapa de Tlaxcala.
 * En cualquier otro estado eso fallaba de dos formas:
 *  - la revisión "¿la dirección cae en la sección que escribiste?" nunca
 *    avisaba nada;
 *  - el centro de una sección se buscaba por su NÚMERO en el mapa de
 *    Tlaxcala, así que la casilla de la sección 155 de Chiapas quedaba
 *    colocada en la sección 155 de Tlaxcala.
 *
 * Ahora todo sale de la base de datos (columna secciones.geometria),
 * que ya tiene la cartografía de los estados cargados. Funciona para
 * cualquier estado sin tocar código.
 */

/** Anillos exteriores de una figura (sirve para Polygon y MultiPolygon). */
function anillosExteriores(geometry) {
  if (!geometry) return [];
  if (geometry.type === 'Polygon') return [geometry.coordinates[0]];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.map((p) => p[0]);
  return [];
}

/**
 * "Ray casting": el método estándar para saber si un punto cae dentro
 * de un polígono.
 */
export function puntoEnPoligono(lat, lng, geometry) {
  for (const anillo of anillosExteriores(geometry)) {
    if (!Array.isArray(anillo)) continue;
    let dentro = false;
    for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
      const [xi, yi] = anillo[i];
      const [xj, yj] = anillo[j];
      const interseca = (yi > lat) !== (yj > lat) &&
        lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
      if (interseca) dentro = !dentro;
    }
    if (dentro) return true;
  }
  return false;
}

/** Centro aproximado de una figura (promedio de los puntos de su contorno más grande). */
export function centroDeGeometria(geometry) {
  const anillos = anillosExteriores(geometry).filter((a) => Array.isArray(a) && a.length > 0);
  if (anillos.length === 0) return null;
  const anillo = anillos.reduce((mayor, a) => (a.length > mayor.length ? a : mayor), anillos[0]);
  let sumaLat = 0, sumaLng = 0;
  for (const [lng, lat] of anillo) { sumaLat += lat; sumaLng += lng; }
  return { lat: sumaLat / anillo.length, lng: sumaLng / anillo.length };
}

/**
 * Dado un punto, regresa el NÚMERO de la sección donde cae de verdad.
 * Se usa para avisar cuando la sección que alguien escribió no coincide
 * con el lugar que marcó (la gente se muda, o teclea mal el número).
 *
 * Busca solo entre las secciones del mismo municipio que la sección
 * escrita: ahí es donde ocurren las confusiones, y evita cargar el mapa
 * de todo un estado en cada captura.
 *
 * Regresa null si no cae en ninguna, o si no hay cartografía cargada.
 * Nunca truena: es un aviso de ayuda, no debe impedir guardar.
 */
export async function encontrarSeccionRealDelPunto(lat, lng, { estadoId, seccionId } = {}) {
  const estado = parseInt(estadoId, 10);
  if (!Number.isInteger(estado) || !seccionId || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return null;
  try {
    const r = await query(
      `SELECT s.numero, s.geometria FROM secciones s
       WHERE s.estado_id=$1 AND s.geometria IS NOT NULL
         AND s.municipio_id = (SELECT municipio_id FROM secciones WHERE id=$2 AND estado_id=$1)`,
      [estado, seccionId]
    );
    for (const fila of r.rows) {
      if (puntoEnPoligono(Number(lat), Number(lng), fila.geometria)) return fila.numero;
    }
  } catch (e) {
    console.error('No se pudo revisar en qué sección cae el punto:', e.message);
  }
  return null;
}

/** Centro de una sección de un estado, para colocar sus casillas en el mapa. */
export async function centroDeSeccion(estadoId, numeroSeccion) {
  const estado = parseInt(estadoId, 10);
  if (!Number.isInteger(estado)) return null;
  try {
    const r = await query('SELECT geometria FROM secciones WHERE estado_id=$1 AND numero=$2 AND geometria IS NOT NULL', [estado, numeroSeccion]);
    return r.rows[0] ? centroDeGeometria(r.rows[0].geometria) : null;
  } catch (e) {
    console.error('No se pudo calcular el centro de la sección:', e.message);
    return null;
  }
}

/** Nombre del estado de la campaña (para documentos y textos). Se guarda en memoria. */
const nombresDeEstados = new Map();
export async function nombreDelEstado(estadoId) {
  const estado = parseInt(estadoId, 10);
  if (!Number.isInteger(estado)) return '';
  if (nombresDeEstados.has(estado)) return nombresDeEstados.get(estado);
  try {
    const r = await query('SELECT nombre FROM estados WHERE id=$1', [estado]);
    const nombre = r.rows[0]?.nombre || '';
    if (nombre) nombresDeEstados.set(estado, nombre);
    return nombre;
  } catch (e) {
    console.error('No se pudo leer el nombre del estado:', e.message);
    return '';
  }
}
