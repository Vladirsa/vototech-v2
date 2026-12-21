import { Router } from 'express';
import { filtroAlcance } from '../lib/alcance.js';
import { query } from '../db/pool.js';
import { requiereAuth } from '../middleware/auth.js';
import { ROLES_COORDINACION } from '../lib/pertenencia.js';
import { asegurarColumnasEstrategia, calcularSeccion, cargarEstrategia, factorDeParticipacion, FACTOR_CUMPLIMIENTO } from '../lib/numeroParaGanar.js';

const router = Router();
router.use(requiereAuth);

/**
 * GET /api/priorizacion
 * El corazón estratégico del sistema: cruza resultados históricos
 * reales con el avance actual de promovidos, y clasifica cada
 * sección del territorio del candidato en:
 *
 *   CRÍTICA     — perdimos por poco, alto impacto por cada promovido
 *   RECUPERABLE — perdimos, pero es posible con más esfuerzo
 *   DISPUTA     — empate técnico, puede irse para cualquier lado
 *   CONSOLIDAR  — ya ganamos, no descuidar
 *   PERDIDA     — perdimos por mucho, no gastar recursos aquí
 *
 * A diferencia de la v1, aquí el "score" prioritario también
 * pesa cuántos DÍAS quedan para la elección — mientras menos
 * días, más urgente se vuelve cerrar el déficit en las secciones
 * críticas (el ritmo diario necesario sube).
 */
/**
 * 🆕 Votos totales y lista nominal de TODO el territorio de la campaña
 * en una elección. Sirve para sacar el factor de participación (el
 * mismo que usa la lista de Priorización) desde la ficha de una sección.
 */
async function totalesDelTerritorio(campana, estadoId, tipoEleccion, anio) {
  const estado = parseInt(estadoId, 10);
  const params = [tipoEleccion, anio];
  let filtro = '';
  if (campana.territorio_tipo === 'municipio' && campana.territorio_id) {
    filtro = `AND s.municipio_id = (SELECT id FROM municipios WHERE estado_id=${estado} AND clave_ine=$3)`; params.push(campana.territorio_id);
  } else if (campana.territorio_tipo === 'distrito_local' && campana.territorio_id) {
    filtro = 'AND s.distrito_local = $3'; params.push(campana.territorio_id);
  } else if (campana.territorio_tipo === 'distrito_federal' && campana.territorio_id) {
    filtro = 'AND s.distrito_federal = $3'; params.push(campana.territorio_id);
  } else if (campana.territorio_tipo === 'seccion' && campana.territorio_id) {
    filtro = 'AND s.numero = $3'; params.push(campana.territorio_id);
  }
  const r = await query(
    `SELECT COALESCE(SUM(t.votos), 0)::bigint AS votos, COALESCE(SUM(t.ln), 0)::bigint AS ln FROM (
       SELECT s.id, MAX(s.lista_nominal) AS ln, SUM(r.votos) AS votos
       FROM resultados_historicos r JOIN secciones s ON s.id = r.seccion_id
       WHERE r.tipo_eleccion = $1 AND r.anio = $2 AND s.estado_id = ${estado} ${filtro}
       GROUP BY s.id HAVING MAX(s.lista_nominal) > 0
     ) t`,
    params
  );
  return { votos: Number(r.rows[0]?.votos || 0), listaNominal: Number(r.rows[0]?.ln || 0) };
}

const manejarPriorizacion = async (req, res) => {
  const campanaId = req.usuario.campana_id;
  const diasParam = parseInt(req.query.dias) || null;

  try {
    // 1. Traer la campaña para saber su territorio, partido y tipo de elección
    await asegurarColumnasEstrategia();
    const campanaRes = await query(
      `SELECT partido, tipo_eleccion, territorio_tipo, territorio_id, fecha_eleccion,
              coalicion, participacion_esperada, colchon_pct
       FROM campanas WHERE id = $1`,
      [campanaId]
    );
    const campana = campanaRes.rows[0];
    if (!campana) return res.status(404).json({ ok: false, error: 'Campaña no encontrada' });

    const diasRestantes = diasParam || (campana.fecha_eleccion
      ? Math.max(1, Math.ceil((new Date(campana.fecha_eleccion) - new Date()) / 86400000))
      : 365);

    // 2. Traer resultados históricos reales del tipo de elección de esta campaña,
    //    limitados al territorio del candidato (municipio/sección/todo el estado)
    let filtroTerritorio = '';
    const params = [campana.tipo_eleccion];
    if (campana.territorio_tipo === 'municipio' && campana.territorio_id) {
      filtroTerritorio = `AND s.municipio_id = (SELECT id FROM municipios WHERE estado_id=${req.usuario.estado_id} AND clave_ine=$2)`;
      params.push(campana.territorio_id);
    } else if (campana.territorio_tipo === 'distrito_local' && campana.territorio_id) {
      filtroTerritorio = 'AND s.distrito_local = $2';
      params.push(campana.territorio_id);
    } else if (campana.territorio_tipo === 'distrito_federal' && campana.territorio_id) {
      filtroTerritorio = 'AND s.distrito_federal = $2';
      params.push(campana.territorio_id);
    } else if (campana.territorio_tipo === 'seccion' && campana.territorio_id) {
      filtroTerritorio = 'AND s.numero = $2';
      params.push(campana.territorio_id);
    }

    const anioReciente = await query(
      `SELECT MAX(rh.anio) as anio FROM resultados_historicos rh JOIN secciones s ON s.id=rh.seccion_id WHERE rh.tipo_eleccion=$1 AND s.estado_id=${parseInt(req.usuario.estado_id, 10)}`,
      [campana.tipo_eleccion]
    );
    const anio = anioReciente.rows[0]?.anio;
    if (!anio) {
      return res.json({ ok: true, data: [], mensaje: 'Sin datos históricos para este tipo de elección todavía' });
    }
    params.push(anio);

    const historico = await query(
      `SELECT s.id as seccion_id, s.numero as seccion, s.lista_nominal,
              r.partido, r.votos
       FROM resultados_historicos r
       JOIN secciones s ON s.id = r.seccion_id
       WHERE r.tipo_eleccion = $1 ${filtroTerritorio} AND r.anio = $${params.length}
         AND s.estado_id = ${parseInt(req.usuario.estado_id, 10)}
       ORDER BY s.numero`,
      params
    );

    // 🆕 CORREGIDO — antes agrupaba por "clasificación" (campo ya
    // quitado del sistema, congelado con datos viejos). Ahora agrupa
    // por el campo real: comprometido=true ("sí va") y comprometido
    // IS NULL ("sin definir, todavía ganable") cuentan como votos
    // recuperables; comprometido=false ("no va") se excluye, igual
    // que antes se excluía "adversario".
    //
    // 🆕 CORREGIDO (2) — se agregó "no_va" a la consulta para poder
    // reportarlo abajo como "promovidos_adversarios" (antes ese campo
    // ni siquiera se consultaba, y se mandaba undefined al frontend).
    const promosRes = await query(
      `SELECT s.numero as seccion,
         COUNT(*) FILTER (WHERE p.comprometido = true) as si_va,
         COUNT(*) FILTER (WHERE p.comprometido = false) as no_va,
         COUNT(*) FILTER (WHERE p.comprometido IS NULL) as sin_definir
       FROM promovidos p
       JOIN secciones s ON s.id = p.seccion_id
       WHERE p.campana_id = $1
       GROUP BY s.numero`,
      [campanaId]
    );
    const promosPorSeccion = {};
    for (const fila of promosRes.rows) {
      promosPorSeccion[fila.seccion] = { si_va: parseInt(fila.si_va), no_va: parseInt(fila.no_va), sin_definir: parseInt(fila.sin_definir) };
    }

    // 3.5. TERCERA DIMENSIÓN DEL SCORING COMPUESTO — cobertura real de
    // estructura (promotores/coordinadores asignados vía Sectorización
    // en el mapa). Antes el score solo pesaba histórico + promovidos;
    // ahora una sección crítica SIN NADIE asignado sube de prioridad
    // (nadie la está trabajando todavía), y una que ya tiene equipo
    // baja un poco (ya se está atendiendo, aunque falte terminar).
    const estructuraRes = await query(
      `SELECT s.numero as seccion, COUNT(DISTINCT z.usuario_id) as personas
       FROM zonas_asignadas z JOIN secciones s ON s.id = z.seccion_id
       WHERE z.campana_id = $1 GROUP BY s.numero`,
      [campanaId]
    );
    const estructuraPorSeccion = {};
    estructuraRes.rows.forEach((r) => { estructuraPorSeccion[r.seccion] = parseInt(r.personas); });

    // 4. Agrupar histórico por sección
    const porSeccion = {};
    for (const fila of historico.rows) {
      if (!porSeccion[fila.seccion]) {
        porSeccion[fila.seccion] = { seccion_id: fila.seccion_id, lista_nominal: fila.lista_nominal, votos: {}, total: 0 };
      }
      porSeccion[fila.seccion].votos[fila.partido] = fila.votos;
      porSeccion[fila.seccion].total += fila.votos;
    }

    // 5. NÚMERO PARA GANAR por sección (ver lib/numeroParaGanar.js).
    // 🔧 REHECHO (auditoría AUD-2026-12-01): antes se calculaba como si
    // se ganara con 50% + 1, con un solo partido, sin ajustar la
    // participación y sumando promovidos encima del voto histórico.
    const estrategia = await cargarEstrategia(campanaId);
    const { partidos, partidosRival, colchonPct } = estrategia;
    let totalRef = 0, lnTotal = 0;
    for (const d of Object.values(porSeccion)) {
      if (d.lista_nominal > 0) { totalRef += d.total; lnTotal += d.lista_nominal; }
    }
    const participacion = factorDeParticipacion({
      totalVotosReferencia: totalRef, listaNominalTotal: lnTotal,
      participacionEsperadaPct: campana.participacion_esperada,
    });
    const analisis = [];

    for (const [seccNum, datos] of Object.entries(porSeccion)) {
      const promos = promosPorSeccion[seccNum] || { si_va: 0, no_va: 0, sin_definir: 0 };
      const c = calcularSeccion({
        votos: datos.votos, listaNominal: datos.lista_nominal || 0, partidos, partidosRival,
        factorParticipacion: participacion.factor, colchonPct, comprometidos: promos.si_va,
      });
      const ritmoDiario = diasRestantes > 0 ? +(c.promovidos_faltantes / diasRestantes).toFixed(1) : c.promovidos_faltantes;

      const prioridad = c.prioridad;
      const m = Math.abs(c.margen_pts);
      let score;
      if (prioridad === 'disputa') score = 90;
      else if (prioridad === 'critica') score = 80 - (m - 5) * 2;
      else if (prioridad === 'recuperable') score = 60 - (m - 10);
      else if (prioridad === 'consolidar') score = m <= 15 ? 40 : 15;
      else score = 5;

      // Urgencia por días restantes, y baja conforme avanza la meta de la sección.
      const factorUrgencia = diasRestantes < 30 ? 1.5 : diasRestantes < 90 ? 1.2 : 1;
      score = score * factorUrgencia * (1 - Math.min(0.7, (c.avance_pct / 100) * 0.5));

      // Cobertura de estructura: una sección prioritaria sin nadie
      // asignado sube 25%; con 3 o más personas baja un poco.
      const personasAsignadas = estructuraPorSeccion[seccNum] || 0;
      const esPrioritaria = ['critica', 'recuperable', 'disputa'].includes(prioridad);
      let ajusteEstructura = 1;
      if (esPrioritaria && personasAsignadas === 0) ajusteEstructura = 1.25;
      else if (esPrioritaria && personasAsignadas >= 3) ajusteEstructura = 0.85;
      score = score * ajusteEstructura;

      analisis.push({
        seccion: parseInt(seccNum),
        lista_nominal: datos.lista_nominal,
        votos_totales: c.votos_totales,
        votos_partido: c.votos_propios,          // suma de la coalición
        ganador_historico: c.mas_votado,
        rival_principal: c.rival_principal,
        votos_rival: c.votos_rival,
        margen_pct: c.margen_pts,                // puntos de ventaja (+) o desventaja (−) contra el rival
        votantes_esperados: c.votantes_esperados,
        voto_historico_esperado: c.voto_historico_esperado,
        numero_para_ganar: c.numero_para_ganar,
        votos_asegurados: c.votos_asegurados,
        avance_pct: c.avance_pct,
        meta_promovidos: c.meta_promovidos,
        // Se conservan estos nombres para no romper pantallas existentes:
        promovidos_base: promos.si_va,
        promovidos_persuadibles: promos.sin_definir,
        promovidos_adversarios: promos.no_va,
        deficit_votos: c.faltan_votos,           // votos que faltan por asegurar
        promovidos_necesarios: c.promovidos_faltantes,
        ritmo_diario_necesario: ritmoDiario,
        personas_asignadas: personasAsignadas,
        sin_cobertura: esPrioritaria && personasAsignadas === 0,
        prioridad,
        score: +score.toFixed(1),
      });
    }

    analisis.sort((a, b) => b.score - a.score);

    res.json({
      ok: true,
      data: analisis,
      dias_restantes: diasRestantes,
      // Con qué supuestos se calculó, para que el número se pueda explicar.
      supuestos: {
        partidos_del_candidato: partidos,
        partidos_del_rival: partidosRival,
        eleccion_referencia: `${campana.tipo_eleccion} ${anio}`,
        participacion_referencia_pct: participacion.participacionReferenciaPct,
        participacion_esperada_pct: participacion.ajustado ? Number(campana.participacion_esperada) : null,
        colchon_pct: colchonPct,
        factor_cumplimiento: FACTOR_CUMPLIMIENTO,
      },
      resumen: {
        criticas: analisis.filter(a => a.prioridad === 'critica').length,
        recuperables: analisis.filter(a => a.prioridad === 'recuperable').length,
        disputa: analisis.filter(a => a.prioridad === 'disputa').length,
        consolidar: analisis.filter(a => a.prioridad === 'consolidar').length,
        perdidas: analisis.filter(a => a.prioridad === 'perdida').length,
        promovidos_necesarios_total: analisis.reduce((s, a) => s + a.promovidos_necesarios, 0),
        numero_para_ganar_total: analisis.reduce((s, a) => s + a.numero_para_ganar, 0),
        votos_asegurados_total: analisis.reduce((s, a) => s + a.votos_asegurados, 0),
        secciones_prioritarias_sin_cobertura: analisis.filter(a => a.sin_cobertura).length,
      },
    });
  } catch (e) {
    console.error('Error en priorización:', e);
    res.status(500).json({ ok: false, error: 'Error calculando priorización' });
  }
};
router.get('/', manejarPriorizacion);

/**
 * 🆕 GET /api/priorizacion/metas-equipo
 * Reparte la META DE PROMOVIDOS de cada sección (sale del número para
 * ganar) entre las personas asignadas a esa sección, y la compara con
 * los comprometidos que cada quien ha capturado ahí.
 *
 * Antes cada persona tenía una "meta diaria" suelta, sin relación con
 * lo que su sección necesita para ganar. Reglas:
 *  - La meta de la sección se divide en partes iguales entre su equipo.
 *  - A cada persona se le cuentan los comprometidos ("sí va") que ELLA
 *    registró en ESA sección.
 *  - Las secciones prioritarias sin nadie asignado se listan aparte.
 * Solo lo ven coordinadores y mandos.
 */
router.get('/metas-equipo', async (req, res) => {
  if (!ROLES_COORDINACION.includes(req.usuario.rol)) {
    return res.status(403).json({ ok: false, error: 'Solo coordinadores y mandos pueden ver las metas del equipo.' });
  }
  const campanaId = req.usuario.campana_id;
  try {
    // Mismo cálculo que la Priorización, para que las metas coincidan.
    const captura = { codigo: 200, cuerpo: null, status(c) { this.codigo = c; return this; }, json(b) { this.cuerpo = b; return this; } };
    await manejarPriorizacion(req, captura);
    if (captura.codigo !== 200 || !captura.cuerpo?.ok) return res.status(captura.codigo).json(captura.cuerpo);
    const secciones = captura.cuerpo.data || [];
    const dias = captura.cuerpo.dias_restantes || null;
    const porNumero = new Map(secciones.map((s) => [s.seccion, s]));

    const [asignaciones, capturas] = await Promise.all([
      query(
        `SELECT z.usuario_id, u.nombre, u.rol, u.puesto, s.numero AS seccion
         FROM zonas_asignadas z
         JOIN usuarios u ON u.id = z.usuario_id AND u.campana_id = z.campana_id
         JOIN secciones s ON s.id = z.seccion_id
         WHERE z.campana_id = $1 AND COALESCE(u.activo, true) = true`,
        [campanaId]
      ),
      query(
        `SELECT p.registrado_por AS usuario_id, s.numero AS seccion, COUNT(*)::int AS comprometidos
         FROM promovidos p JOIN secciones s ON s.id = p.seccion_id
         WHERE p.campana_id = $1 AND p.comprometido = true
         GROUP BY p.registrado_por, s.numero`,
        [campanaId]
      ),
    ]);

    const equipoPorSeccion = new Map();
    asignaciones.rows.forEach((a) => {
      if (!porNumero.has(a.seccion)) return; // sección fuera del territorio o sin datos históricos
      if (!equipoPorSeccion.has(a.seccion)) equipoPorSeccion.set(a.seccion, []);
      equipoPorSeccion.get(a.seccion).push(a);
    });
    const hechos = new Map(capturas.rows.map((c) => [`${c.usuario_id}|${c.seccion}`, c.comprometidos]));

    const personas = new Map();
    for (const [numero, equipo] of equipoPorSeccion) {
      const sec = porNumero.get(numero);
      const parte = Math.ceil(sec.meta_promovidos / equipo.length);
      equipo.forEach((a) => {
        if (!personas.has(a.usuario_id)) personas.set(a.usuario_id, { id: a.usuario_id, nombre: a.nombre, rol: a.rol, puesto: a.puesto, secciones: [], meta: 0, comprometidos: 0 });
        const p = personas.get(a.usuario_id);
        const suyos = hechos.get(`${a.usuario_id}|${numero}`) || 0;
        p.secciones.push({ seccion: numero, prioridad: sec.prioridad, meta: parte, comprometidos: suyos, compartida_entre: equipo.length });
        p.meta += parte; p.comprometidos += suyos;
      });
    }
    const lista = [...personas.values()].map((p) => {
      const faltan = Math.max(0, p.meta - p.comprometidos);
      return {
        ...p,
        secciones: p.secciones.sort((a, b) => a.seccion - b.seccion),
        faltan,
        avance_pct: p.meta > 0 ? +Math.min(100, (p.comprometidos / p.meta) * 100).toFixed(1) : 0,
        ritmo_diario_necesario: dias ? +(faltan / dias).toFixed(1) : null,
      };
    }).sort((a, b) => a.avance_pct - b.avance_pct || b.faltan - a.faltan);

    const sinEquipo = secciones
      .filter((s) => ['disputa', 'critica', 'recuperable'].includes(s.prioridad) && !equipoPorSeccion.has(s.seccion))
      .map((s) => ({ seccion: s.seccion, prioridad: s.prioridad, meta_promovidos: s.meta_promovidos, numero_para_ganar: s.numero_para_ganar }))
      .sort((a, b) => b.meta_promovidos - a.meta_promovidos);

    res.json({
      ok: true,
      dias_restantes: dias,
      resumen: {
        personas_con_meta: lista.length,
        meta_total_repartida: lista.reduce((a, p) => a + p.meta, 0),
        comprometidos_total: lista.reduce((a, p) => a + p.comprometidos, 0),
        secciones_con_equipo: equipoPorSeccion.size,
        secciones_prioritarias_sin_equipo: sinEquipo.length,
      },
      data: lista,
      secciones_sin_equipo: sinEquipo.slice(0, 200),
    });
  } catch (e) {
    console.error('Error en metas del equipo:', e);
    res.status(500).json({ ok: false, error: 'No se pudieron calcular las metas del equipo' });
  }
});

/**
 * GET /api/priorizacion/hoy
 * "¿Qué hacer hoy?" — traduce el análisis de priorización en UNA
 * recomendación clara y accionable, según la fase de la campaña
 * (identificación / persuasión / cierre / movilización).
 */
router.get('/hoy', async (req, res) => {
  const campanaId = req.usuario.campana_id;

  try {
    const campanaRes = await query('SELECT fecha_eleccion FROM campanas WHERE id=$1', [campanaId]);
    const fechaEleccion = campanaRes.rows[0]?.fecha_eleccion;
    const dias = fechaEleccion
      ? Math.max(0, Math.ceil((new Date(fechaEleccion) - new Date()) / 86400000))
      : null;

    let fase, mensaje, icono;
    if (dias === null) {
      fase = 'sin_fecha'; icono = '📅';
      mensaje = 'Configura la fecha de tu elección para recibir recomendaciones diarias.';
    } else if (dias > 180) {
      fase = 'identificacion'; icono = '🔍';
      mensaje = 'Fase de identificación: enfócate en registrar promovidos y detectar quién es Base, Persuadible o Adversario en cada sección.';
    } else if (dias > 30) {
      fase = 'persuasion'; icono = '🤝';
      mensaje = 'Fase de persuasión: dale seguimiento a tus Persuadibles. Cada contacto extra suma — no dejes que pasen 15 días sin hablarles.';
    } else if (dias > 7) {
      fase = 'cierre'; icono = '🎯';
      mensaje = 'Fase de cierre: concentra el 80% del esfuerzo en las secciones Críticas y en Disputa. Ya no es momento de dispersarse.';
    } else if (dias > 0) {
      fase = 'movilizacion'; icono = '📢';
      mensaje = 'Última semana: confirma con todos tus Base que sepan dónde votar. Ya no busques persuadir, asegura que SALGAN A VOTAR.';
    } else {
      fase = 'dia_d'; icono = '🗳️';
      mensaje = '¡Es el día! Activa la lista de cacería: identifica quién de tus confirmados no ha votado.';
    }

    // Sección más urgente ahora mismo (la de mayor score)
    const topSeccion = await query(
      `SELECT s.numero FROM secciones s WHERE s.estado_id=${req.usuario.estado_id} LIMIT 1` // placeholder simplificado
    );

    res.json({ ok: true, data: { dias_restantes: dias, fase, icono, mensaje } });
  } catch (e) {
    console.error('Error en recomendación diaria:', e);
    res.status(500).json({ ok: false, error: 'Error calculando recomendación' });
  }
});

/**
 * 🆕 GET /api/priorizacion/densidad-promovidos
 * ESTE ENDPOINT NO EXISTÍA — el mapa lo llamaba (para el panel "Modo
 * Campaña": total promovidos, secciones trabajadas, Base/Persuadible/
 * Adversario) pero como no existía, la petición fallaba en silencio
 * y el panel siempre mostraba 0 en todo, aunque sí hubiera promovidos
 * reales (el otro panel, "Concentrado General", usa un endpoint
 * distinto que sí existe, por eso mostraba el número correcto).
 *
 * Devuelve, por cada sección con al menos un promovido, cuántos hay
 * en total y cuántos van a votar (sí/no/sin definir) — para pintar la
 * densidad en el mapa y sumar el resumen general.
 */
router.get('/densidad-promovidos', async (req, res) => {
  const campanaId = req.usuario.campana_id;
  try {
    // 🆕 Corregido — antes agrupaba por "clasificación" (campo muerto)
    const promosRes = await query(
      `SELECT s.numero as seccion,
         COUNT(*) FILTER (WHERE p.comprometido = true) as si_va,
         COUNT(*) FILTER (WHERE p.comprometido = false) as no_va,
         COUNT(*) FILTER (WHERE p.comprometido IS NULL) as sin_definir
       FROM promovidos p
       JOIN secciones s ON s.id = p.seccion_id
       WHERE p.campana_id = $1
       GROUP BY s.numero`,
      [campanaId]
    );
    const porSeccion = {};
    promosRes.rows.forEach((fila) => {
      const si = parseInt(fila.si_va), no = parseInt(fila.no_va), sin = parseInt(fila.sin_definir);
      porSeccion[fila.seccion] = { seccion: fila.seccion, total: si + no + sin, si_va: si, no_va: no, sin_definir: sin };
    });

    // 🆕 EL AJUSTE REAL — el desglose por sección (arriba) solo puede
    // incluir promovidos con una sección válida vinculada (si no
    // sabemos su sección, no hay dónde dibujarlos en el mapa). Pero
    // el TOTAL de la campaña sí debe contar a TODOS, con o sin
    // sección — si no, dos paneles distintos muestran números
    // distintos y parece un error aunque no lo sea. Aquí se manda
    // aparte el total de verdad, sin excluir a nadie.
    const totalRealRes = await query(
      `SELECT COUNT(*) as total FROM promovidos WHERE campana_id=$1`,
      [campanaId]
    );

    res.json({
      ok: true,
      data: Object.values(porSeccion),
      total_real: parseInt(totalRealRes.rows[0].total),
    });
  } catch (e) {
    console.error('Error en densidad de promovidos:', e);
    res.status(500).json({ ok: false, error: 'Error calculando densidad de promovidos' });
  }
});

/**
 * GET /api/priorizacion/seccion/:numero
 * Ficha técnica completa de UNA sección: padrón, resultados históricos
 * reales, promovidos actuales por clasificación, y qué falta para
 * ganarla — todo lo que el equipo necesita ver al tocar una sección
 * en el mapa.
 */
router.get('/seccion/:numero', async (req, res) => {
  const campanaId = req.usuario.campana_id;
  const numero = parseInt(req.params.numero);
  // 🆕 Ahora sí acepta el año que se le mande — antes SIEMPRE tomaba
  // el más reciente disponible (MAX(anio)) sin importar qué año
  // estuvieras viendo en el mapa. Si no se manda ninguno, sigue
  // usando el más reciente por defecto (mismo comportamiento de antes).
  const anioSolicitado = req.query.anio ? parseInt(req.query.anio) : null;

  try {
    // 🆕 Se agregó "territorio_tipo" — es lo que decide más abajo si
    // esta campaña organiza su equipo por Distrito Federal/Local
    // (elecciones de Gobernador, Senaduría, Diputación) o por Región
    // (elecciones de Ayuntamiento/Presidencia de Comunidad, donde solo
    // hay UN municipio en juego y "distrito" no organiza nada real).
    await asegurarColumnasEstrategia();
    const campanaRes = await query('SELECT partido, tipo_eleccion, territorio_tipo, territorio_id, fecha_eleccion, coalicion, colchon_pct FROM campanas WHERE id=$1', [campanaId]);
    const campana = campanaRes.rows[0];
    // 🆕 El mapa puede pedir otra elección (ej. Gobernador 2023) con ?tipo=; si no, la de la campaña.
    const tipoVer = /^[a-z_]{2,30}$/.test(String(req.query.tipo || '')) ? String(req.query.tipo) : campana.tipo_eleccion;

    // 🆕 Se agregó m.clave_ine y s.municipio_id — se necesitan para
    // buscar quién es responsable de ESTE municipio y, en campañas de
    // un solo municipio, a qué Región pertenece esta sección.
    const seccionRes = await query(
      `SELECT s.id, s.numero, s.lista_nominal, s.distrito_federal, s.distrito_local, s.municipio_id, m.nombre as municipio, m.clave_ine as municipio_clave
       FROM secciones s JOIN municipios m ON m.id=s.municipio_id
       WHERE s.estado_id=${req.usuario.estado_id} AND s.numero=$1`,
      [numero]
    );
    if (!seccionRes.rows[0]) return res.status(404).json({ ok: false, error: 'Sección no encontrada' });
    const seccion = seccionRes.rows[0];

    // 🆕 NUEVO — "Quién trabaja aquí" completo: antes el mapa pedía
    // fichaTecnica.equipo_en_seccion y fichaTecnica.responsable_* pero
    // este endpoint JAMÁS los mandaba (ni siquiera existían en la
    // respuesta) — por eso en el mapa esos renglones SIEMPRE se veían
    // en rojo como "Sin asignar", sin importar qué tan actualizada
    // estuviera en realidad la estructura de la campaña.
    //
    // Además, antes de esto la ficha SIEMPRE mostraba "Responsable de
    // Distrito Federal" / "Responsable de Distrito Local" sin importar
    // el tipo de elección — lo cual no tiene sentido en una campaña de
    // Ayuntamiento o Presidencia de Comunidad (un solo municipio: ahí
    // "distrito" no organiza nada del equipo real). Ahora, para ese
    // tipo de campañas se usa la Región (módulo "🌎 Regiones" dentro
    // de Estructura), que agrupa SECCIONES dentro del mismo municipio;
    // para el resto (Gobernador, Senaduría, Diputación Local/Federal)
    // se mantiene Distrito Federal / Distrito Local, que ahí sí aplica.
    const esCampanaDeUnMunicipio = campana.territorio_tipo === 'municipio';

    // 🆕 CORRECCIÓN REAL — "equipo_en_seccion" solo leía usuarios dados
    // de alta con territorio_tipo='seccion' directamente en la tabla
    // usuarios. Pero "Modo Sectorización" (trazar zonas en el mapa)
    // asigna en OTRA tabla (zonas_asignadas — ver routes/zonas.js), así
    // que un responsable puesto por ahí nunca aparecía aquí, aunque la
    // asignación sí se hubiera guardado bien. Ahora se combinan las
    // dos fuentes.
    const [equipoSeccionRes, equipoPorZonaRes, responsableMunicipioRes] = await Promise.all([
      query(
        `SELECT nombre, rol, puesto FROM usuarios
         WHERE campana_id=$1 AND territorio_tipo='seccion' AND territorio_id=$2 AND activo != false
         ORDER BY rol, nombre`,
        [campanaId, numero]
      ),
      query(
        `SELECT u.nombre, u.rol, 'Asignado por Sectorización' as puesto FROM zonas_asignadas z
         JOIN usuarios u ON u.id = z.usuario_id
         WHERE z.campana_id=$1 AND z.seccion_id=$2 AND u.activo != false
         ORDER BY u.nombre`,
        [campanaId, seccion.id]
      ),
      query(
        `SELECT nombre FROM usuarios
         WHERE campana_id=$1 AND territorio_tipo='municipio' AND territorio_id=$2 AND activo != false
         ORDER BY nombre LIMIT 1`,
        [campanaId, seccion.municipio_clave]
      ),
    ]);
    const responsableMunicipio = responsableMunicipioRes.rows[0] || null;
    // Se combinan las dos fuentes evitando mostrar a la misma persona dos veces.
    const equipoCombinado = [...equipoSeccionRes.rows];
    equipoPorZonaRes.rows.forEach((z) => {
      if (!equipoCombinado.some((e) => e.nombre === z.nombre)) equipoCombinado.push(z);
    });

    let responsableDistritoFederal = null, responsableDistritoLocal = null;
    let region = null, responsableRegion = null;

    if (esCampanaDeUnMunicipio) {
      // La región agrupa SECCIONES (unidad_tipo='seccion') cuando la
      // campaña es de un solo municipio — ver obtenerUnidadTipo() en
      // estructura.js, que arma estas regiones con ese mismo criterio.
      const regionRes = await query(
        `SELECT id, nombre FROM regiones_campana
         WHERE campana_id=$1 AND unidad_tipo='seccion' AND $2 = ANY(municipios_ids) LIMIT 1`,
        [campanaId, numero]
      );
      region = regionRes.rows[0] || null;
      if (region) {
        const coordRes = await query(
          `SELECT nombre FROM usuarios WHERE campana_id=$1 AND region_id=$2 AND rol='coord_regional' AND activo != false LIMIT 1`,
          [campanaId, region.id]
        );
        responsableRegion = coordRes.rows[0] || null;
      }
    } else {
      const [drfRes, drlRes] = await Promise.all([
        query(
          `SELECT nombre FROM usuarios WHERE campana_id=$1 AND territorio_tipo='distrito_federal' AND territorio_id=$2 AND activo != false ORDER BY nombre LIMIT 1`,
          [campanaId, seccion.distrito_federal]
        ),
        query(
          `SELECT nombre FROM usuarios WHERE campana_id=$1 AND territorio_tipo='distrito_local' AND territorio_id=$2 AND activo != false ORDER BY nombre LIMIT 1`,
          [campanaId, seccion.distrito_local]
        ),
      ]);
      responsableDistritoFederal = drfRes.rows[0] || null;
      responsableDistritoLocal = drlRes.rows[0] || null;
    }

    // Resultados históricos reales (el año pedido, o el más reciente si no se especificó)
    let anio = anioSolicitado;
    if (!anio) {
      const anioRes = await query(`SELECT MAX(rh.anio) as anio FROM resultados_historicos rh JOIN secciones s ON s.id=rh.seccion_id WHERE rh.tipo_eleccion=$1 AND s.estado_id=${req.usuario.estado_id}`, [tipoVer]);
      anio = anioRes.rows[0]?.anio;
    }
    let votos = {}, totalVotos = 0, ganador = null, casillasSeccion = 0;
    if (anio) {
      const historico = await query(
        `SELECT partido, votos, casillas FROM resultados_historicos WHERE seccion_id=$1 AND tipo_eleccion=$2 AND anio=$3 ORDER BY votos DESC`,
        [seccion.id, tipoVer, anio]
      );
      historico.rows.forEach((r) => { votos[r.partido] = r.votos; totalVotos += r.votos; });
      ganador = historico.rows[0]?.partido || null;
      casillasSeccion = historico.rows[0]?.casillas || 0;
    }

    // 🆕 Corregido — promovidos actuales de esta sección, por si van a votar
    const promosRes = await query(
      `SELECT COUNT(*) FILTER (WHERE comprometido=true) as si_va, COUNT(*) FILTER (WHERE comprometido=false) as no_va, COUNT(*) FILTER (WHERE comprometido IS NULL) as sin_definir
       FROM promovidos WHERE campana_id=$1 AND seccion_id=$2`,
      [campanaId, seccion.id]
    );
    const promos = { si_va: parseInt(promosRes.rows[0].si_va), no_va: parseInt(promosRes.rows[0].no_va), sin_definir: parseInt(promosRes.rows[0].sin_definir) };

    // 🗣️ Contexto humano para el candidato antes de visitar la sección:
    // qué necesidades declara la gente (encuesta rápida) y si hay algo
    // grave que deba saber para ser empático, no solo llegar a pedir el voto.
    const encuestaRes = await query(
      `SELECT encuesta FROM promovidos WHERE campana_id=$1 AND seccion_id=$2 AND encuesta IS NOT NULL`,
      [campanaId, seccion.id]
    );
    const conteoNecesidades = {};
    encuestaRes.rows.forEach((r) => {
      const necesidad = r.encuesta?.necesidad_principal;
      if (necesidad) conteoNecesidades[necesidad] = (conteoNecesidades[necesidad] || 0) + 1;
    });

    // 🔒 Casos delicados de personas: solo si esa gente está en tu alcance.
    const paramsSituaciones = [campanaId, seccion.id];
    const filtroSituaciones = await filtroAlcance(req.usuario, paramsSituaciones, { personas: ['registrado_por', 'asignado_seguimiento_a'], seccion: 'seccion_id' });
    const situacionesRes = await query(
      `SELECT nombre, situacion_grave, creado_en FROM promovidos
       WHERE campana_id=$1 AND seccion_id=$2 AND situacion_grave IS NOT NULL AND situacion_grave != ''
       ${filtroSituaciones}
       ORDER BY creado_en DESC LIMIT 10`,
      paramsSituaciones
    );

    // Cálculo de déficit — misma fórmula que el Motor de Priorización general
    // 🆕 CORREGIDO — esta fórmula todavía usaba "promos.base" y
    // "promos.persuadible" (campos muertos desde la simplificación a
    // Sí/No/Sin definir). El resultado era NaN, que se propagaba a
    // TODA la ficha de la sección: déficit_votos, promovidos_necesarios,
    // ritmo_diario y total_promovidos salían todos como NaN o vacíos —
    // esto es lo que hacía ver la ficha "desactualizada" en el mapa.
    // Ahora usa los campos reales: si_va + sin_definir cuentan como
    // votos recuperables, igual que en el Motor de Priorización general.
    // 🔧 REHECHO — ahora usa el mismo "número para ganar" que la
    // Priorización: contra el rival más fuerte, sumando la coalición y
    // sin contar dos veces a los promovidos.
    // 🆕 También aplica el ajuste de participación esperada, con el
    // mismo factor de todo el territorio que usa la Priorización, para
    // que la ficha y la lista den el mismo número. Solo se ajusta
    // cuando se está viendo la elección de la campaña; si el mapa pide
    // otra elección (ej. Gobernador), se muestra sin ajuste.
    const estrategia = await cargarEstrategia(campanaId);
    let participacionFicha = { factor: 1, participacionReferenciaPct: null, ajustado: false };
    if (anio && tipoVer === campana.tipo_eleccion && estrategia.participacionEsperadaPct != null) {
      const totales = await totalesDelTerritorio(campana, req.usuario.estado_id, tipoVer, anio);
      participacionFicha = factorDeParticipacion({
        totalVotosReferencia: totales.votos, listaNominalTotal: totales.listaNominal,
        participacionEsperadaPct: estrategia.participacionEsperadaPct,
      });
    }
    const calc = calcularSeccion({
      votos, listaNominal: seccion.lista_nominal || 0, partidos: estrategia.partidos, partidosRival: estrategia.partidosRival,
      factorParticipacion: participacionFicha.factor,
      colchonPct: estrategia.colchonPct, comprometidos: promos.si_va,
    });
    const votosPartido = calc.votos_propios;
    const deficit = calc.faltan_votos;
    const promovidosNecesarios = calc.promovidos_faltantes;

    const diasRestantes = campana.fecha_eleccion
      ? Math.max(1, Math.ceil((new Date(campana.fecha_eleccion) - new Date()) / 86400000))
      : null;

    // 🆕 Perfil demográfico (Censo 2020, lista nominal por sexo). Si la
    // tabla aún no existe (nadie ha subido datos), simplemente no se manda.
    let demografia = null;
    try {
      const d = await query('SELECT datos FROM demografia_seccion WHERE seccion_id=$1', [seccion.id]);
      demografia = d.rows[0]?.datos || null;
    } catch { demografia = null; }

    res.json({
      ok: true,
      data: {
        seccion: seccion.numero,
        demografia,
        municipio: seccion.municipio,
        lista_nominal: seccion.lista_nominal,
        distrito_federal: seccion.distrito_federal,
        distrito_local: seccion.distrito_local,
        partido_campana: campana.partido,
        anio_historico: anio,
        votos_historicos: votos,
        total_votos_historico: totalVotos,
        ganador_historico: ganador,
        casillas: casillasSeccion,
        participacion_pct: seccion.lista_nominal > 0 && totalVotos > 0 ? +((totalVotos / seccion.lista_nominal) * 100).toFixed(1) : null,
        promovidos: promos,
        // 🆕 CORREGIDO — antes: promos.base + promos.persuadible + promos.adversario (NaN)
        total_promovidos: promos.si_va + promos.no_va + promos.sin_definir,
        deficit_votos: Math.round(deficit),
        promovidos_necesarios: promovidosNecesarios,
        // 🆕 Mismos datos que la lista de Priorización
        numero_para_ganar: calc.numero_para_ganar,
        meta_promovidos: calc.meta_promovidos,
        votos_asegurados: calc.votos_asegurados,
        rival_principal: calc.rival_principal,
        participacion_ajustada: participacionFicha.ajustado,
        participacion_esperada_pct: participacionFicha.ajustado ? estrategia.participacionEsperadaPct : null,
        ritmo_diario: diasRestantes ? +(promovidosNecesarios / diasRestantes).toFixed(1) : null,
        necesidades_declaradas: conteoNecesidades,
        situaciones_graves: situacionesRes.rows,
        // 🆕 NUEVO — datos reales de "quién trabaja aquí", antes
        // ausentes por completo de esta respuesta.
        tipo_estructura: esCampanaDeUnMunicipio ? 'regional' : 'distrital',
        equipo_en_seccion: equipoCombinado,
        responsable_municipio: responsableMunicipio,
        region: region,
        responsable_region: responsableRegion,
        responsable_distrito_federal: responsableDistritoFederal,
        responsable_distrito_local: responsableDistritoLocal,
      },
    });
  } catch (e) {
    console.error('Error en ficha técnica de sección:', e);
    res.status(500).json({ ok: false, error: 'Error al cargar la ficha técnica' });
  }
});

/**
 * GET /api/priorizacion/municipio/:claveIne
 * Ficha técnica del MUNICIPIO completo: cuántas secciones tiene,
 * quién lo gobierna actualmente, población electoral agregada,
 * semáforo de cuántas secciones se ganan/disputan/hay que recuperar,
 * y resultados históricos acumulados de todo el municipio.
 */
router.get('/municipio/:claveIne', async (req, res) => {
  const campanaId = req.usuario.campana_id;
  const claveIne = parseInt(req.params.claveIne);

  try {
    const campanaRes = await query('SELECT partido, tipo_eleccion FROM campanas WHERE id=$1', [campanaId]);
    const campana = campanaRes.rows[0];
    // 🆕 El mapa puede pedir otra elección (ej. Gobernador 2023) con ?tipo=; si no, la de la campaña.
    const tipoVer = /^[a-z_]{2,30}$/.test(String(req.query.tipo || '')) ? String(req.query.tipo) : campana.tipo_eleccion;

    const municipioRes = await query(`SELECT nombre FROM municipios WHERE estado_id=$2 AND clave_ine=$1`, [claveIne, req.usuario.estado_id]);
    if (!municipioRes.rows[0]) return res.status(404).json({ ok: false, error: 'Municipio no encontrado' });

    const secciones = await query(
      `SELECT s.id, s.numero, s.lista_nominal FROM secciones s
       JOIN municipios m ON m.id=s.municipio_id WHERE m.estado_id=${req.usuario.estado_id} AND m.clave_ine=$1`,
      [claveIne]
    );
    const seccionIds = secciones.rows.map((s) => s.id);
    const listaNominalTotal = secciones.rows.reduce((s, r) => s + (r.lista_nominal || 0), 0);

    // 🆕 CORRECCIÓN — antes este endpoint SIEMPRE usaba el año más
    // reciente (MAX(anio)), sin importar qué año seleccionara el
    // usuario arriba en el mapa. Por eso la ficha técnica del
    // municipio se quedaba pegada en 2024 aunque cambiaras a 2021.
    // Ahora, si el frontend manda ?anio=2021, se respeta ese año.
    const anioSolicitado = req.query.anio ? parseInt(req.query.anio) : null;
    let anio = anioSolicitado;
    if (!anio) {
      const anioRes = await query(`SELECT MAX(rh.anio) as anio FROM resultados_historicos rh JOIN secciones s ON s.id=rh.seccion_id WHERE rh.tipo_eleccion=$1 AND s.estado_id=${req.usuario.estado_id}`, [tipoVer]);
      anio = anioRes.rows[0]?.anio;
    }

    let votosPorPartido = {}, totalVotos = 0, totalCasillas = 0, ganador = null;
    let semaforo = { ganamos: 0, disputa: 0, recuperar: 0 };

    if (anio && seccionIds.length > 0) {
      const historico = await query(
        `SELECT seccion_id, partido, votos, casillas FROM resultados_historicos
         WHERE tipo_eleccion=$1 AND anio=$2 AND seccion_id = ANY($3)`,
        [tipoVer, anio, seccionIds]
      );

      const porSeccion = {};
      const casillasVistas = new Set();
      historico.rows.forEach((r) => {
        votosPorPartido[r.partido] = (votosPorPartido[r.partido] || 0) + r.votos;
        totalVotos += r.votos;
        if (!porSeccion[r.seccion_id]) porSeccion[r.seccion_id] = {};
        porSeccion[r.seccion_id][r.partido] = r.votos;
        if (!casillasVistas.has(`${r.seccion_id}`)) { casillasVistas.add(`${r.seccion_id}`); totalCasillas += r.casillas || 0; }
      });

      ganador = Object.entries(votosPorPartido).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

      // Semáforo: cada sección según la ventaja contra el rival más fuerte
      // 🔧 REHECHO — antes medía contra el 50% y con un solo partido.
      const estrategiaMun = await cargarEstrategia(campanaId);
      Object.values(porSeccion).forEach((votos) => {
        const c = calcularSeccion({ votos, partidos: estrategiaMun.partidos, partidosRival: estrategiaMun.partidosRival, colchonPct: estrategiaMun.colchonPct });
        if (c.votos_totales === 0) return;
        if (Math.abs(c.margen_pts) <= 5) semaforo.disputa++;
        else if (c.gana) semaforo.ganamos++;
        else semaforo.recuperar++;
      });
    }

    // 🆕 Corregido — promovidos actuales del municipio, por si van a votar
    const promosRes = await query(
      `SELECT COUNT(*) FILTER (WHERE p.comprometido=true) as si_va, COUNT(*) FILTER (WHERE p.comprometido=false) as no_va, COUNT(*) FILTER (WHERE p.comprometido IS NULL) as sin_definir
       FROM promovidos p
       JOIN secciones s ON s.id = p.seccion_id
       WHERE p.campana_id=$1 AND s.id = ANY($2)`,
      [campanaId, seccionIds]
    );
    const promovidos = { si_va: parseInt(promosRes.rows[0].si_va), no_va: parseInt(promosRes.rows[0].no_va), sin_definir: parseInt(promosRes.rows[0].sin_definir) };
    const totalPromovidos = promovidos.si_va + promovidos.no_va + promovidos.sin_definir;

    res.json({
      ok: true,
      data: {
        municipio: municipioRes.rows[0].nombre,
        clave_ine: claveIne,
        total_secciones: secciones.rows.length,
        gobierna_actualmente: ganador,
        poblacion_electoral: {
          lista_nominal: listaNominalTotal,
          votos_totales: totalVotos,
          participacion_pct: listaNominalTotal > 0 ? +((totalVotos / listaNominalTotal) * 100).toFixed(1) : null,
          casillas: totalCasillas,
        },
        semaforo,
        resultados_historicos: { anio, votos_por_partido: votosPorPartido, total_votos: totalVotos },
        promovidos,
        total_promovidos: totalPromovidos,
        penetracion_pct: listaNominalTotal > 0 ? +((totalPromovidos / listaNominalTotal) * 100).toFixed(2) : 0,
      },
    });
  } catch (e) {
    console.error('Error en ficha técnica de municipio:', e);
    res.status(500).json({ ok: false, error: 'Error al cargar la ficha técnica del municipio' });
  }
});

// ════════════════════════════════════════════════════════════════════
// 🆕 COMPETENCIA HISTÓRICA — clasifica cada sección con TODAS las
// elecciones cargadas para el estado (ej. Edomex: Gobernador 2023 +
// Ayuntamiento, Dip. local, Dip. federal, Senado y Presidencia 2024).
//   · Bastión: el mismo partido fue el más votado en todas, margen ≥ 15 pts
//   · Ventaja: el mismo partido en todas, margen de 5 a 15 pts
//   · Disputa: el más votado cambió, o el margen promedio es < 5 pts
// Se comparan PARTIDOS (no coaliciones). Datos agregados, nunca personales.
// ════════════════════════════════════════════════════════════════════
const ORDEN_TIPO = { gobernador: 1, presidencial: 2, senador: 3, dip_federal: 4, dip_local: 5, ayuntamiento: 6, pres_comunidad: 7 };
const ETIQUETA_TIPO = { gobernador: 'Gobernador', presidencial: 'Presidencia', senador: 'Senado', dip_federal: 'Dip. federal', dip_local: 'Dip. local', ayuntamiento: 'Ayuntamiento', pres_comunidad: 'Pdte. comunidad' };
const cacheCompetencia = new Map(); // estado → { hasta, valor }

function clasificar(elecciones) {
  if (!elecciones.length) return null;
  const ganadores = elecciones.map((e) => e.ganador);
  const conteo = {};
  ganadores.forEach((g) => { conteo[g] = (conteo[g] || 0) + 1; });
  const ganador = Object.entries(conteo).sort((a, b) => b[1] - a[1])[0][0];
  const margen = elecciones.reduce((s, e) => s + e.margen, 0) / elecciones.length;
  const cambios = new Set(ganadores).size > 1;
  const tipo = cambios || margen < 5 ? 'disputa' : margen >= 15 ? 'bastion' : 'ventaja';
  return { tipo, ganador, margen: Math.round(margen * 10) / 10, cambios, secuencia: [...new Set(ganadores)] };
}

async function competenciaDelEstado(estadoId) {
  const guardado = cacheCompetencia.get(estadoId);
  if (guardado && guardado.hasta > Date.now()) return guardado.valor;
  const r = await query(
    `WITH t AS (
       SELECT r.seccion_id, r.tipo_eleccion, r.anio, r.partido, r.votos,
              SUM(r.votos) OVER w AS total,
              ROW_NUMBER() OVER (PARTITION BY r.seccion_id, r.tipo_eleccion, r.anio ORDER BY r.votos DESC, r.partido) AS rn
       FROM resultados_historicos r JOIN secciones s ON s.id = r.seccion_id
       WHERE s.estado_id = $1
       WINDOW w AS (PARTITION BY r.seccion_id, r.tipo_eleccion, r.anio)
     )
     SELECT s.numero AS seccion, m.clave_ine AS municipio, s.lista_nominal, t.tipo_eleccion, t.anio,
            MAX(CASE WHEN t.rn = 1 THEN t.partido END) AS ganador,
            MAX(CASE WHEN t.rn = 1 THEN t.votos END) AS v1,
            COALESCE(MAX(CASE WHEN t.rn = 2 THEN t.votos END), 0) AS v2,
            MAX(t.total) AS total
     FROM t JOIN secciones s ON s.id = t.seccion_id JOIN municipios m ON m.id = s.municipio_id
     WHERE t.rn <= 2
     GROUP BY s.numero, m.clave_ine, s.lista_nominal, t.tipo_eleccion, t.anio`,
    [estadoId]
  );
  const porSeccion = {}; const elecciones = new Map();
  for (const f of r.rows) {
    const total = Number(f.total) || 0;
    if (!total) continue;
    const llave = `${f.tipo_eleccion}|${f.anio}`;
    elecciones.set(llave, { tipo: f.tipo_eleccion, anio: Number(f.anio), etiqueta: `${ETIQUETA_TIPO[f.tipo_eleccion] || f.tipo_eleccion} ${f.anio}` });
    const s = porSeccion[f.seccion] || (porSeccion[f.seccion] = { municipio: f.municipio, ln: f.lista_nominal || 0, elecciones: [] });
    s.elecciones.push({ llave, ganador: f.ganador, margen: ((Number(f.v1) - Number(f.v2)) / total) * 100, total });
  }
  const ordenElecciones = [...elecciones.values()].sort((a, b) => a.anio - b.anio || (ORDEN_TIPO[a.tipo] || 9) - (ORDEN_TIPO[b.tipo] || 9));
  const posicion = new Map(ordenElecciones.map((e, i) => [`${e.tipo}|${e.anio}`, i]));
  for (const s of Object.values(porSeccion)) {
    s.elecciones.sort((a, b) => posicion.get(a.llave) - posicion.get(b.llave));
    Object.assign(s, clasificar(s.elecciones));
    s.participacion = s.ln > 0 ? Math.round((s.elecciones.reduce((x, e) => x + e.total, 0) / s.elecciones.length / s.ln) * 100) : null;
  }
  const valor = { elecciones: ordenElecciones, porSeccion };
  if (cacheCompetencia.size > 40) cacheCompetencia.clear();
  cacheCompetencia.set(estadoId, { hasta: Date.now() + 10 * 60 * 1000, valor });
  return valor;
}

/**
 * GET /api/priorizacion/competencia
 * Clasificación de TODAS las secciones del estado de la campaña (para
 * colorear el mapa en modo "Competencia" y la ficha de sección).
 */
router.get('/competencia', async (req, res) => {
  try {
    const { elecciones, porSeccion } = await competenciaDelEstado(req.usuario.estado_id);
    const data = {};
    for (const [sec, s] of Object.entries(porSeccion)) {
      data[sec] = { t: s.tipo, g: s.ganador, m: s.margen, s: s.secuencia, n: s.elecciones.length };
    }
    res.json({ ok: true, elecciones: elecciones.map((e) => e.etiqueta), data });
  } catch (e) {
    console.error('Error en competencia histórica:', e);
    res.status(500).json({ ok: false, error: 'No se pudo calcular la competencia histórica' });
  }
});

/**
 * GET /api/priorizacion/diagnostico/:claveMunicipio
 * Todo lo que necesita el "Diagnóstico electoral" descargable de un
 * municipio: resultados por elección, clasificación de secciones,
 * 20 secciones prioritarias y perfil de la población.
 */
router.get('/diagnostico/:claveMunicipio', async (req, res) => {
  const clave = parseInt(req.params.claveMunicipio, 10);
  if (!Number.isInteger(clave)) return res.status(400).json({ ok: false, error: 'Municipio inválido' });
  const estadoId = req.usuario.estado_id;
  try {
    const mun = await query('SELECT m.id, m.nombre, e.nombre AS estado FROM municipios m JOIN estados e ON e.id = m.estado_id WHERE m.estado_id=$1 AND m.clave_ine=$2', [estadoId, clave]);
    if (!mun.rows[0]) return res.status(404).json({ ok: false, error: 'Municipio no encontrado' });
    const { elecciones, porSeccion } = await competenciaDelEstado(estadoId);
    const secciones = Object.entries(porSeccion).filter(([, s]) => Number(s.municipio) === clave);
    const lnTotal = (await query('SELECT COALESCE(SUM(lista_nominal),0) AS ln, COUNT(*) AS n FROM secciones WHERE municipio_id=$1', [mun.rows[0].id])).rows[0];

    const votos = await query(
      `SELECT r.tipo_eleccion, r.anio, r.partido, SUM(r.votos)::int AS votos
       FROM resultados_historicos r JOIN secciones s ON s.id = r.seccion_id
       WHERE s.municipio_id = $1 GROUP BY 1, 2, 3`,
      [mun.rows[0].id]
    );
    const ln = Number(lnTotal.ln) || 0;
    const porEleccion = elecciones.map((e) => {
      const filas = votos.rows.filter((v) => v.tipo_eleccion === e.tipo && Number(v.anio) === e.anio);
      const v = {}; filas.forEach((f) => { v[f.partido] = f.votos; });
      const total = Object.values(v).reduce((a, b) => a + b, 0);
      return { ...e, votos: v, total, participacion: ln > 0 && total > 0 ? Math.round((total / ln) * 1000) / 10 : null };
    }).filter((e) => e.total > 0);

    const resumen = { bastion: { n: 0, ln: 0 }, ventaja: { n: 0, ln: 0 }, disputa: { n: 0, ln: 0 } };
    const ganadoresConteo = {};
    secciones.forEach(([, s]) => { resumen[s.tipo].n++; resumen[s.tipo].ln += s.ln; ganadoresConteo[s.ganador] = (ganadoresConteo[s.ganador] || 0) + 1; });
    const prioritarias = secciones
      .filter(([, s]) => s.tipo === 'disputa')
      .map(([sec, s]) => ({ seccion: Number(sec), ln: s.ln, margen: s.margen, secuencia: s.secuencia, participacion: s.participacion, puntaje: s.ln / (1 + s.margen) }))
      .sort((a, b) => b.puntaje - a.puntaje).slice(0, 20);
    const clasificacion = {};
    secciones.forEach(([sec, s]) => { clasificacion[sec] = { t: s.tipo, g: s.ganador }; });

    let demografia = null;
    try {
      const d = await query('SELECT d.datos FROM demografia_seccion d JOIN secciones s ON s.id = d.seccion_id WHERE s.municipio_id=$1', [mun.rows[0].id]);
      if (d.rows.length) {
        const suma = {}; let escPond = 0, escPob = 0;
        d.rows.forEach(({ datos }) => {
          for (const [k, v] of Object.entries(datos)) if (typeof v === 'number' && k !== 'graproes' && k !== 'prom_ocup') suma[k] = (suma[k] || 0) + v;
          if (typeof datos.graproes === 'number' && datos.pobtot > 0) { escPond += datos.graproes * datos.pobtot; escPob += datos.pobtot; }
        });
        demografia = { ...suma, graproes: escPob ? Math.round((escPond / escPob) * 10) / 10 : null };
      }
    } catch { demografia = null; }

    res.json({
      ok: true,
      data: {
        municipio: mun.rows[0].nombre, estado: mun.rows[0].estado, clave, estado_id: estadoId,
        lista_nominal: ln, secciones_total: Number(lnTotal.n), secciones_analizadas: secciones.length,
        elecciones: porEleccion, resumen, ganadores: ganadoresConteo, prioritarias, clasificacion, demografia,
      },
    });
  } catch (e) {
    console.error('Error en diagnóstico municipal:', e);
    res.status(500).json({ ok: false, error: 'No se pudo generar el diagnóstico' });
  }
});

export default router;
