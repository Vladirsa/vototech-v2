/**
 * 💰 COTIZACIÓN AUTOMÁTICA — una sola fuente de precios para el cotizador, el PDF y el correo.
 *
 * Si cambian los precios, se cambian AQUÍ y en ningún otro lado.
 * Todos los precios son por MES, en pesos mexicanos (MXN).
 * Es un ESTIMADO: el precio final se confirma con el padrón oficial del territorio.
 */

export const PRECIOS = {
  // Por número de electores (lista nominal) del municipio.
  municipal: [
    { hasta: 10000, basico: 4000, premium: 9000 },
    { hasta: 30000, basico: 6000, premium: 14000 },
    { hasta: 80000, basico: 12000, premium: 27000 },
    { hasta: 200000, basico: 25000, premium: 55000 },
    { hasta: Infinity, basico: 40000, premium: 75000 },
  ],
  judicial: {
    juez: { basico: 4000, premium: 8000 },
    magistrado: { basico: 8000, premium: 16000 },
    ministro: { basico: 15000, premium: 30000 },
  },
  distrital: { basico: 20000, premium: 45000 },
  estatal: { basico: 50000, premium: 115000 },
};

export const VIGENCIA_DIAS = 15;

export const CARACTERISTICAS = {
  basico: [
    'Mapa Electoral de tu territorio',
    'CRM de Promovidos con control de calidad',
    'Estructura de equipo',
    'Agenda e incidencias',
    'Funciona sin internet en campo',
  ],
  premium: [
    'Todo lo del plan Básico',
    'Reportes: estadística, priorización y ficha de sección',
    'Marketing: WhatsApp segmentado y reparto entre voluntarios',
    'Logística y Día de la Elección completo',
    'Centro de mando',
    'Jurídico, administración y respaldos',
    'Soporte prioritario',
  ],
};

export const TIPOS_ELECCION = [
  'ayuntamiento', 'pres_comunidad', 'dip_local', 'dip_federal', 'senador', 'gobernador', 'judicial',
];

export const NOMBRE_TIPO = {
  ayuntamiento: 'Presidencia Municipal', pres_comunidad: 'Presidencia de Comunidad',
  dip_local: 'Diputación Local', dip_federal: 'Diputación Federal', senador: 'Senaduría',
  gobernador: 'Gubernatura', judicial: 'Cargo judicial',
};

/** Qué familia de precio le toca a cada cargo. */
export function familiaDePrecio(tipo) {
  if (tipo === 'judicial') return 'judicial';
  if (tipo === 'gobernador' || tipo === 'senador') return 'estatal';
  if (tipo === 'dip_local' || tipo === 'dip_federal') return 'distrital';
  return 'municipal';
}

/** Precio de un municipio según sus electores. Sin dato (0) → null. */
export function planMunicipal(electores) {
  const n = Number(electores) || 0;
  if (n <= 0) return null;
  const tramo = PRECIOS.municipal.find((t) => n <= t.hasta) || PRECIOS.municipal[PRECIOS.municipal.length - 1];
  return { basico: tramo.basico, premium: tramo.premium };
}

/** Calcula los dos planes. Devuelve null en `basico/premium` si falta el dato necesario (municipal sin electores). */
export function calcularPlanes({ tipo, electores = 0, cargoJudicial = 'juez' }) {
  const familia = familiaDePrecio(tipo);
  if (familia === 'judicial') {
    const t = PRECIOS.judicial[cargoJudicial] || PRECIOS.judicial.juez;
    return { familia, ...t, nota: 'Las elecciones judiciales tienen topes de gasto menores por ley, por eso el precio es menor al de una campaña política tradicional.' };
  }
  if (familia === 'estatal') {
    return { familia, ...PRECIOS.estatal, nota: 'Cubre todo el estado. El precio final se confirma con la lista nominal estatal.' };
  }
  if (familia === 'distrital') {
    return { familia, ...PRECIOS.distrital, nota: 'Un distrito agrupa varios municipios. El precio final depende de cuántas secciones tiene tu distrito.' };
  }
  const p = planMunicipal(electores);
  if (!p) return { familia, basico: null, premium: null, nota: 'Falta el número de electores del municipio para calcular el precio.' };
  return { familia, ...p, nota: `Con base en ${Number(electores).toLocaleString('es-MX')} electores. El precio final se confirma con la lista nominal oficial de tu municipio.` };
}

/**
 * "Por diferencia": compara contratar todo el estado contra contratar cada municipio por separado.
 * @param municipios [{nombre, lista_nominal}]
 */
export function compararEstadoVsMunicipios(municipios) {
  const estatal = PRECIOS.estatal;
  let sumaBasico = 0, sumaPremium = 0, conDato = 0, sinDato = 0;
  for (const m of municipios) {
    const p = planMunicipal(m.lista_nominal);
    if (!p) { sinDato++; continue; }
    conDato++; sumaBasico += p.basico; sumaPremium += p.premium;
  }
  const completo = sinDato === 0 && conDato > 0;
  return {
    municipios_total: municipios.length, municipios_con_dato: conDato, municipios_sin_dato: sinDato, completo,
    estatal_basico: estatal.basico, estatal_premium: estatal.premium,
    suma_basico: sumaBasico, suma_premium: sumaPremium,
    diferencia_basico: sumaBasico - estatal.basico,    // positivo = el plan estatal sale más barato
    diferencia_premium: sumaPremium - estatal.premium,
    mas_conveniente_basico: sumaBasico > estatal.basico ? 'estatal' : 'municipios',
    mas_conveniente_premium: sumaPremium > estatal.premium ? 'estatal' : 'municipios',
  };
}

export const aMXN = (n) => (n == null ? '—' : `$${Math.round(n).toLocaleString('es-MX')}`);

export function cotizacionVigente(creadoEn, ahora = Date.now()) {
  const t = new Date(creadoEn).getTime();
  return Number.isFinite(t) && ahora - t <= VIGENCIA_DIAS * 86400000;
}

export function fechaVigencia(creadoEn) {
  return new Date(new Date(creadoEn).getTime() + VIGENCIA_DIAS * 86400000);
}

export function telefonoMexicano(t) {
  const d = String(t || '').replace(/\D/g, '');
  if (d.length === 10) return d;
  if (d.length === 12 && d.startsWith('52')) return d.slice(2);
  if (d.length === 13 && d.startsWith('521')) return d.slice(3);
  return null;
}
