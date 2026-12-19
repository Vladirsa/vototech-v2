/**
 * 🆕 CONTEO RÁPIDO CON COALICIONES (auditoría AUD-2026-12-01, hallazgos C3 y A3)
 *
 * En un acta real, cuando hay coalición, además de la casilla de cada
 * partido hay casillas para las combinaciones (ej. "MORENA-PT",
 * "MORENA-PT-PVEM"): es el voto de quien marcó dos o tres logos.
 *
 *  - Para el CANDIDATO cuentan todos: sus partidos solos + todas sus
 *    combinaciones.
 *  - Para cada PARTIDO, el voto de una combinación se reparte en partes
 *    iguales entre los partidos marcados; si sobra alguno, se le da al
 *    que tenga más votos propios en esa casilla (así lo hace el INE).
 *
 * Una combinación se guarda con sus partidos unidos por "+",
 * por ejemplo "morena+pt". Estas funciones no tocan la base de datos.
 */
const SEPARADOR = '+';
/** Claves que no son de ningún candidato registrado. */
export const CLAVES_SIN_CANDIDATO = ['no_registrados'];

/** "MORENA + pt" → ['morena','pt'] */
export function partidosDeClave(clave) {
  return String(clave || '').toLowerCase().split(SEPARADOR).map((p) => p.trim()).filter(Boolean);
}

/** Todas las combinaciones (de 2 o más) de una coalición, como aparecen en el acta. */
export function combinacionesDeCoalicion(partidos) {
  const lista = [...new Set((partidos || []).map((p) => String(p).toLowerCase()))];
  if (lista.length < 2 || lista.length > 5) return [];
  const combos = [];
  for (let mascara = 1; mascara < (1 << lista.length); mascara++) {
    const grupo = lista.filter((_, i) => mascara & (1 << i));
    if (grupo.length >= 2) combos.push(grupo);
  }
  // Primero la combinación completa, luego las más chicas.
  return combos.sort((a, b) => b.length - a.length).map((g) => g.join(SEPARADOR));
}

/**
 * Reparte los votos de UNA casilla entre partidos (método del INE).
 * Recibe { morena: 100, pt: 10, 'morena+pt': 7 } y regresa
 * { morena: 104, pt: 13 }.
 */
export function repartirPorPartido(votosCasilla) {
  const propios = {};
  const combos = [];
  for (const [clave, valor] of Object.entries(votosCasilla || {})) {
    const votos = Number(valor) || 0;
    const partes = partidosDeClave(clave);
    if (partes.length === 0) continue;
    if (partes.length === 1) propios[partes[0]] = (propios[partes[0]] || 0) + votos;
    else combos.push([partes, votos]);
  }
  const resultado = { ...propios };
  for (const [partes, votos] of combos) {
    const base = Math.floor(votos / partes.length);
    let sobrante = votos - base * partes.length;
    partes.forEach((p) => { resultado[p] = (resultado[p] || 0) + base; });
    // Los votos que sobran: uno a uno, empezando por el partido con más votos propios.
    const orden = [...partes].sort((a, b) => (propios[b] || 0) - (propios[a] || 0));
    for (let i = 0; sobrante > 0; i++, sobrante--) resultado[orden[i % orden.length]] += 1;
  }
  return resultado;
}

/** Votos de UNA casilla para un bloque de partidos (solos + sus combinaciones). */
export function votosDelBloque(votosCasilla, partidosBloque) {
  const bloque = new Set((partidosBloque || []).map((p) => String(p).toLowerCase()));
  let total = 0;
  for (const [clave, valor] of Object.entries(votosCasilla || {})) {
    const partes = partidosDeClave(clave);
    if (partes.length > 0 && partes.every((p) => bloque.has(p))) total += Number(valor) || 0;
  }
  return total;
}

/**
 * Resume todas las casillas capturadas.
 *  - casillas: [{ votos: {...}, nulos }]
 *  - partidos: los del candidato (principal + coalición)
 *  - partidosRival: coalición del rival, o null = el contrincante más votado
 */
export function resumirConteo({ casillas, partidos, partidosRival }) {
  const porPartido = {};
  let propios = 0, nulos = 0, validos = 0;
  const mios = new Set((partidos || []).map((p) => String(p).toLowerCase()));
  // Contrincantes cuando no se configuró rival: cada clave ajena cuenta
  // como un contrincante; una combinación ajena se junta con sus partidos.
  const ajenos = {};
  let rivalConfigurado = 0;

  for (const c of casillas || []) {
    const votos = c.votos || {};
    nulos += Number(c.nulos) || 0;
    for (const [p, v] of Object.entries(repartirPorPartido(votos))) porPartido[p] = (porPartido[p] || 0) + v;
    propios += votosDelBloque(votos, partidos);
    if (partidosRival?.length) rivalConfigurado += votosDelBloque(votos, partidosRival);
    for (const [clave, valor] of Object.entries(votos)) {
      const v = Number(valor) || 0;
      validos += v;
      const partes = partidosDeClave(clave);
      if (partes.length === 0 || partes.every((p) => mios.has(p)) || CLAVES_SIN_CANDIDATO.includes(partes[0])) continue;
      // Una combinación ajena pertenece al mismo candidato que su primer partido.
      ajenos[partes[0]] = (ajenos[partes[0]] || 0) + v;
    }
  }

  let rivalNombre = null, rivalVotos = 0;
  if (partidosRival?.length) {
    rivalNombre = partidosRival.join(SEPARADOR); rivalVotos = rivalConfigurado;
  } else {
    for (const [p, v] of Object.entries(ajenos)) if (v > rivalVotos) { rivalVotos = v; rivalNombre = p; }
  }
  const total = validos + nulos;
  return {
    votos_por_partido: porPartido,
    total_votos: total,
    total_nulos: nulos,
    candidato: {
      partidos: [...mios],
      votos: propios,
      pct: total > 0 ? +((propios / total) * 100).toFixed(1) : 0,
      rival: rivalNombre,
      votos_rival: rivalVotos,
      pct_rival: total > 0 ? +((rivalVotos / total) * 100).toFixed(1) : 0,
      diferencia_votos: propios - rivalVotos,
      diferencia_pts: total > 0 ? +(((propios - rivalVotos) / total) * 100).toFixed(1) : 0,
    },
  };
}

/**
 * 🆕 ESTIMACIÓN DEL RESULTADO FINAL con casillas parciales
 *
 * La suma de lo reportado engaña: si primero reportan tus zonas
 * fuertes, te ves arriba aunque al final pierdas. Para corregirlo se
 * compara cada sección YA COMPLETA contra lo que esa misma sección votó
 * en la elección de referencia:
 *
 *   "En las secciones que ya terminaron, mi candidatura sacó 1.10 veces
 *    lo que sacó la vez pasada, y el rival 0.95 veces."
 *
 * Ese cambio se aplica al histórico de TODO el territorio. Así una zona
 * fuerte que reporta primero no infla el resultado: se compara contra su
 * propio pasado, que también era fuerte.
 *
 * El margen de error sale de quitar una sección a la vez y ver cuánto
 * se mueve el resultado (método "jackknife").
 *
 * Recibe:
 *  - secciones: [{ a, r, t, ha, hr, ht }] por cada sección completa.
 *      a/r/t  = votos de hoy (candidatura, rival, total válido)
 *      ha/hr/ht = lo mismo en la elección de referencia
 *  - historico: { a, r, t } de todo el territorio
 *  - seccionesTerritorio: cuántas secciones tiene el territorio
 */
export const MINIMO_SECCIONES_ESTIMACION = 10;

export function estimarFinal({ secciones, historico, seccionesTerritorio }) {
  const utiles = (secciones || []).filter((s) => s.ht > 0 && s.t > 0);
  const base = { disponible: false, secciones_usadas: utiles.length, secciones_territorio: seccionesTerritorio || 0, minimo: MINIMO_SECCIONES_ESTIMACION };
  if (!historico || !(historico.t > 0) || !(historico.a > 0) || !(historico.r > 0)) {
    return { ...base, motivo: 'No hay resultados anteriores comparables para tu candidatura o para el rival.' };
  }
  if (utiles.length < MINIMO_SECCIONES_ESTIMACION) {
    return { ...base, motivo: `Se necesitan al menos ${MINIMO_SECCIONES_ESTIMACION} secciones con todas sus casillas reportadas. Van ${utiles.length}.` };
  }
  const calcular = (lista) => {
    let a = 0, r = 0, t = 0, ha = 0, hr = 0, ht = 0;
    for (const s of lista) { a += s.a; r += s.r; t += s.t; ha += s.ha; hr += s.hr; ht += s.ht; }
    if (!(ha > 0) || !(hr > 0) || !(ht > 0)) return null;
    const A = (a / ha) * historico.a, R = (r / hr) * historico.r, T = (t / ht) * historico.t;
    if (!(T > 0)) return null;
    return { A, R, T, dif: ((A - R) / T) * 100 };
  };
  const central = calcular(utiles);
  if (!central) return { ...base, motivo: 'En las secciones reportadas no hay votos anteriores de tu candidatura o del rival para comparar.' };

  // Margen de error: quitar una sección a la vez.
  const n = utiles.length;
  const parciales = [];
  for (let i = 0; i < n; i++) {
    const c = calcular(utiles.filter((_, k) => k !== i));
    if (c) parciales.push(c.dif);
  }
  let error = null;
  if (parciales.length >= 2) {
    const media = parciales.reduce((x, y) => x + y, 0) / parciales.length;
    const varianza = ((parciales.length - 1) / parciales.length) * parciales.reduce((x, y) => x + (y - media) ** 2, 0);
    // ±2 errores estándar (≈ 95%). Nunca menos de 1 punto: el método
    // supone que el cambio es parecido en todo el territorio, y eso
    // nunca se cumple al cien por ciento.
    error = Math.max(1, 2 * Math.sqrt(varianza));
  }
  const dif = central.dif;
  const lectura = error == null ? 'cerrado' : dif - error > 0 ? 'ventaja' : dif + error < 0 ? 'desventaja' : 'cerrado';
  return {
    ...base, disponible: true,
    pct_candidato: +((central.A / central.T) * 100).toFixed(1),
    pct_rival: +((central.R / central.T) * 100).toFixed(1),
    diferencia_pts: +dif.toFixed(1),
    margen_error_pts: error == null ? null : +error.toFixed(1),
    votos_candidato: Math.round(central.A), votos_rival: Math.round(central.R),
    lectura,
  };
}
