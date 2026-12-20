import { query } from '../db/pool.js';
import { puntoEnPoligono, centroDeGeometria } from './geoUtils.js';

/**
 * 🆕 MANZANAS DE TODO MÉXICO (INEGI)
 *
 * Qué hace: las manzanas de Tlaxcala vivían en un archivo fijo. Para
 * cualquier otro estado, este módulo las baja del servicio público y
 * gratuito del INEGI (Marco Geoestadístico) UNA sola vez por municipio,
 * las asigna a su sección electoral y las guarda en la base de datos.
 * Desde la segunda vez salen directo de la base, sin tocar INEGI.
 *
 * Por qué por municipio y no todo el país: son más de un millón de
 * manzanas y no caben en la base gratuita. Así solo se guarda lo que
 * una campaña realmente usa.
 *
 * Límite legal: son datos de cartografía y Censo agregados (población y
 * viviendas por manzana). NO se usa el padrón electoral del INE.
 */

const URL_INEGI = 'https://gaia.inegi.org.mx/wscatgeo/v2';
const TOPE_BYTES = 200 * 1024 * 1024; // protege la memoria del servidor gratuito
const REINTENTO_ERROR_MS = 6 * 60 * 60 * 1000; // tras un error, se reintenta a las 6 horas
const DECIMALES = 6; // ~10 cm: suficiente para el mapa y mucho más ligero

let tablasListas = false;
let ocupado = false; // una sola descarga a la vez: el servidor gratuito es chico

export async function asegurarTablas() {
  if (tablasListas) return;
  await query(`CREATE TABLE IF NOT EXISTS manzanas_geo (
    estado_id SMALLINT NOT NULL,
    seccion INTEGER NOT NULL,
    mza_num INTEGER NOT NULL,
    cvegeo TEXT,
    cve_loc TEXT,
    nom_loc TEXT,
    cve_ageb TEXT,
    cve_mza TEXT,
    ambito TEXT,
    pob_total INTEGER,
    viviendas INTEGER,
    geometria JSONB NOT NULL,
    PRIMARY KEY (estado_id, seccion, mza_num)
  )`, []);
  await query(`CREATE TABLE IF NOT EXISTS manzanas_carga (
    estado_id SMALLINT NOT NULL,
    municipio_id INTEGER NOT NULL,
    estado TEXT NOT NULL,
    total INTEGER DEFAULT 0,
    asignadas INTEGER DEFAULT 0,
    mensaje TEXT,
    actualizado_en TIMESTAMPTZ DEFAULT now(),
    PRIMARY KEY (estado_id, municipio_id)
  )`, []);
  tablasListas = true;
}

// ───────────────────────── Funciones puras (con pruebas) ─────────────────────────

/**
 * Deja un nombre de municipio en una forma comparable:
 * sin acentos, en minúsculas, y con "Bosque, El" convertido a "el bosque".
 */
export function normalizarNombre(nombre) {
  let n = String(nombre || '').trim();
  const coma = n.match(/^(.+),\s*(el|la|los|las)$/i); // "Bosque, El"
  if (coma) n = `${coma[2]} ${coma[1]}`;
  return n
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Busca, en el catálogo del INEGI, el municipio que se llama igual que el nuestro. */
export function emparejarMunicipio(nombreNuestro, catalogo) {
  const buscado = normalizarNombre(nombreNuestro);
  if (!buscado) return null;
  const lista = Array.isArray(catalogo) ? catalogo : [];
  const exacto = lista.find((m) => normalizarNombre(m.nomgeo) === buscado);
  if (exacto) return exacto;
  // Sin artículo: "Bosque" vs "El Bosque"
  const sinArticulo = (s) => s.replace(/^(el|la|los|las) /, '');
  const parecido = lista.filter((m) => sinArticulo(normalizarNombre(m.nomgeo)) === sinArticulo(buscado));
  return parecido.length === 1 ? parecido[0] : null;
}

/** Caja que rodea una figura: sirve para descartar rápido sin hacer la prueba completa. */
export function cajaDe(geometry) {
  let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
  const recorrer = (c) => {
    if (typeof c[0] === 'number') {
      if (c[0] < minLng) minLng = c[0];
      if (c[0] > maxLng) maxLng = c[0];
      if (c[1] < minLat) minLat = c[1];
      if (c[1] > maxLat) maxLat = c[1];
    } else {
      for (const x of c) recorrer(x);
    }
  };
  if (geometry?.coordinates) recorrer(geometry.coordinates);
  return { minLng, minLat, maxLng, maxLat };
}

/** Redondea las coordenadas y convierte MultiPolygon de una sola pieza en Polygon. */
export function limpiarGeometria(geometry, decimales = DECIMALES) {
  if (!geometry || !geometry.coordinates) return null;
  const f = 10 ** decimales;
  const redondear = (c) => (typeof c[0] === 'number' ? [Math.round(c[0] * f) / f, Math.round(c[1] * f) / f] : c.map(redondear));
  const coordinates = redondear(geometry.coordinates);
  if (geometry.type === 'MultiPolygon' && coordinates.length === 1) return { type: 'Polygon', coordinates: coordinates[0] };
  if (geometry.type !== 'Polygon' && geometry.type !== 'MultiPolygon') return null;
  return { type: geometry.type, coordinates };
}

/**
 * Asigna cada manzana a la sección electoral donde cae su centro.
 * secciones: [{ numero, geometria }]. Devuelve Map(numero → [manzanas]).
 */
export function asignarASecciones(manzanas, secciones) {
  const cajas = secciones.map((s) => ({ numero: s.numero, geometria: s.geometria, caja: cajaDe(s.geometria) }));
  const porSeccion = new Map();
  let asignadas = 0;
  for (const mz of manzanas) {
    const c = centroDeGeometria(mz.geometry);
    if (!c) continue;
    for (const s of cajas) {
      const { caja } = s;
      if (c.lng < caja.minLng || c.lng > caja.maxLng || c.lat < caja.minLat || c.lat > caja.maxLat) continue;
      if (puntoEnPoligono(c.lat, c.lng, s.geometria)) {
        if (!porSeccion.has(s.numero)) porSeccion.set(s.numero, []);
        porSeccion.get(s.numero).push(mz);
        asignadas++;
        break;
      }
    }
  }
  return { porSeccion, asignadas, total: manzanas.length };
}

/** Da un número estable (1, 2, 3…) a cada manzana de una sección, ordenadas por su clave del INEGI. */
export function numerarManzanas(manzanas) {
  return [...manzanas]
    .sort((a, b) => String(a.properties?.cvegeo || '').localeCompare(String(b.properties?.cvegeo || '')))
    .map((mz, i) => ({ ...mz, mza_num: i + 1 }));
}

const entero = (v) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
};

/** Convierte una manzana ya numerada en la fila que se guarda. */
export function filaDeManzana(estadoId, seccion, mz) {
  const p = mz.properties || {};
  return {
    estado_id: estadoId,
    seccion,
    mza_num: mz.mza_num,
    cvegeo: p.cvegeo ?? null,
    cve_loc: p.cve_loc ?? null,
    nom_loc: p.nom_loc ?? null,
    cve_ageb: p.cve_ageb ?? null,
    cve_mza: p.cve_mza ?? null,
    ambito: p.ambito ?? null,
    pob_total: entero(p.pob_total),
    viviendas: entero(p.total_viviendas_habitadas),
    geometria: limpiarGeometria(mz.geometry),
  };
}

/** Saca la lista de manzanas de la respuesta del INEGI, sin importar si viene envuelta. */
export function extraerFeatures(cuerpo) {
  if (!cuerpo) return [];
  if (Array.isArray(cuerpo.features)) return cuerpo.features;
  if (Array.isArray(cuerpo.datos?.features)) return cuerpo.datos.features;
  if (Array.isArray(cuerpo.datos)) return cuerpo.datos.filter((f) => f && f.geometry);
  return [];
}

// ───────────────────────── Descarga y guardado ─────────────────────────

async function pedirJson(ruta) {
  const resp = await fetch(`${URL_INEGI}${ruta}`, { signal: AbortSignal.timeout(180000), headers: { Accept: 'application/json' } });
  if (!resp.ok) throw new Error(`INEGI respondió ${resp.status}`);
  const largo = parseInt(resp.headers.get('content-length') || '0', 10);
  if (largo > TOPE_BYTES) throw new Error('El municipio es demasiado grande para cargarlo de una vez');
  const texto = await resp.text();
  if (texto.length > TOPE_BYTES) throw new Error('El municipio es demasiado grande para cargarlo de una vez');
  return JSON.parse(texto);
}

async function marcar(estadoId, municipioId, estado, total = 0, asignadas = 0, mensaje = null) {
  await query(
    `INSERT INTO manzanas_carga (estado_id, municipio_id, estado, total, asignadas, mensaje, actualizado_en)
     VALUES ($1,$2,$3,$4,$5,$6, now())
     ON CONFLICT (estado_id, municipio_id)
     DO UPDATE SET estado=$3, total=$4, asignadas=$5, mensaje=$6, actualizado_en=now()`,
    [estadoId, municipioId, estado, total, asignadas, mensaje]
  );
}

/** Baja, asigna y guarda las manzanas de UN municipio. Nunca lanza error: lo anota. */
export async function cargarMunicipio(estadoId, municipioId) {
  try {
    const mun = await query('SELECT nombre FROM municipios WHERE id=$1 AND estado_id=$2', [municipioId, estadoId]);
    if (!mun.rows[0]) throw new Error('Municipio no encontrado');
    const cve_ent = String(estadoId).padStart(2, '0');

    const catalogo = await pedirJson(`/mgem/${cve_ent}`);
    const municipioInegi = emparejarMunicipio(mun.rows[0].nombre, catalogo.datos || catalogo);
    if (!municipioInegi) throw new Error(`No se encontró "${mun.rows[0].nombre}" en el catálogo del INEGI`);

    const cuerpo = await pedirJson(`/geo/mza/${cve_ent}/${municipioInegi.cve_mun}`);
    const manzanas = extraerFeatures(cuerpo).filter((f) => f && f.geometry);
    if (manzanas.length === 0) throw new Error('El INEGI no devolvió manzanas para este municipio');

    const secs = await query(
      `SELECT numero, geometria FROM secciones WHERE estado_id=$1 AND municipio_id=$2 AND geometria IS NOT NULL`,
      [estadoId, municipioId]
    );
    const { porSeccion, asignadas, total } = asignarASecciones(manzanas, secs.rows);
    // Seguro contra un emparejamiento equivocado: si casi ninguna manzana cae en las
    // secciones de este municipio, no se guarda nada.
    if (asignadas / total < 0.2) {
      throw new Error(`Solo ${asignadas} de ${total} manzanas caen en las secciones del municipio; no se guardó nada`);
    }

    await query('DELETE FROM manzanas_geo WHERE estado_id=$1 AND seccion = ANY($2::int[])', [estadoId, secs.rows.map((s) => s.numero)]);
    for (const [seccion, lista] of porSeccion) {
      const filas = numerarManzanas(lista).map((mz) => filaDeManzana(estadoId, seccion, mz)).filter((f) => f.geometria);
      for (let i = 0; i < filas.length; i += 400) {
        await query(
          `INSERT INTO manzanas_geo (estado_id, seccion, mza_num, cvegeo, cve_loc, nom_loc, cve_ageb, cve_mza, ambito, pob_total, viviendas, geometria)
           SELECT estado_id, seccion, mza_num, cvegeo, cve_loc, nom_loc, cve_ageb, cve_mza, ambito, pob_total, viviendas, geometria
           FROM jsonb_to_recordset($1::jsonb) AS t(estado_id smallint, seccion int, mza_num int, cvegeo text, cve_loc text, nom_loc text,
             cve_ageb text, cve_mza text, ambito text, pob_total int, viviendas int, geometria jsonb)`,
          [JSON.stringify(filas.slice(i, i + 400))]
        );
      }
    }
    const aviso = Number(cuerpo.totalReg) > manzanas.length ? `Llegaron ${manzanas.length} de ${cuerpo.totalReg} manzanas` : null;
    await marcar(estadoId, municipioId, 'listo', total, asignadas, aviso);
  } catch (e) {
    console.error('Error cargando manzanas del INEGI:', e.message);
    try { await marcar(estadoId, municipioId, 'error', 0, 0, String(e.message).slice(0, 300)); } catch { /* no hay nada más que hacer */ }
  }
}

/**
 * Pide las manzanas de una sección. Si el municipio aún no se ha bajado,
 * arranca la descarga en segundo plano y avisa "cargando".
 * Regresa { features, carga, mensaje }.
 */
export async function manzanasDeSeccion(estadoId, numeroSeccion) {
  await asegurarTablas();
  const sec = await query('SELECT municipio_id FROM secciones WHERE estado_id=$1 AND numero=$2', [estadoId, numeroSeccion]);
  if (!sec.rows[0]) return { features: [], carga: 'sin_seccion' };
  const municipioId = sec.rows[0].municipio_id;

  const filas = await query(
    `SELECT mza_num, cvegeo, cve_loc, nom_loc, cve_ageb, cve_mza, ambito, pob_total, viviendas, geometria
     FROM manzanas_geo WHERE estado_id=$1 AND seccion=$2 ORDER BY mza_num`,
    [estadoId, numeroSeccion]
  );
  if (filas.rows.length > 0) return { features: filas.rows.map(aFeature), carga: 'listo' };

  const carga = (await query('SELECT estado, mensaje, actualizado_en FROM manzanas_carga WHERE estado_id=$1 AND municipio_id=$2', [estadoId, municipioId])).rows[0];
  if (carga?.estado === 'listo') return { features: [], carga: 'listo', mensaje: 'Esta sección no tiene manzanas en el INEGI (zona rural sin amanzanar).' };

  const caducoElError = carga?.estado === 'error' && Date.now() - new Date(carga.actualizado_en).getTime() > REINTENTO_ERROR_MS;
  if (carga?.estado === 'error' && !caducoElError) return { features: [], carga: 'error', mensaje: carga.mensaje };
  // 'cargando' de hace más de 15 minutos = el servidor se reinició a medias; se vuelve a intentar.
  const atorada = carga?.estado === 'cargando' && Date.now() - new Date(carga.actualizado_en).getTime() > 15 * 60 * 1000;
  if (carga?.estado === 'cargando' && !atorada) return { features: [], carga: 'cargando' };

  if (ocupado) return { features: [], carga: 'en_cola' };
  ocupado = true;
  await marcar(estadoId, municipioId, 'cargando');
  // Se deja corriendo sin esperar: la pantalla vuelve a preguntar cada pocos segundos.
  cargarMunicipio(estadoId, municipioId).finally(() => { ocupado = false; });
  return { features: [], carga: 'cargando' };
}

function aFeature(r) {
  return {
    type: 'Feature',
    properties: {
      manzana: r.mza_num,
      cvegeo: r.cvegeo,
      ageb: r.cve_ageb,
      cve_mza: r.cve_mza,
      localidad: r.nom_loc,
      ambito: r.ambito,
      poblacion: r.pob_total,
      viviendas: r.viviendas,
    },
    geometry: r.geometria,
  };
}

/** Para las casas: una sola manzana de una sección, con su geometría. */
export async function manzanaPorNumero(estadoId, numeroSeccion, mzaNum) {
  await asegurarTablas();
  const r = await query(
    'SELECT mza_num, geometria, viviendas FROM manzanas_geo WHERE estado_id=$1 AND seccion=$2 AND mza_num=$3',
    [estadoId, numeroSeccion, mzaNum]
  );
  return r.rows[0] || null;
}
