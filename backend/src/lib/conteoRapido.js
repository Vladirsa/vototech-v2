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
