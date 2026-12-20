import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { query } from '../db/pool.js';
import { manzanasDeSeccion } from '../lib/manzanasInegi.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const router = Router();

// Cache en memoria — el GeoJSON de secciones no cambia en cada petición,
// así que lo leemos del disco UNA sola vez y lo servimos desde RAM después.
// Esto es exactamente el tipo de optimización que en WordPress/Hostinger
// nunca pudimos controlar de forma confiable.
// 🆕 cacheGeoSecciones se quitó — la geometría ya no vive en un
// archivo fijo, ahora se consulta directo de la base de datos
// (ver /secciones/:estadoId más abajo), lo que permite que
// cualquier estado nuevo funcione sin tocar este código.
let cacheLocalidades = null;
let cacheManzanas = null;

router.get('/manzanas/:seccion', async (req, res) => {
  try {
    // 🆕 Manzanas de TODO México. Tlaxcala (estado 29) sigue saliendo de su
    // archivo propio, que ya trae el número de manzana que usan las casas.
    // Cualquier otro estado sale de la base de datos, y si el municipio aún
    // no se ha bajado del INEGI, se arranca la descarga y se avisa "cargando"
    // (la pantalla vuelve a preguntar cada pocos segundos).
    // Las versiones viejas de la app no mandan ?estado=; siguen como antes.
    if (req.query.estado !== undefined && parseInt(req.query.estado, 10) !== 29) {
      const estadoId = parseInt(req.query.estado, 10);
      const numero = parseInt(req.params.seccion, 10);
      if (!Number.isInteger(estadoId) || estadoId < 1 || estadoId > 32 || !Number.isInteger(numero)) {
        return res.json({ ok: true, data: { type: 'FeatureCollection', features: [] }, carga: 'sin_seccion' });
      }
      const r = await manzanasDeSeccion(estadoId, numero);
      // Mientras se descarga no se guarda en memoria del navegador; ya lista, 1 hora.
      res.set('Cache-Control', r.carga === 'listo' ? 'public, max-age=3600' : 'no-store');
      return res.json({ ok: true, data: { type: 'FeatureCollection', features: r.features }, carga: r.carga, mensaje: r.mensaje || null });
    }
    if (!cacheManzanas) {
      const rutaArchivo = path.join(__dirname, '../db/manzanas_tlaxcala.json');
      cacheManzanas = JSON.parse(fs.readFileSync(rutaArchivo, 'utf-8'));
      console.log(`🧱 Manzanas cargadas en memoria (${Object.keys(cacheManzanas).length} secciones)`);
    }
    const manzanas = cacheManzanas[req.params.seccion] || [];
    res.set('Cache-Control', 'public, max-age=3600');
    res.json({ ok: true, data: { type: 'FeatureCollection', features: manzanas }, carga: 'listo' });
  } catch (e) {
    console.error('Error sirviendo manzanas:', e);
    res.status(500).json({ ok: false, error: 'No se pudieron cargar las manzanas' });
  }
});

// 🔒 Pública y pesada (polígonos de todo un estado): se valida el id
// y se guarda 5 minutos en memoria para que repetirla mil veces no
// tumbe la base de datos.
const cacheSecciones = new Map(); // estadoId → { hasta, cuerpo }

router.get('/secciones/:estadoId', async (req, res) => {
  const estadoId = parseInt(req.params.estadoId, 10);
  if (!Number.isInteger(estadoId) || estadoId < 1 || estadoId > 32) {
    return res.status(400).json({ ok: false, error: 'Estado inválido' });
  }
  // 🆕 VELOCIDAD — una campaña municipal o distrital ya no descarga el
  // mapa de TODO el estado (en el Estado de México son ~20 MB), solo
  // el de su territorio. La app manda ?tipo=municipio&id=106. Si el
  // filtro no encuentra nada, se manda el estado completo como antes.
  const TIPOS_TERRITORIO = { municipio: 'm.clave_ine', distrito_local: 's.distrito_local', distrito_federal: 's.distrito_federal', seccion: 's.numero' };
  const tipoTerritorio = TIPOS_TERRITORIO[req.query.tipo] ? req.query.tipo : null;
  const idTerritorio = tipoTerritorio ? parseInt(req.query.id, 10) : NaN;
  const conFiltro = tipoTerritorio && Number.isInteger(idTerritorio);
  const claveCache = conFiltro ? `${estadoId}|${tipoTerritorio}|${idTerritorio}` : estadoId;
  const guardado = cacheSecciones.get(claveCache);
  if (guardado && guardado.hasta > Date.now()) {
    res.set('Cache-Control', 'public, max-age=60');
    return res.json(guardado.cuerpo);
  }
  try {
    // 🆕 LA CORRECCIÓN REAL — antes esto SIEMPRE leía el archivo fijo
    // de Tlaxcala, sin importar qué estadoId se pidiera. Ahora la
    // geometría vive en la base de datos (columna secciones.geometria),
    // así que cualquier estado que cargues con el nuevo importador
    // funciona automáticamente, sin tocar código nunca más.
    //
    // 🆕 SEGUNDA CORRECCIÓN — properties.municipio debe ser la CLAVE
    // numérica del municipio (m.clave_ine), no su nombre. El resto
    // del sistema (el filtro por territorio, el coloreado por
    // municipio) compara esto contra territorioId, que siempre es un
    // número — con el nombre como texto, la comparación nunca
    // coincidía y el mapa se veía completamente vacío en cualquier
    // campaña de un solo municipio (como "alejandro").
    const consulta = (filtro, params) => query(
      `SELECT s.numero as seccion, m.clave_ine as municipio, m.nombre as municipio_nombre, s.distrito_local, s.distrito_federal, s.geometria
       FROM secciones s JOIN municipios m ON m.id = s.municipio_id
       WHERE s.estado_id = $1 AND s.geometria IS NOT NULL ${filtro}`,
      params
    );
    let resultado = conFiltro ? await consulta(`AND ${TIPOS_TERRITORIO[tipoTerritorio]} = $2`, [estadoId, idTerritorio]) : null;
    const soloTerritorio = !!resultado && resultado.rows.length > 0;
    if (!soloTerritorio) resultado = await consulta('', [estadoId]);
    const featureCollection = {
      type: 'FeatureCollection',
      features: resultado.rows.map((r) => ({
        type: 'Feature',
        properties: { seccion: r.seccion, municipio: r.municipio, municipio_nombre: r.municipio_nombre, distrito_local: r.distrito_local, distrito_federal: r.distrito_federal },
        geometry: r.geometria,
      })),
    };
    // 🆕 Bajado de 1 hora a 1 minuto — con 1 hora, cada corrección que
    // hacíamos aquí tardaba hasta 1 hora en verse reflejada para
    // cualquiera que ya hubiera abierto el mapa antes, obligando a
    // usar modo incógnito para probar cambios. Con 1 minuto, el mapa
    // sigue cargando rápido en el uso normal, pero un cambio real se
    // nota casi de inmediato.
    const cuerpo = { ok: true, data: featureCollection, solo_territorio: soloTerritorio };
    // Tope de memoria: si se juntan muchos territorios guardados, se suelta el más viejo.
    if (cacheSecciones.size >= 40) cacheSecciones.delete(cacheSecciones.keys().next().value);
    cacheSecciones.set(soloTerritorio ? claveCache : estadoId, { hasta: Date.now() + 5 * 60 * 1000, cuerpo });
    res.set('Cache-Control', 'public, max-age=60');
    res.json(cuerpo);
  } catch (e) {
    console.error('Error sirviendo GeoJSON:', e);
    res.status(500).json({ ok: false, error: 'No se pudo cargar el mapa' });
  }
});

/**
 * GET /api/geo/estados
 * Público (sin autenticación) — lista los 32 estados para que el
 * formulario de Registro de Campaña deje elegir en cuál va a competir
 * el candidato, en vez de asumir siempre Tlaxcala.
 */
router.get('/estados', async (req, res) => {
  const resultado = await query('SELECT id, nombre FROM estados WHERE activo=true ORDER BY nombre', []);
  res.json({ ok: true, data: resultado.rows });
});

/**
 * GET /api/geo/municipios/:estadoId
 * Público (sin autenticación) — se necesita ANTES de que el candidato
 * tenga cuenta, para que elija su territorio real al registrarse.
 */
router.get('/municipios/:estadoId', async (req, res) => {
  const resultado = await query(
    'SELECT clave_ine, nombre FROM municipios WHERE estado_id=$1 ORDER BY nombre',
    [req.params.estadoId]
  );
  res.json({ ok: true, data: resultado.rows });
});

router.get('/localidades/:estadoId', (req, res) => {
  try {
    // 🔧 Solo hay localidades cargadas de Tlaxcala. Antes se devolvían
    // las de Tlaxcala sin importar qué estado se pidiera.
    if (parseInt(req.params.estadoId, 10) !== 29) {
      res.set('Cache-Control', 'public, max-age=3600');
      return res.json({ ok: true, data: [] });
    }
    if (!cacheLocalidades) {
      const rutaArchivo = path.join(__dirname, '../db/localidades_tlaxcala.json');
      cacheLocalidades = JSON.parse(fs.readFileSync(rutaArchivo, 'utf-8'));
    }
    res.set('Cache-Control', 'public, max-age=3600');
    res.json({ ok: true, data: cacheLocalidades });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'No se pudieron cargar las localidades' });
  }
});

export default router;
