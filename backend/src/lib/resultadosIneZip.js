// Importador de resultados electorales del INE (bases "PEL", elecciones locales).
// Entrada: el ZIP tal como se descarga del INE (ej. AGS_PEL_2024.zip).
// Salida: resultados agregados POR SECCIÓN (votos por partido). Nunca datos de personas.
import { listarZip, leerEntrada } from './zipLector.js';

const TIPOS = { AYUN: 'ayuntamiento', DIP_LOC_MR: 'dip_local', DIP_LOC_RP: 'dip_local_rp', GOB: 'gobernador', PRE: 'presidencial', DIP_FED_MR: 'dip_federal', SEN_FED_MR: 'senador' };
const NOMBRE_TIPO = { presidencial: 'Presidencia de la República', dip_federal: 'Diputaciones federales (mayoría)', senador: 'Senadurías (mayoría)', ayuntamiento: 'Ayuntamientos', dip_local: 'Diputaciones locales (mayoría)', dip_local_rp: 'Diputaciones locales (rep. proporcional)', gobernador: 'Gubernatura' };
const RE_SEC = /^(\d{4})_SEE_(AYUN|DIP_LOC_MR|DIP_LOC_RP|GOB|PRE|DIP_FED_MR|SEN_FED_MR)_([A-Z]+)_SEC\.(csv|xlsx)$/i;

export function nombreTipo(t) { return NOMBRE_TIPO[t] || t; }

/** Separa una línea CSV respetando comillas. */
export function partirCsv(linea) {
  const r = []; let a = '', q = false;
  for (let i = 0; i < linea.length; i++) {
    const c = linea[i];
    if (q) { if (c === '"') { if (linea[i + 1] === '"') { a += '"'; i++; } else q = false; } else a += c; }
    else if (c === '"') q = true; else if (c === ',') { r.push(a); a = ''; } else a += c;
  }
  r.push(a); return r;
}

function nombrePartido(h) { return h.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 20); }
const ent = (v) => { const n = parseInt(String(v ?? '').replace(/[, ]/g, ''), 10); return Number.isFinite(n) ? n : null; };

/** Convierte el texto de un CSV "SEC" del INE a filas por sección. */
export function leerCsvSeccion(texto) {
  const lineas = texto.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lineas.length < 2) return { filas: [], partidos: [], errores: 0, avisos: ['El archivo está vacío.'] };
  const enc = partirCsv(lineas[0]).map((h) => h.trim().toUpperCase());
  const iSec = enc.indexOf('SECCION'), iEst = enc.indexOf('ID_ESTADO'), iVal = enc.indexOf('NUM_VOTOS_VALIDOS');
  // En las bases federales no existe NUM_VOTOS_VALIDOS: las columnas de partidos terminan en NUM_VOTOS_CAN_NREG.
  const iFin = iVal >= 0 ? iVal : enc.indexOf('NUM_VOTOS_CAN_NREG');
  const iTot = enc.indexOf('TOTAL_VOTOS'), iLn = enc.indexOf('LISTA_NOMINAL'), iCas = enc.indexOf('CASILLAS');
  const iAct = enc.indexOf('ACTAS_CASILLA-MEC');
  if (iSec < 0 || iEst < 0 || iFin < 0) return { filas: [], partidos: [], errores: 0, avisos: ['No tiene las columnas SECCION, ID_ESTADO y el cierre de votos (NUM_VOTOS_VALIDOS o NUM_VOTOS_CAN_NREG).'] };
  const inicio = Math.max(iCas, iAct) + 1;
  if (inicio <= 0 || inicio >= iFin) return { filas: [], partidos: [], errores: 0, avisos: ['No se encontraron columnas de partidos.'] };
  const cols = [];
  for (let c = inicio; c < iFin; c++) cols.push({ idx: c, partido: nombrePartido(enc[c]) });
  const filas = []; let errores = 0, desbalance = 0;
  for (const l of lineas.slice(1)) {
    const v = partirCsv(l);
    const seccion = ent(v[iSec]), estado = ent(v[iEst]);
    if (!seccion || !estado) { errores++; continue; }
    const votos = new Map(); let suma = 0;
    for (const c of cols) {
      const n = ent(v[c.idx]); if (n === null || !c.partido) continue;
      suma += n; votos.set(c.partido, (votos.get(c.partido) || 0) + n);
    }
    const validos = iVal >= 0 ? ent(v[iVal]) : null;
    if (iVal >= 0 && validos !== null && suma !== validos) desbalance++;
    filas.push({ estado, seccion, votos, ln: iLn >= 0 ? ent(v[iLn]) : null, total: iTot >= 0 ? ent(v[iTot]) : null, casillas: iCas >= 0 ? ent(v[iCas]) : null });
  }
  return { filas, partidos: [...new Set(cols.map((c) => c.partido))], errores, desbalance, avisos: [] };
}

/** Lee un ZIP del INE y devuelve las elecciones que reconoce. */
export function leerPaqueteIne(buffer) {
  const entradas = listarZip(buffer).filter((e) => !e.esCarpeta);
  const elecciones = [], ignorados = [], avisos = [];
  const vistos = new Set();
  const candidatos = entradas.map((e) => ({ e, m: RE_SEC.exec(e.nombre.split('/').pop()) })).filter((x) => x.m);
  for (const { e, m } of candidatos) {
    const [, anio, clave, , ext] = m;
    if (ext.toLowerCase() !== 'csv') continue; // se prefiere CSV; el xlsx trae lo mismo
    const tipo = TIPOS[clave.toUpperCase()];
    const k = `${tipo}|${anio}`; if (vistos.has(k)) continue; vistos.add(k);
    const r = leerCsvSeccion(leerEntrada(buffer, e).toString('utf8'));
    if (!r.filas.length) { avisos.push(`${tipo} ${anio}: ${r.avisos[0] || 'sin filas válidas'}`); continue; }
    const estados = [...new Set(r.filas.map((f) => f.estado))];
    elecciones.push({ tipo, anio: +anio, estadoId: estados[0], estadosEnArchivo: estados.length, archivo: e.nombre, filas: r.filas, partidos: r.partidos, errores: r.errores, desbalance: r.desbalance || 0 });
  }
  // elecciones que solo traen xlsx
  for (const { e, m } of candidatos) {
    if (m[4].toLowerCase() !== 'xlsx') continue;
    const k = `${TIPOS[m[2].toUpperCase()]}|${m[1]}`;
    if (!vistos.has(k)) { avisos.push(`${nombreTipo(TIPOS[m[2].toUpperCase()])} ${m[1]}: solo viene en Excel (xlsx). Por ahora se necesita el CSV.`); vistos.add(k); }
  }
  const usados = new Set(candidatos.map((x) => x.e.nombre));
  for (const e of entradas) if (!usados.has(e.nombre)) ignorados.push(e.nombre.split('/').pop());
  if (!elecciones.length && !avisos.length) avisos.push('No se reconoció ninguna elección de las que sé leer (archivos *_SEC.csv de ayuntamientos, diputaciones, gubernatura, presidencia o senadurías). Este ZIP puede ser de otro tipo (federal, judicial); envíame una muestra para agregar ese formato.');
  return { elecciones, avisos, ignorados: ignorados.length, ejemplosIgnorados: ignorados.slice(0, 5) };
}

/**
 * Guarda una elección en resultados_historicos.
 * mapaSecciones: Map("estado|seccion" -> seccion_id). consultar: función (sql, params).
 */
export async function guardarEleccion(el, mapaSecciones, consultar) {
  const sid = [], par = [], vot = [], lns = [], tots = [], cas = [];
  let sinSeccion = 0; const seccionesOk = new Set();
  for (const f of el.filas) {
    const id = mapaSecciones.get(`${f.estado}|${f.seccion}`);
    if (!id) { sinSeccion++; continue; }
    seccionesOk.add(id);
    for (const [p, v] of f.votos) {
      if (!v) continue; // los ceros no se guardan: no cambian ninguna suma
      sid.push(id); par.push(p); vot.push(v); lns.push(f.ln); tots.push(f.total); cas.push(f.casillas);
    }
  }
  let cargadas = 0;
  for (let k = 0; k < sid.length; k += 5000) {
    const s = (a) => a.slice(k, k + 5000);
    await consultar(
      `INSERT INTO resultados_historicos (seccion_id, tipo_eleccion, anio, partido, votos, lista_nominal, total_votos, casillas)
       SELECT a, $1::varchar, $2::smallint, b, c, d, e, f FROM unnest($3::int[], $4::text[], $5::int[], $6::int[], $7::int[], $8::int[]) AS t(a,b,c,d,e,f)
       ON CONFLICT (seccion_id, tipo_eleccion, anio, partido)
       DO UPDATE SET votos=EXCLUDED.votos, lista_nominal=EXCLUDED.lista_nominal, total_votos=EXCLUDED.total_votos, casillas=EXCLUDED.casillas`,
      [el.tipo, el.anio, s(sid), s(par), s(vot), s(lns), s(tots), s(cas)]
    );
    cargadas += s(sid).length;
  }
  return { cargadas, secciones: seccionesOk.size, sinSeccion };
}
