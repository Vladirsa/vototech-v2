import { Router } from 'express';
import { query } from '../db/pool.js';
import { calcularSeccion, cargarEstrategia, factorDeParticipacion } from '../lib/numeroParaGanar.js';
import { requiereAuth } from '../middleware/auth.js';
import { tieneModulo } from '../middleware/permisos.js';
import { filtroAlcance } from '../lib/alcance.js';

const COLS_PROMOVIDO = { personas: ['p.registrado_por', 'p.asignado_seguimiento_a'], seccion: 'p.seccion_id' };

const router = Router();
router.use(requiereAuth);

/**
 * GET /api/dashboard/resumen
 * TODO lo que el candidato o el jefe de campaña necesitan ver en un
 * solo lugar — se calcula en el servidor para que el frontend haga
 * UNA sola llamada en vez de diez.
 */
router.get('/resumen', async (req, res) => {
  const campanaId = req.usuario.campana_id;
  const verDinero = await tieneModulo(req.usuario, 'finanzas');

  try {
    const campanaRes = await query(
      `SELECT nombre_candidato, partido, tipo_eleccion, territorio_tipo, territorio_id, fecha_eleccion, meta_votos
       FROM campanas WHERE id=$1`, [campanaId]
    );
    const campana = campanaRes.rows[0];

    let filtroTerritorio = '';
    const paramsTerr = [];
    if (campana.territorio_tipo === 'municipio' && campana.territorio_id) {
      filtroTerritorio = `AND s.municipio_id = (SELECT id FROM municipios WHERE estado_id=${req.usuario.estado_id} AND clave_ine=$1)`;
      paramsTerr.push(campana.territorio_id);
    } else if (campana.territorio_tipo === 'distrito_local' && campana.territorio_id) {
      filtroTerritorio = 'AND s.distrito_local = $1';
      paramsTerr.push(campana.territorio_id);
    } else if (campana.territorio_tipo === 'distrito_federal' && campana.territorio_id) {
      filtroTerritorio = 'AND s.distrito_federal = $1';
      paramsTerr.push(campana.territorio_id);
    }

    const seccionesRes = await query(
      `SELECT s.id, s.numero, s.lista_nominal, s.distrito_local FROM secciones s WHERE s.estado_id=${req.usuario.estado_id} ${filtroTerritorio}`,
      paramsTerr
    );
    const seccionIds = seccionesRes.rows.map((s) => s.id);
    const listaNominalTotal = seccionesRes.rows.reduce((s, r) => s + (r.lista_nominal || 0), 0);

    const anioRes = await query(`SELECT MAX(rh.anio) as anio FROM resultados_historicos rh JOIN secciones s ON s.id=rh.seccion_id WHERE rh.tipo_eleccion=$1 AND s.estado_id=${parseInt(req.usuario.estado_id, 10)}`, [campana.tipo_eleccion]);
    const anio = anioRes.rows[0]?.anio;
    let porSeccionVotos = {};
    if (anio && seccionIds.length > 0) {
      const hist = await query(
        `SELECT seccion_id, partido, votos FROM resultados_historicos WHERE tipo_eleccion=$1 AND anio=$2 AND seccion_id = ANY($3)`,
        [campana.tipo_eleccion, anio, seccionIds]
      );
      hist.rows.forEach((r) => {
        if (!porSeccionVotos[r.seccion_id]) porSeccionVotos[r.seccion_id] = {};
        porSeccionVotos[r.seccion_id][r.partido] = r.votos;
      });
    }

    // 🔒 Totales y "actividad reciente" según el alcance de quien mira:
    // un coordinador ve los números de SU territorio y equipo (así
    // coinciden con sus listas) y un promotor los suyos.
    const paramsPromos = [campanaId];
    const filtroPromos = await filtroAlcance(req.usuario, paramsPromos, COLS_PROMOVIDO);
    const promosRes = await query(
      `SELECT p.seccion_id, p.clasificacion, p.creado_en, p.comprometido, p.registrado_por
       FROM promovidos p WHERE p.campana_id=$1 ${filtroPromos}`,
      paramsPromos
    );

    let seccionesGanadas = 0, seccionesPerdidas = 0, seccionesConPromotores = 0, seccionesSinPromover = 0;
    const promosPorSeccion = {};
    promosRes.rows.forEach((p) => {
      if (!p.seccion_id) return;
      promosPorSeccion[p.seccion_id] = (promosPorSeccion[p.seccion_id] || 0) + 1;
    });

    // 🔧 REHECHO — mismo "número para ganar" que la Priorización: contra
    // el rival más fuerte, con coalición y participación esperada.
    const estrategia = await cargarEstrategia(campanaId);
    let totalRef = 0, lnRef = 0;
    seccionesRes.rows.forEach((s) => {
      const t = Object.values(porSeccionVotos[s.id] || {}).reduce((a, b) => a + b, 0);
      if (s.lista_nominal > 0 && t > 0) { totalRef += t; lnRef += s.lista_nominal; }
    });
    const participacion = factorDeParticipacion({ totalVotosReferencia: totalRef, listaNominalTotal: lnRef, participacionEsperadaPct: estrategia.participacionEsperadaPct });
    let numeroParaGanarTotal = 0;
    const secciohesCriticas = [];
    seccionesRes.rows.forEach((s) => {
      const votos = porSeccionVotos[s.id] || {};
      const c = calcularSeccion({ votos, listaNominal: s.lista_nominal || 0, partidos: estrategia.partidos, partidosRival: estrategia.partidosRival, factorParticipacion: participacion.factor, colchonPct: estrategia.colchonPct });
      const totalVotos = c.votos_totales;
      const gana = c.gana;
      if (totalVotos > 0) { numeroParaGanarTotal += c.numero_para_ganar; if (gana) seccionesGanadas++; else seccionesPerdidas++; }
      const numPromos = promosPorSeccion[s.id] || 0;
      if (numPromos > 0) seccionesConPromotores++; else seccionesSinPromover++;

      if (totalVotos > 0 && !gana) {
        // votos que faltaron para alcanzar al rival en la elección de referencia
        secciohesCriticas.push({ seccion: s.numero, deficit_votos: c.votos_rival - c.votos_propios + 1 });
      }
    });
    secciohesCriticas.sort((a, b) => a.deficit_votos - b.deficit_votos);

    const hoy = new Date().toISOString().slice(0, 10);
    const promovidosHoy = promosRes.rows.filter((p) => p.creado_en?.toISOString().slice(0, 10) === hoy).length;
    const comprometidosHoy = promosRes.rows.filter((p) => p.creado_en?.toISOString().slice(0, 10) === hoy && p.comprometido).length;

    const incidenciasRes = await query(`SELECT COUNT(*) as total FROM incidencias WHERE campana_id=$1 AND estado='activa'`, [campanaId]);
    const incidenciasActivas = parseInt(incidenciasRes.rows[0].total);

    const promovidosSeguros = promosRes.rows.filter((p) => p.comprometido).length;
    // Meta: la que capturó la campaña; si no hay, la suma del número para
    // ganar de sus secciones (antes era un 35% fijo de la lista nominal).
    const metaVotos = campana.meta_votos || numeroParaGanarTotal || Math.round(listaNominalTotal * 0.35);
    const faltanParaMeta = Math.max(0, metaVotos - promovidosSeguros);
    const diasRestantes = campana.fecha_eleccion
      ? Math.max(1, Math.ceil((new Date(campana.fecha_eleccion) - new Date()) / 86400000))
      : null;
    const ritmoNecesario = diasRestantes ? Math.ceil(faltanParaMeta / diasRestantes) : null;

    const agendaHoyRes = await query(
      `SELECT titulo, tipo, fecha_inicio, lugar FROM agenda
       WHERE campana_id=$1 AND fecha_inicio::date = CURRENT_DATE ORDER BY fecha_inicio`,
      [campanaId]
    );

    const reportesHoyRes = await query(
      `SELECT COUNT(*) as total FROM promovidos p WHERE p.campana_id=$1 AND p.creado_en::date = CURRENT_DATE ${filtroPromos}`,
      paramsPromos
    );
    const reportesHoy = parseInt(reportesHoyRes.rows[0].total);

    // 🆕 CORRECCIÓN REAL — antes SIEMPRE agrupaba por Distrito Local,
    // aunque la campaña fuera de un solo municipio (Ayuntamiento /
    // Presidencia de Comunidad). En una campaña municipal, TODAS las
    // secciones caen en el mismo distrito (o en unos pocos), así que
    // ese desglose no sirve de nada — la persona ve un solo bloque de
    // color y piensa que el módulo no funciona. Ahora, si la campaña
    // es de un solo municipio, se agrupa por SECCIÓN (mismo criterio
    // que ya usa "Dónde se está trabajando más" en la vista ejecutiva
    // y "municipios en riesgo" — ver dashboard/ejecutivo). Si la
    // campaña abarca varios municipios (Distrito Local/Federal,
    // estatal), se agrupa por MUNICIPIO, que sí varía de verdad. Solo
    // cuando la campaña es de Diputación (territorio realmente
    // organizado por distrito) se mantiene el desglose por distrito.
    const esCampanaDeUnMunicipio = campana.territorio_tipo === 'municipio';
    const esCampanaDeDistrito = campana.territorio_tipo === 'distrito_local' || campana.territorio_tipo === 'distrito_federal';
    let unidadActividad, actividadDistritoRes;
    if (esCampanaDeUnMunicipio) {
      unidadActividad = 'seccion';
      actividadDistritoRes = await query(
        `SELECT s.numero as clave, COUNT(*) as total
         FROM promovidos p JOIN secciones s ON s.id = p.seccion_id
         WHERE p.campana_id=$1 AND p.creado_en > now() - interval '7 days' ${filtroPromos}
         GROUP BY s.numero ORDER BY s.numero`,
        paramsPromos
      );
    } else if (esCampanaDeDistrito) {
      unidadActividad = 'distrito';
      const columnaDistrito = campana.territorio_tipo === 'distrito_federal' ? 's.distrito_federal' : 's.distrito_local';
      actividadDistritoRes = await query(
        `SELECT ${columnaDistrito} as clave, COUNT(*) as total
         FROM promovidos p JOIN secciones s ON s.id = p.seccion_id
         WHERE p.campana_id=$1 AND p.creado_en > now() - interval '7 days' AND ${columnaDistrito} IS NOT NULL ${filtroPromos}
         GROUP BY ${columnaDistrito} ORDER BY ${columnaDistrito}`,
        paramsPromos
      );
    } else {
      unidadActividad = 'municipio';
      actividadDistritoRes = await query(
        `SELECT m.nombre as clave, COUNT(*) as total
         FROM promovidos p JOIN secciones s ON s.id = p.seccion_id JOIN municipios m ON m.id = s.municipio_id
         WHERE p.campana_id=$1 AND p.creado_en > now() - interval '7 days' ${filtroPromos}
         GROUP BY m.nombre ORDER BY total DESC`,
        paramsPromos
      );
    }

    const actividadRecienteRes = await query(
      `SELECT p.nombre as promovido, u.nombre as promotor, p.creado_en, s.numero as seccion_numero
       FROM promovidos p JOIN usuarios u ON u.id = p.registrado_por
       LEFT JOIN secciones s ON s.id = p.seccion_id
       WHERE p.campana_id=$1 ${filtroPromos} ORDER BY p.creado_en DESC LIMIT 8`,
      paramsPromos
    );

    // 🔒 Nombres de personas del equipo: solo de tu rama (mandos: todos).
    const paramsEquipo = [campanaId];
    const filtroEquipo = await filtroAlcance(req.usuario, paramsEquipo, { personas: ['u.id'] });
    const mejorPromotorRes = await query(
      `SELECT u.id, u.nombre, COUNT(p.id) as total_promovidos,
              COUNT(p.id) FILTER (WHERE p.comprometido) as comprometidos
       FROM usuarios u LEFT JOIN promovidos p ON p.registrado_por = u.id AND p.campana_id=$1
       WHERE u.campana_id=$1 AND u.rol='promotor' ${filtroEquipo}
       GROUP BY u.id, u.nombre ORDER BY total_promovidos DESC LIMIT 1`,
      paramsEquipo
    );

    const coordinadoresRes = await query(
      `SELECT u.id, u.nombre, u.rol,
              (SELECT COUNT(*) FROM usuarios h WHERE h.parent_id = u.id) as equipo,
              (SELECT COUNT(*) FROM promovidos p2 JOIN usuarios h2 ON h2.id = p2.registrado_por
               WHERE h2.parent_id = u.id AND p2.campana_id=$1) as promovidos_equipo
       FROM usuarios u WHERE u.campana_id=$1 AND u.rol IN ('coord_general','coord_distrital','coord_municipal','coord_seccional') ${filtroEquipo}
       ORDER BY promovidos_equipo DESC`,
      paramsEquipo
    );

    const activosRes = await query(
      `SELECT tipo, COUNT(*) as total, COALESCE(SUM(cantidad),0) as cantidad_total, COALESCE(SUM(costo),0) as costo_total
       FROM activos WHERE campana_id=$1 GROUP BY tipo`,
      [campanaId]
    );
    const resumenActivos = {};
    activosRes.rows.forEach((a) => { resumenActivos[a.tipo] = { total: parseInt(a.total), cantidad: parseInt(a.cantidad_total), costo: parseFloat(a.costo_total) }; });

    const gastoRes = await query(`SELECT COALESCE(SUM(monto),0) as total FROM gastos_campana WHERE campana_id=$1`, [campanaId]);
    const gastoTotal = parseFloat(gastoRes.rows[0].total);

    const alertas = [];
    if (seccionesPerdidas > 0) alertas.push({ tipo: 'critica', texto: `Hay ${seccionesPerdidas} secciones en rojo — ritmo de recuperación insuficiente` });
    if (reportesHoy === 0) alertas.push({ tipo: 'advertencia', texto: 'Ningún promotor ha subido reporte hoy — verificar actividad de campo' });
    if (faltanParaMeta > 0 && promovidosSeguros === 0) alertas.push({ tipo: 'meta', texto: 'Meta al 0% — se necesita acelerar el ritmo' });
    alertas.push({ tipo: 'info', texto: `Hoy: ${agendaHoyRes.rows.length} eventos en agenda · ${reportesHoy} reportes de campo` });

    res.json({
      ok: true,
      data: {
        candidato: campana.nombre_candidato,
        meta_electoral: {
          promovidos_registrados: promosRes.rows.length,
          meta_votos: metaVotos,
          faltan_para_meta: faltanParaMeta,
          porcentaje: metaVotos > 0 ? +((promovidosSeguros / metaVotos) * 100).toFixed(1) : 0,
          ritmo_necesario: ritmoNecesario,
          dias_restantes: diasRestantes,
        },
        kpis: {
          secciones_ganadas: seccionesGanadas,
          secciones_perdidas: seccionesPerdidas,
          secciones_con_promotores: seccionesConPromotores,
          secciones_sin_promover: seccionesSinPromover,
          total_secciones: seccionesRes.rows.length,
          promovidos_hoy: promovidosHoy,
          comprometidos_hoy: comprometidosHoy,
          incidencias_activas: incidenciasActivas,
          promovidos_seguros: promovidosSeguros,
        },
        alertas,
        secciones_criticas: secciohesCriticas.slice(0, 6),
        agenda_hoy: agendaHoyRes.rows,
        // 🆕 Antes "actividad_por_distrito" con la clave fija
        // "distrito_local" (siempre). Ahora la clave se llama
        // "clave" (genérica) y se manda "unidad_actividad" para que
        // el frontend sepa qué etiqueta mostrar y qué representa
        // cada bloque del mapa de calor.
        actividad_por_distrito: actividadDistritoRes.rows,
        unidad_actividad: unidadActividad,
        actividad_reciente: actividadRecienteRes.rows,
        mejor_promotor: mejorPromotorRes.rows[0] || null,
        coordinadores: coordinadoresRes.rows,
        // 🔒 Dinero y costos solo para quien tiene el módulo de finanzas
        // (antes cualquier promotor veía cuánto ha gastado la campaña).
        activos: verDinero ? resumenActivos : null,
        gasto_total: verDinero ? gastoTotal : null,
      },
    });
  } catch (e) {
    console.error('Error en resumen de dashboard:', e);
    res.status(500).json({ ok: false, error: 'Error al calcular el resumen' });
  }
});

/**
 * GET /api/dashboard/ejecutivo
 * Versión ultra simplificada para el candidato — antes eran solo 5
 * números; ahora se agregan 3 gráficas (tendencia, comparativo de
 * territorio, y distribución) para dar contexto visual sin salirse
 * de esta misma vista rápida.
 */
router.get('/ejecutivo', async (req, res) => {
  const campanaId = req.usuario.campana_id;
  const campanaRes = await query('SELECT partido, tipo_eleccion, territorio_tipo, territorio_id, meta_votos FROM campanas WHERE id=$1', [campanaId]);
  const campana = campanaRes.rows[0];

  let filtroTerritorio = '';
  const paramsTerr = [];
  if (campana.territorio_tipo === 'municipio' && campana.territorio_id) {
    filtroTerritorio = `AND s.municipio_id = (SELECT id FROM municipios WHERE estado_id=${req.usuario.estado_id} AND clave_ine=$1)`;
    paramsTerr.push(campana.territorio_id);
  }

  // ── 1. % DE COBERTURA TERRITORIAL ──
  const totalSeccionesRes = await query(`SELECT COUNT(*) as total FROM secciones s WHERE s.estado_id=${req.usuario.estado_id} ${filtroTerritorio}`, paramsTerr);
  const filtroTerritorioCorrido = filtroTerritorio.replace('$1', '$2');
  const seccionesConPresenciaRes = await query(
    `SELECT COUNT(DISTINCT p.seccion_id) as total FROM promovidos p JOIN secciones s ON s.id=p.seccion_id
     WHERE p.campana_id=$1 ${filtroTerritorioCorrido}`,
    [campanaId, ...paramsTerr]
  );
  const totalSecciones = parseInt(totalSeccionesRes.rows[0].total) || 1;
  const seccionesConPresencia = parseInt(seccionesConPresenciaRes.rows[0].total) || 0;
  const coberturaPct = Math.round((seccionesConPresencia / totalSecciones) * 100);

  // ── 2. VOTO ESTIMADO ──
  const comprometidosRes = await query(`SELECT COUNT(*) as total FROM promovidos WHERE campana_id=$1 AND comprometido=true`, [campanaId]);
  const votoEstimado = parseInt(comprometidosRes.rows[0].total);

  // ── 3. TERRITORIO EN RIESGO — donde el histórico dice que vas
  // perdiendo. 🆕 LA CORRECCIÓN REAL: si la campaña es de un solo
  // municipio, agrupar por MUNICIPIO siempre da "1 de 1" — un dato
  // inútil, porque solo hay un municipio en juego. En ese caso se
  // agrupa por SECCIÓN en su lugar (igual que ya se hacía abajo, en
  // "comparativo_territorio" — aquí solo faltaba aplicar la misma
  // regla). Para distrito/estatal, sigue siendo por municipio.
  const agruparPorSeccion = campana.territorio_tipo === 'municipio';
  const anioRes = await query(`SELECT MAX(rh.anio) as anio FROM resultados_historicos rh JOIN secciones s ON s.id=rh.seccion_id WHERE rh.tipo_eleccion=$1 AND s.estado_id=${parseInt(req.usuario.estado_id, 10)}`, [campana.tipo_eleccion]);
  const anio = anioRes.rows[0]?.anio;
  let municipiosRiesgo = 0, totalMunicipios = 0;
  if (anio) {
    const filtroTerritorioCorrido3 = filtroTerritorio.replace('$1', '$3');
    const columnaAgrupacion = agruparPorSeccion ? 's.numero' : 'm.nombre';
    const porUnidad = await query(
      `SELECT ${columnaAgrupacion} as nombre, r.partido, SUM(r.votos) as votos
       FROM resultados_historicos r JOIN secciones s ON s.id=r.seccion_id JOIN municipios m ON m.id=s.municipio_id
       WHERE r.tipo_eleccion=$1 AND r.anio=$2 AND s.estado_id=${req.usuario.estado_id} ${filtroTerritorioCorrido3}
       GROUP BY ${columnaAgrupacion}, r.partido`,
      [campana.tipo_eleccion, anio, ...paramsTerr]
    );
    const agrupado = {};
    porUnidad.rows.forEach((r) => {
      if (!agrupado[r.nombre]) agrupado[r.nombre] = {};
      agrupado[r.nombre][r.partido] = parseInt(r.votos);
    });
    totalMunicipios = Object.keys(agrupado).length;
    Object.values(agrupado).forEach((votos) => {
      const ganador = Object.entries(votos).sort((a, b) => b[1] - a[1])[0];
      if (ganador && ganador[0] !== campana.partido) municipiosRiesgo++;
    });
  }

  // ── 4. ESTRUCTURA ACTIVA — % de promotores con actividad en 7 días ──
  const totalPromotoresRes = await query(`SELECT COUNT(*) as total FROM usuarios WHERE campana_id=$1 AND rol='promotor' AND activo != false`, [campanaId]);
  const promotoresActivosRes = await query(
    `SELECT COUNT(DISTINCT registrado_por) as total FROM promovidos WHERE campana_id=$1 AND creado_en > now() - interval '7 days'`,
    [campanaId]
  );
  const totalPromotores = parseInt(totalPromotoresRes.rows[0].total) || 1;
  const promotoresActivos = parseInt(promotoresActivosRes.rows[0].total) || 0;
  const estructuraActivaPct = Math.round((promotoresActivos / totalPromotores) * 100);

  // ── 5. AVANCE DIARIO — promedio de últimos 7 días ──
  const avanceRes = await query(
    `SELECT COUNT(*) as total FROM promovidos WHERE campana_id=$1 AND creado_en > now() - interval '7 days'`,
    [campanaId]
  );
  const avanceDiario = +(parseInt(avanceRes.rows[0].total) / 7).toFixed(1);

  // ══════════════════════════════════════════════════════════
  // 🆕 GRÁFICAS NUEVAS PARA LA VISTA EJECUTIVA
  // ══════════════════════════════════════════════════════════

  // 📈 Tendencia — promovidos capturados por día, últimos 14 días.
  // Se rellenan los días sin ningún registro con 0, para que la
  // línea se vea completa y no "salte" fechas.
  const tendenciaRes = await query(
    `SELECT creado_en::date as fecha, COUNT(*) as total
     FROM promovidos WHERE campana_id=$1 AND creado_en > now() - interval '14 days'
     GROUP BY creado_en::date ORDER BY fecha`,
    [campanaId]
  );
  const mapaTendencia = {};
  tendenciaRes.rows.forEach((r) => { mapaTendencia[r.fecha.toISOString().slice(0, 10)] = parseInt(r.total); });
  const tendencia14Dias = [];
  for (let i = 13; i >= 0; i--) {
    const fecha = new Date();
    fecha.setDate(fecha.getDate() - i);
    const clave = fecha.toISOString().slice(0, 10);
    tendencia14Dias.push({ fecha: clave, total: mapaTendencia[clave] || 0 });
  }

  // 📊 Comparativo por territorio — si la campaña es de un solo
  // municipio, compara por SECCIÓN (tiene más sentido, un municipio
  // no se compara consigo mismo); si es más grande (distrito/estatal),
  // compara por MUNICIPIO. Top 8, para que quepa bien en pantalla.
  let comparativoTerritorio = [];
  if (campana.territorio_tipo === 'municipio') {
    const porSeccion = await query(
      `SELECT s.numero as nombre, COUNT(*) as total FROM promovidos p JOIN secciones s ON s.id=p.seccion_id
       WHERE p.campana_id=$1 GROUP BY s.numero ORDER BY total DESC LIMIT 8`,
      [campanaId]
    );
    comparativoTerritorio = porSeccion.rows.map((r) => ({ nombre: `Secc. ${r.nombre}`, total: parseInt(r.total) }));
  } else {
    const porMuni = await query(
      `SELECT m.nombre, COUNT(*) as total FROM promovidos p
       JOIN secciones s ON s.id=p.seccion_id JOIN municipios m ON m.id=s.municipio_id
       WHERE p.campana_id=$1 GROUP BY m.nombre ORDER BY total DESC LIMIT 8`,
      [campanaId]
    );
    comparativoTerritorio = porMuni.rows.map((r) => ({ nombre: r.nombre, total: parseInt(r.total) }));
  }

  // 🍩 Distribución por clasificación estratégica
  const distribucionRes = await query(
    `SELECT clasificacion, COUNT(*) as total FROM promovidos WHERE campana_id=$1 GROUP BY clasificacion`,
    [campanaId]
  );
  const distribucionClasificacion = { base: 0, persuadible: 0, adversario: 0 };
  distribucionRes.rows.forEach((r) => { if (r.clasificacion in distribucionClasificacion) distribucionClasificacion[r.clasificacion] = parseInt(r.total); });

  res.json({
    ok: true,
    data: {
      cobertura_pct: coberturaPct,
      secciones_con_presencia: seccionesConPresencia,
      total_secciones: totalSecciones,
      voto_estimado: votoEstimado,
      meta_votos: campana.meta_votos,
      municipios_riesgo: municipiosRiesgo,
      total_municipios: totalMunicipios,
      // 🆕 Le dice al frontend qué palabra usar en la leyenda —
      // "municipios" o "secciones" — según cómo se agrupó arriba.
      unidad_riesgo: agruparPorSeccion ? 'secciones' : 'municipios',
      estructura_activa_pct: estructuraActivaPct,
      promotores_activos: promotoresActivos,
      total_promotores: totalPromotores,
      avance_diario: avanceDiario,
      tendencia_14_dias: tendencia14Dias,
      comparativo_territorio: comparativoTerritorio,
      distribucion_clasificacion: distribucionClasificacion,
    },
  });
});

export default router;
