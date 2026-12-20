import { query } from '../db/pool.js';
import { puntoEnPoligono } from './geoUtils.js';
import { filtroTerritorioSql } from './territorio.js';

/**
 * 🆕 UBICACIÓN DE CASILLAS (listado oficial del INE)
 *
 * El INE publica, por estado, el "Listado de ubicación e integración de
 * casillas". Trae el domicilio de cada casilla (no coordenadas). Este
 * módulo:
 *   1. Lee el listado (Excel o CSV) y se queda SOLO con sección, tipo de
 *      casilla y domicilio.
 *   2. Convierte cada domicilio en un punto del mapa (geocodificación).
 *   3. Valida cada punto: una casilla siempre está dentro de su sección,
 *      así que si el punto cae fuera de ella se descarta.
 *   4. Lo copia a las casillas de una campaña, sin pisar los puntos que
 *      alguien ya acomodó a mano.
 *
 * 🔒 PRIVACIDAD: el listado del INE también trae los NOMBRES de los
 * ciudadanos que integran cada mesa (presidente, secretarios,
 * escrutadores). Aquí se descartan al leer el archivo: nunca se guardan.
 * Tampoco se usa el padrón electoral.
 */

let tablaLista = false;
export async function asegurarTablaCasillasIne() {
  if (tablaLista) return;
  await query(`CREATE TABLE IF NOT EXISTS casillas_ine (
    estado_id SMALLINT NOT NULL,
    anio INTEGER NOT NULL,
    seccion INTEGER NOT NULL,
    numero TEXT NOT NULL,
    tipo TEXT,
    ubicacion TEXT,
    municipio_nombre TEXT,
    localidad TEXT,
    lat DOUBLE PRECISION,
    lng DOUBLE PRECISION,
    confianza TEXT NOT NULL DEFAULT 'pendiente',
    consulta_usada TEXT,
    fuente TEXT,
    importado_en TIMESTAMPTZ DEFAULT now(),
    PRIMARY KEY (estado_id, anio, seccion, numero)
  )`, []);
  await query(`CREATE INDEX IF NOT EXISTS idx_casillas_ine_pend ON casillas_ine (estado_id, confianza)`, []);
  await query(`ALTER TABLE casillas ADD COLUMN IF NOT EXISTS ubicacion_fuente TEXT`, []);
  tablaLista = true;
}

// ───────────────────────── Lectura del archivo (funciones puras) ─────────────────────────

const sinAcentos = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const normal = (s) => sinAcentos(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Convierte "Básica 1", "Contigua 2", "Extraordinaria 1", "Especial 1",
 * "Extraordinaria 1 Contigua 1" o los códigos B, C1, E1, E1C1, S1 en el
 * código corto que usa VotoTech. Devuelve null si no lo reconoce.
 */
export function normalizarTipoCasilla(texto) {
  const t = normal(texto);
  if (!t) return null;
  // Ya viene como código: B, C1, E1, E1C1, S1
  const codigo = String(texto).trim().toUpperCase().replace(/\s+/g, '');
  if (/^(B|C\d+|E\d+(C\d+)?|S\d*)$/.test(codigo)) return codigo === 'S' ? 'S1' : codigo;
  const num = (palabra) => {
    const m = t.match(new RegExp(`${palabra}\\s*(\\d+)?`));
    return m ? (m[1] || '1') : null;
  };
  if (/extraordinaria/.test(t)) {
    const e = num('extraordinaria');
    const c = /contigua/.test(t) ? t.match(/contigua\s*(\d+)?/) : null;
    return c ? `E${e}C${c[1] || '1'}` : `E${e}`;
  }
  if (/especial/.test(t)) return `S${num('especial')}`;
  if (/contigua/.test(t)) return `C${num('contigua')}`;
  if (/basica|unica/.test(t)) return 'B';
  return null;
}

const quitarNumeroDelante = (s) => String(s ?? '').replace(/^\s*\d+\s*\)\s*/, '').trim(); // "37) CITLALTEPETL" → "CITLALTEPETL"

/** Busca en qué posición está cada columna que nos interesa. */
export function detectarColumnas(encabezados) {
  const col = { seccion: -1, casilla: -1, ubicacion: -1, municipio: -1, localidad: -1, entidad: -1, referencia: -1 };
  encabezados.forEach((h, i) => {
    const n = normal(h);
    if (!n) return;
    if (col.seccion < 0 && /^(seccion|sec)\b/.test(n)) col.seccion = i;
    else if (col.casilla < 0 && /^(casilla|tipo de casilla|tipo casilla|tipo)\b/.test(n)) col.casilla = i;
    else if (col.ubicacion < 0 && /(ubicacion|domicilio|direccion)/.test(n) && !/referencia/.test(n)) col.ubicacion = i;
    else if (col.referencia < 0 && /referencia/.test(n)) col.referencia = i;
    else if (col.municipio < 0 && /^(municipio|mun)\b/.test(n)) col.municipio = i;
    else if (col.localidad < 0 && /^(localidad|loc)\b/.test(n)) col.localidad = i;
    else if (col.entidad < 0 && /^(entidad|estado)\b/.test(n)) col.entidad = i;
  });
  return col;
}

/**
 * Recibe las filas de la hoja (arreglo de arreglos) y devuelve los
 * registros útiles. Solo toma las columnas necesarias: lo demás
 * (nombres de las personas que integran la mesa) ni se lee.
 */
export function filasDeTabla(filas) {
  let filaEncabezado = -1;
  let col = null;
  for (let i = 0; i < Math.min(filas.length, 25); i++) {
    const c = detectarColumnas(filas[i].map((x) => (x?.text ?? x?.result ?? x)));
    if (c.seccion >= 0 && c.casilla >= 0 && c.ubicacion >= 0) { filaEncabezado = i; col = c; break; }
  }
  if (!col) {
    return { registros: [], rechazadas: [], error: 'No encontré las columnas "Sección", "Casilla" y "Ubicación" en el archivo. Revisa que la primera fila tenga esos encabezados.' };
  }
  const valor = (fila, i) => {
    if (i < 0) return '';
    const v = fila[i];
    return String(v?.text ?? v?.result ?? v ?? '').replace(/\s+/g, ' ').trim();
  };
  const registros = [];
  const rechazadas = [];
  const vistos = new Set();
  let duplicadas = 0;
  const entidades = new Set();
  for (let r = filaEncabezado + 1; r < filas.length; r++) {
    const fila = filas[r];
    if (!fila || fila.every((x) => !String(x?.text ?? x ?? '').trim())) continue;
    const seccion = parseInt(valor(fila, col.seccion), 10);
    const numero = normalizarTipoCasilla(valor(fila, col.casilla));
    let ubicacion = valor(fila, col.ubicacion);
    if (col.referencia >= 0 && valor(fila, col.referencia)) ubicacion = `${ubicacion}, ${valor(fila, col.referencia)}`;
    const entidad = valor(fila, col.entidad);
    if (entidad) entidades.add(entidad);
    if (!Number.isInteger(seccion) || seccion < 1 || seccion > 9999) { rechazadas.push({ fila: r + 1, motivo: 'sección no válida' }); continue; }
    if (!numero) { rechazadas.push({ fila: r + 1, motivo: `tipo de casilla no reconocido: "${valor(fila, col.casilla)}"` }); continue; }
    if (!ubicacion) { rechazadas.push({ fila: r + 1, motivo: 'sin domicilio' }); continue; }
    const clave = `${seccion}|${numero}`;
    if (vistos.has(clave)) { duplicadas++; continue; }
    vistos.add(clave);
    registros.push({
      seccion,
      numero,
      ubicacion: ubicacion.slice(0, 600),
      municipio_nombre: quitarNumeroDelante(valor(fila, col.municipio)) || null,
      localidad: quitarNumeroDelante(valor(fila, col.localidad)) || null,
    });
  }
  return { registros, rechazadas, duplicadas, entidades: [...entidades], error: null };
}

/**
 * Seguro contra subir el archivo de OTRO estado (los números de sección
 * se repiten entre estados). Rechaza si la entidad del archivo no es la
 * elegida, o si casi ninguna sección existe en el estado elegido.
 */
export function validarContraEstado({ registros, entidades = [], seccionesDelEstado, nombreEstado }) {
  const norm = (s) => normal(s);
  if (entidades.length > 0) {
    const nuestro = norm(nombreEstado);
    const coincide = entidades.some((e) => {
      const n = norm(e);
      return n === nuestro || n.includes(nuestro) || nuestro.includes(n);
    });
    if (!coincide) return { ok: false, error: `El archivo dice que es de "${entidades[0]}", pero elegiste ${nombreEstado}. No se importó nada.` };
  }
  const total = registros.length;
  const existentes = registros.filter((r) => seccionesDelEstado.has(r.seccion)).length;
  if (total > 0 && existentes / total < 0.8) {
    return { ok: false, error: `Solo ${existentes} de ${total} secciones del archivo existen en ${nombreEstado}. Parece el archivo de otro estado. No se importó nada.` };
  }
  return { ok: true, existentes, total };
}

// ───────────────────────── Domicilio → consultas de ubicación ─────────────────────────

const REFERENCIAS = /\b(A \d+ METROS? (DE|DEL|DE LA)|FRENTE A|FRENTE AL|FRENTE A LA|ENTRE (CALLE|AVENIDA|AV|LAS|LOS)|ESQUINA CON|A UN COSTADO|JUNTO A|JUNTO AL|A ESPALDAS|CERCA DE|ATRAS DE|DETRAS DE)\b/;
const RUIDO = /\b(DOMICILIO CONOCIDO|SIN NUMERO|S\/N|SIN N[UÚ]MERO|NO\.?\s*S\/N)\b,?/gi;
const LUGARES = /\b(ESCUELA|PRIMARIA|SECUNDARIA|PREESCOLAR|JARDIN DE NINOS|KINDER|TELESECUNDARIA|BACHILLERATO|PLAZA|SALON|CASA EJIDAL|CASA DE SALUD|IGLESIA|TEMPLO|CANCHA|AUDITORIO|PALACIO MUNICIPAL|PRESIDENCIA|MERCADO|BIBLIOTECA|CENTRO|CLINICA|UNIDAD DEPORTIVA|DELEGACION|AGENCIA MUNICIPAL|COMISARIA)\b/;

/** Quita lo que confunde a un buscador de direcciones (referencias del tipo "a 80 metros de…"). */
export function limpiarUbicacion(texto) {
  let t = sinAcentos(String(texto || '')).toUpperCase().replace(/\s+/g, ' ').trim();
  const corte = t.search(REFERENCIAS);
  if (corte > 0) t = t.slice(0, corte);
  t = t.replace(RUIDO, '').replace(/\*[^*]*\*/g, '').replace(/\s+,/g, ',').replace(/,\s*,/g, ',').replace(/^[,\s]+|[,\s]+$/g, '');
  return t;
}

/** Nombre del inmueble, si el domicilio empieza por uno ("ESCUELA PRIMARIA 20 DE NOVIEMBRE"). */
export function nombreDelLugar(texto) {
  const primera = limpiarUbicacion(texto).split(',')[0].trim();
  return LUGARES.test(primera) ? primera : null;
}

/** De más a menos preciso: calle completa → nombre del lugar → solo la localidad. */
export function consultasParaDomicilio({ ubicacion, localidad, municipio, estado }) {
  const zona = [municipio, estado, 'México'].filter(Boolean).join(', ');
  const consultas = [];
  const limpio = limpiarUbicacion(ubicacion);
  if (limpio) consultas.push({ nivel: 'calle', texto: `${limpio}${localidad ? `, ${sinAcentos(localidad).toUpperCase()}` : ''}, ${zona}` });
  const lugar = nombreDelLugar(ubicacion);
  if (lugar) consultas.push({ nivel: 'lugar', texto: `${lugar}, ${localidad ? `${sinAcentos(localidad).toUpperCase()}, ` : ''}${zona}` });
  if (localidad) consultas.push({ nivel: 'localidad', texto: `${sinAcentos(localidad).toUpperCase()}, ${zona}` });
  return consultas;
}

// ───────────────────────── Geocodificador (OpenStreetMap / Nominatim) ─────────────────────────

const PAUSA_NOMINATIM_MS = 1100; // su política: máximo 1 consulta por segundo

/** Pregunta a Nominatim. Devuelve { lat, lng, preciso } o null. */
export async function geocodificarNominatim(texto) {
  const contacto = process.env.GEOCODER_CONTACTO || 'contacto@vototech.com.mx';
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=mx&q=${encodeURIComponent(texto)}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': `VotoTech/1.0 (${contacto})`, Accept: 'application/json' } });
  if (!resp.ok) throw new Error(`El buscador de direcciones respondió ${resp.status}`);
  const lista = await resp.json();
  const r = lista?.[0];
  if (!r) return null;
  const lat = parseFloat(r.lat);
  const lng = parseFloat(r.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  // place_rank 26 en adelante = calle, edificio o lugar concreto (no una colonia o pueblo completo)
  return { lat, lng, preciso: Number(r.place_rank) >= 26 };
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
let corriendo = false;
let progreso = { estado_id: null, procesadas: 0, ubicadas: 0, sin_ubicar: 0, inicio: null, fin: null, error: null };
export const estadoDelProceso = () => ({ corriendo, ...progreso });

/**
 * Ubica en el mapa las casillas pendientes de un estado, una por una, en
 * segundo plano. Se puede reanudar: solo toma las que siguen "pendiente".
 * Una a la vez en todo el servidor.
 */
export async function iniciarGeocodificacion(estadoId, { geocodificar = geocodificarNominatim, pausaMs = PAUSA_NOMINATIM_MS, esperar = false } = {}) {
  await asegurarTablaCasillasIne();
  if (corriendo) return { iniciado: false, motivo: 'Ya hay una ubicación de casillas en curso.' };
  corriendo = true;
  progreso = { estado_id: estadoId, procesadas: 0, ubicadas: 0, sin_ubicar: 0, inicio: new Date().toISOString(), fin: null, error: null };
  const trabajo = (async () => {
    try {
      const est = await query('SELECT nombre FROM estados WHERE id=$1', [estadoId]);
      const nombreEstado = est.rows[0]?.nombre || '';
      const secs = new Map();
      const geometriaDe = async (numero) => {
        if (!secs.has(numero)) {
          const r = await query('SELECT geometria FROM secciones WHERE estado_id=$1 AND numero=$2', [estadoId, numero]);
          secs.set(numero, r.rows[0]?.geometria || null);
        }
        return secs.get(numero);
      };
      let erroresSeguidos = 0;
      for (;;) {
        const sig = await query(
          `SELECT * FROM casillas_ine WHERE estado_id=$1 AND confianza='pendiente' ORDER BY seccion, numero LIMIT 1`,
          [estadoId]
        );
        const fila = sig.rows[0];
        if (!fila) break;
        const geometria = await geometriaDe(fila.seccion);
        let hallado = null;
        let fallaDeConexion = false;
        for (const c of consultasParaDomicilio({ ubicacion: fila.ubicacion, localidad: fila.localidad, municipio: fila.municipio_nombre, estado: nombreEstado })) {
          let r = null;
          try { r = await geocodificar(c.texto); } catch (e) { progreso.error = e.message; fallaDeConexion = true; }
          await dormir(pausaMs);
          // Una casilla siempre está dentro de su sección: si el punto cae fuera, es otro lugar.
          if (r && (!geometria || puntoEnPoligono(r.lat, r.lng, geometria))) {
            hallado = { ...r, consulta: c.texto, confianza: c.nivel !== 'localidad' && r.preciso ? 'exacta' : 'aproximada' };
            break;
          }
        }
        // Si el buscador falló, NO se marca "sin ubicar": se deja pendiente para
        // reintentar luego. Tras 5 fallas seguidas se detiene todo (reanudable).
        if (!hallado && fallaDeConexion) {
          erroresSeguidos++;
          if (erroresSeguidos >= 5) break;
          continue;
        }
        erroresSeguidos = 0;
        if (hallado) {
          await query(`UPDATE casillas_ine SET lat=$1, lng=$2, confianza=$3, consulta_usada=$4 WHERE estado_id=$5 AND anio=$6 AND seccion=$7 AND numero=$8`,
            [hallado.lat, hallado.lng, hallado.confianza, hallado.consulta, estadoId, fila.anio, fila.seccion, fila.numero]);
          progreso.ubicadas++;
        } else {
          await query(`UPDATE casillas_ine SET confianza='sin_ubicar' WHERE estado_id=$1 AND anio=$2 AND seccion=$3 AND numero=$4`,
            [estadoId, fila.anio, fila.seccion, fila.numero]);
          progreso.sin_ubicar++;
        }
        progreso.procesadas++;
      }
    } catch (e) {
      progreso.error = e.message;
    } finally {
      corriendo = false;
      progreso.fin = new Date().toISOString();
    }
  })();
  if (esperar) await trabajo;
  return { iniciado: true };
}

// ───────────────────────── Guardar, resumir y aplicar a una campaña ─────────────────────────

export async function guardarListado(estadoId, anio, registros, fuente) {
  await asegurarTablaCasillasIne();
  for (let i = 0; i < registros.length; i += 500) {
    const lote = registros.slice(i, i + 500).map((r) => ({ ...r, estado_id: estadoId, anio, fuente, tipo: r.numero }));
    await query(
      `INSERT INTO casillas_ine (estado_id, anio, seccion, numero, tipo, ubicacion, municipio_nombre, localidad, fuente)
       SELECT estado_id, anio, seccion, numero, tipo, ubicacion, municipio_nombre, localidad, fuente
       FROM jsonb_to_recordset($1::jsonb) AS t(estado_id smallint, anio int, seccion int, numero text, tipo text, ubicacion text, municipio_nombre text, localidad text, fuente text)
       ON CONFLICT (estado_id, anio, seccion, numero) DO UPDATE SET
         lat = CASE WHEN casillas_ine.ubicacion = EXCLUDED.ubicacion THEN casillas_ine.lat ELSE NULL END,
         lng = CASE WHEN casillas_ine.ubicacion = EXCLUDED.ubicacion THEN casillas_ine.lng ELSE NULL END,
         confianza = CASE WHEN casillas_ine.ubicacion = EXCLUDED.ubicacion THEN casillas_ine.confianza ELSE 'pendiente' END,
         ubicacion = EXCLUDED.ubicacion, municipio_nombre = EXCLUDED.municipio_nombre, localidad = EXCLUDED.localidad,
         fuente = EXCLUDED.fuente, importado_en = now()`,
      [JSON.stringify(lote)]
    );
  }
}

export async function resumenListado(estadoId) {
  await asegurarTablaCasillasIne();
  const r = await query(
    `SELECT anio, confianza, COUNT(*)::int AS total FROM casillas_ine WHERE estado_id=$1 GROUP BY anio, confianza ORDER BY anio DESC`,
    [estadoId]
  );
  const porAnio = {};
  for (const f of r.rows) {
    porAnio[f.anio] = porAnio[f.anio] || { anio: f.anio, total: 0, exacta: 0, aproximada: 0, sin_ubicar: 0, pendiente: 0 };
    porAnio[f.anio][f.confianza] = f.total;
    porAnio[f.anio].total += f.total;
  }
  return Object.values(porAnio);
}

/** Cuántas casillas de la campaña tienen ubicación disponible del INE y cuántas ya la usan. */
export async function resumenParaCampana(campana, estadoId, campanaId) {
  await asegurarTablaCasillasIne();
  const params = [estadoId];
  const filtro = filtroTerritorioSql(campana, estadoId, params);
  const r = await query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE ci.lat IS NOT NULL)::int AS con_punto
     FROM (SELECT DISTINCT ON (ci.seccion, ci.numero) ci.* FROM casillas_ine ci ORDER BY ci.seccion, ci.numero, ci.anio DESC) ci
     JOIN secciones s ON s.estado_id = $1 AND s.numero = ci.seccion
     WHERE ci.estado_id = $1 ${filtro}`,
    params
  );
  const anio = await query('SELECT MAX(anio) AS anio FROM casillas_ine WHERE estado_id=$1', [estadoId]);
  const usadas = await query(`SELECT COUNT(*)::int AS n FROM casillas WHERE campana_id=$1 AND ubicacion_fuente='ine'`, [campanaId]);
  return { ...r.rows[0], anio: anio.rows[0]?.anio || null, ya_aplicadas: usadas.rows[0].n };
}

/**
 * Copia las ubicaciones del INE a las casillas de la campaña. No pisa los
 * puntos que alguien acomodó a mano, salvo que se pida (sobrescribir).
 */
export async function aplicarACampana({ campana, estadoId, campanaId, sobrescribir = false }) {
  await asegurarTablaCasillasIne();
  const params = [campanaId, estadoId, !!sobrescribir];
  const filtro = filtroTerritorioSql(campana, estadoId, params);
  const r = await query(
    `INSERT INTO casillas (campana_id, seccion_id, numero, lat, lng, direccion, ubicacion_fuente)
     SELECT $1, s.id, ci.numero, ci.lat, ci.lng, LEFT(ci.ubicacion, 255), 'ine'
     FROM (SELECT DISTINCT ON (seccion, numero) * FROM casillas_ine
           WHERE estado_id = $2 AND lat IS NOT NULL AND confianza IN ('exacta','aproximada')
           ORDER BY seccion, numero, anio DESC) ci
     JOIN secciones s ON s.estado_id = $2 AND s.numero = ci.seccion
     WHERE true ${filtro}
     ON CONFLICT (campana_id, seccion_id, numero) DO UPDATE SET
       lat = EXCLUDED.lat, lng = EXCLUDED.lng, direccion = EXCLUDED.direccion, ubicacion_fuente = 'ine'
     WHERE $3::boolean OR casillas.ubicacion_fuente = 'ine' OR casillas.lat IS NULL
     RETURNING (xmax = 0) AS nueva`,
    params
  );
  const nuevas = r.rows.filter((f) => f.nueva).length;
  return { aplicadas: r.rows.length, nuevas, actualizadas: r.rows.length - nuevas };
}
