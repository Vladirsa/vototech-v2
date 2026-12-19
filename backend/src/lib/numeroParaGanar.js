import { query } from '../db/pool.js';

/**
 * 🆕 NÚMERO PARA GANAR — el cálculo central de la estrategia.
 *
 * En México gana quien tiene MÁS VOTOS (mayoría relativa), no quien
 * pasa del 50%. Por eso todo se mide contra el RIVAL MÁS FUERTE:
 *
 *   número para ganar = votos esperados del rival + colchón + 1
 *
 * Reglas (salen de la auditoría AUD-2026-12-01):
 *  1. Los votos propios son la SUMA de los partidos que postulan al
 *     candidato (coalición o candidatura común), no un solo partido.
 *  2. El rival es el partido más votado que NO está en la coalición.
 *     Si la campaña captura la coalición del rival, sus votos se suman.
 *  3. Los votos se ajustan a la participación esperada de la elección
 *     que viene (una intermedia tiene menos votantes que una presidencial).
 *  4. El avance son SOLO los promovidos que dijeron "sí", por un factor
 *     de cumplimiento. No se suman encima del voto histórico (sería
 *     contar dos veces a la misma gente) y los "sin definir" no cuentan.
 *
 * Estas funciones son puras (no tocan la base de datos) para poder
 * probarlas: ver backend/test/numeroParaGanar.test.js
 */

export const FACTOR_CUMPLIMIENTO = 0.65; // de cada 100 comprometidos, se asume que 65 sí votan
export const COLCHON_PCT_DEFECTO = 5;    // ventaja de seguridad sobre el rival

/** Partidos del candidato: la coalición configurada o, si no hay, su partido. */
export function partidosDelCandidato(campana) {
  const lista = Array.isArray(campana?.coalicion) ? campana.coalicion.filter(Boolean) : [];
  const todos = new Set([campana?.partido, ...lista].filter(Boolean).map((p) => String(p).toLowerCase()));
  return [...todos];
}

/**
 * Cuánto se multiplican los votos de la elección de referencia para
 * estimar la que viene. Ej.: referencia con 60% de participación y se
 * espera 52% → 0.867. Sin datos suficientes devuelve 1 (sin ajuste).
 */
export function factorDeParticipacion({ totalVotosReferencia, listaNominalTotal, participacionEsperadaPct }) {
  const esperada = Number(participacionEsperadaPct);
  if (!Number.isFinite(esperada) || esperada <= 0 || !(listaNominalTotal > 0) || !(totalVotosReferencia > 0)) {
    return { factor: 1, participacionReferenciaPct: listaNominalTotal > 0 && totalVotosReferencia > 0 ? +((totalVotosReferencia / listaNominalTotal) * 100).toFixed(1) : null, ajustado: false };
  }
  const referencia = totalVotosReferencia / listaNominalTotal;
  const factor = Math.min(1.5, Math.max(0.3, esperada / 100 / referencia));
  return { factor, participacionReferenciaPct: +(referencia * 100).toFixed(1), ajustado: true };
}

/** Categoría según la ventaja (en puntos) sobre el rival más fuerte. */
export function clasificarPorMargen(margenPts) {
  if (Math.abs(margenPts) <= 5) return 'disputa';       // cualquiera puede ganar
  if (margenPts > 5) return 'consolidar';               // vamos arriba
  if (margenPts >= -10) return 'critica';               // abajo por poco
  if (margenPts >= -20) return 'recuperable';           // abajo, alcanzable con trabajo
  return 'perdida';                                     // abajo por mucho
}

/** Cálculo completo de una sección. */
export function calcularSeccion({ votos, listaNominal = 0, partidos, partidosRival = null, factorParticipacion = 1, colchonPct = COLCHON_PCT_DEFECTO, comprometidos = 0, factorCumplimiento = FACTOR_CUMPLIMIENTO }) {
  const mios = new Set(partidos);
  let propios = 0, total = 0, rival = null, votosRival = 0, masVotado = null, votosMasVotado = -1;
  for (const [partido, v0] of Object.entries(votos || {})) {
    const v = Number(v0) || 0;
    total += v;
    if (v > votosMasVotado) { votosMasVotado = v; masVotado = partido; }
    if (mios.has(partido)) propios += v;
    else if (v > votosRival) { votosRival = v; rival = partido; }
  }
  // 🆕 Rival en coalición: si la campaña indicó qué partidos postulan al
  // rival, sus votos se suman. Si un tercero fuera de esa coalición
  // resulta más votado que toda la coalición rival, el rival es ese tercero.
  const rivales = Array.isArray(partidosRival) ? partidosRival.filter((p) => p && !mios.has(p)) : [];
  if (rivales.length > 0) {
    const sumaRival = rivales.reduce((a, p) => a + (Number(votos?.[p]) || 0), 0);
    if (sumaRival >= votosRival) { votosRival = sumaRival; rival = rivales.join('+'); }
  }
  const margenPts = total > 0 ? ((propios - votosRival) / total) * 100 : 0;
  const rivalEsperado = votosRival * factorParticipacion;
  const propioEsperado = propios * factorParticipacion;
  const numeroParaGanar = Math.max(1, Math.floor(rivalEsperado * (1 + colchonPct / 100)) + 1);
  const votosAsegurados = comprometidos * factorCumplimiento;
  let metaPromovidos = Math.ceil(numeroParaGanar / factorCumplimiento);
  if (listaNominal > 0) metaPromovidos = Math.min(metaPromovidos, listaNominal);
  return {
    votos_totales: total,
    votos_propios: propios,
    rival_principal: rival,
    votos_rival: votosRival,
    mas_votado: masVotado,
    gana: propios > votosRival,
    margen_pts: +margenPts.toFixed(1),
    votantes_esperados: Math.round(total * factorParticipacion),
    voto_historico_esperado: Math.round(propioEsperado),
    rival_esperado: Math.round(rivalEsperado),
    numero_para_ganar: numeroParaGanar,
    votos_asegurados: Math.round(votosAsegurados),
    faltan_votos: Math.max(0, Math.ceil(numeroParaGanar - votosAsegurados)),
    meta_promovidos: metaPromovidos,
    promovidos_faltantes: Math.max(0, metaPromovidos - comprometidos),
    avance_pct: +Math.min(100, (votosAsegurados / numeroParaGanar) * 100).toFixed(1),
    prioridad: clasificarPorMargen(margenPts),
  };
}

/**
 * Columnas nuevas de la campaña (coalición, participación esperada y
 * colchón). Se crean solas la primera vez que se usan, para no depender
 * de correr una migración a mano. Ver también db/migracion_fase48.sql
 */
let columnasListas = null;
export function asegurarColumnasEstrategia() {
  if (!columnasListas) {
    columnasListas = query(
      `ALTER TABLE campanas
         ADD COLUMN IF NOT EXISTS coalicion TEXT[],
         ADD COLUMN IF NOT EXISTS coalicion_rival TEXT[],
         ADD COLUMN IF NOT EXISTS participacion_esperada NUMERIC(5,2),
         ADD COLUMN IF NOT EXISTS colchon_pct NUMERIC(5,2)`
    ).catch((e) => { columnasListas = null; throw e; });
  }
  return columnasListas;
}

/**
 * 🆕 Lee de la campaña todo lo que el cálculo necesita, en un solo
 * lugar, para que TODAS las pantallas usen los mismos supuestos.
 */
export async function cargarEstrategia(campanaId) {
  await asegurarColumnasEstrategia();
  const r = await query('SELECT partido, coalicion, coalicion_rival, participacion_esperada, colchon_pct FROM campanas WHERE id=$1', [campanaId]);
  const c = r.rows[0] || {};
  return {
    partidos: partidosDelCandidato(c),
    partidosRival: Array.isArray(c.coalicion_rival) && c.coalicion_rival.length > 0 ? c.coalicion_rival.map((p) => String(p).toLowerCase()) : null,
    colchonPct: c.colchon_pct != null ? Number(c.colchon_pct) : COLCHON_PCT_DEFECTO,
    participacionEsperadaPct: c.participacion_esperada != null ? Number(c.participacion_esperada) : null,
  };
}
