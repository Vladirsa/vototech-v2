import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { requiereAuth } from '../middleware/auth.js';
import { registrarAuditoria } from '../lib/auditoria.js';
import { encontrarSeccionRealDelPunto } from '../lib/geoUtils.js';
import { alcanceDe, dentroDeAlcance, filtroAlcance } from '../lib/alcance.js';
import { soloVeLoPropio, ROLES_COORDINACION, ROLES_MANDO, usuarioEsDeMiCampana } from '../lib/pertenencia.js';
import { requiereRol } from '../middleware/auth.js';
import { darDeBajaPromovido, estaEnListaNoRegistrar, huellaTelefono, huellasNoRegistrar, MOTIVOS_BAJA } from '../lib/bajaDatos.js';
import { asegurarColumnasControl, topeDeSeccion, mensajeTope } from '../lib/confiabilidadPromotores.js';

/**
 * 🔒 ¿Puede este usuario tocar a ESTE promovido? Coordinadores y
 * mandos: cualquiera de su campaña. Promotores, voluntarios y
 * encargados: solo los que ellos registraron o tienen asignados para
 * seguimiento. Antes cualquier promotor podía leer y modificar la base
 * completa de la campaña.
 */
async function puedeTocarPromovido(usuario, promovidoId) {
  const r = await query(
    'SELECT registrado_por, asignado_seguimiento_a, seccion_id FROM promovidos WHERE id=$1 AND campana_id=$2',
    [promovidoId, usuario.campana_id]
  );
  const p = r.rows[0];
  if (!p) return false;
  // 🔒 Territorio + equipo (ver lib/alcance.js).
  return dentroDeAlcance(usuario, { personas: [p.registrado_por, p.asignado_seguimiento_a], seccionId: p.seccion_id });
}

// Columnas que definen "de quién es" un promovido.
const COLS_PROMOVIDO = { personas: ['p.registrado_por', 'p.asignado_seguimiento_a'], seccion: 'p.seccion_id' };

const router = Router();
router.use(requiereAuth); // todo este módulo requiere sesión

/**
 * GET /api/promovidos
 * Lista los promovidos de la campaña del usuario autenticado.
 * IMPORTANTE: el campana_id SIEMPRE sale del token, nunca de un
 * parámetro que el cliente pueda mandar — así un promotor de la
 * campaña A nunca puede ver datos de la campaña B, ni por error
 * ni a propósito.
 */
/**
 * 🆕 GET /api/promovidos
 * Lista los promovidos de la campaña del usuario autenticado — ahora
 * con una PUNTUACIÓN de 0 a 100 por cada uno, la misma técnica que
 * usan las campañas profesionales desde Obama 2008: en vez de solo
 * etiquetas sueltas, un número que combina todo lo que ya sabes de
 * esa persona en una sola cifra accionable.
 *
 * 🆕 CORREGIDO — antes 50 de los 100 puntos venían de "clasificación"
 * y "temperatura", campos que se quitaron del sistema (se simplificó
 * a un solo campo: ¿va a votar? Sí/No). Esos 50 puntos se
 * redistribuyeron así:
 * - Hasta 40 pts: qué tan fuerte es tu partido HISTÓRICAMENTE en la
 *   sección de este promovido (si no hay dato, se le da 15 neutral)
 * - 50 pts: si contestó que SÍ va a votar por nosotros (antes eran
 *   solo 10 — ahora es la señal más importante, porque es la única
 *   pregunta real que se le hace)
 * - Hasta 10 pts: qué tan reciente fue el último contacto (más
 *   reciente = más confiable el dato, no solo "más contactado")
 *
 * IMPORTANTE: la puntuación es una AYUDA para ordenar prioridades,
 * no una certeza — un promovido con 90 puntos sigue siendo una
 * persona, no un número garantizado.
 */
/**
 * 🆕 GET /api/promovidos/para-mapa
 * VELOCIDAD Y PRIVACIDAD — el mapa solo necesita 9 datos de cada
 * persona para dibujar su punto. Antes pedía la lista completa: todos
 * los campos de cada persona (teléfono, domicilio, notas...) y un
 * cálculo de puntuación por fila que el mapa ni usa. Mismo alcance
 * que la lista: cada quien ve solo lo suyo.
 */
router.get('/para-mapa', async (req, res) => {
  try {
    const params = [req.usuario.campana_id];
    const filtro = await filtroAlcance(req.usuario, params, COLS_PROMOVIDO);
    const r = await query(
      `SELECT p.id, p.nombre, p.comprometido, p.partido, p.lat, p.lng,
              s.numero AS seccion_numero, p.ultimo_contacto, p.creado_en
       FROM promovidos p LEFT JOIN secciones s ON s.id = p.seccion_id
       WHERE p.campana_id = $1 ${filtro}
       ORDER BY p.creado_en DESC LIMIT 5000`,
      params
    );
    res.json({ ok: true, data: r.rows, tope: 5000 });
  } catch (e) {
    console.error('Error en promovidos para el mapa:', e);
    res.status(500).json({ ok: false, error: 'No se pudieron cargar los promovidos del mapa' });
  }
});

router.get('/', async (req, res) => {
  const { seccion, registrador, buscar, orden } = req.query;
  let sql = `
    SELECT p.*, s.numero as seccion_numero, u.nombre as registrado_por_nombre,
      GREATEST(0, LEAST(100, (
        COALESCE(
          (SELECT ROUND(40.0 * rh.votos / NULLIF(rh.total_votos, 0))
           FROM resultados_historicos rh
           WHERE rh.seccion_id = p.seccion_id AND rh.partido = c.partido
           ORDER BY (rh.tipo_eleccion = c.tipo_eleccion) DESC, rh.anio DESC LIMIT 1),
          15
        )
        + CASE WHEN p.comprometido THEN 50 ELSE 0 END
        + CASE
            WHEN p.ultimo_contacto > now() - interval '7 days' THEN 10
            WHEN p.ultimo_contacto > now() - interval '30 days' THEN 5
            ELSE 0
          END
      ))) as puntuacion
    FROM promovidos p
    JOIN campanas c ON c.id = p.campana_id
    LEFT JOIN secciones s ON s.id = p.seccion_id
    LEFT JOIN usuarios u ON u.id = p.registrado_por
    WHERE p.campana_id = $1`;
  const params = [req.usuario.campana_id];

  // 🔒 Roles de campo: solo sus propios promovidos.
  // 🔒 Cada quien ve lo de su alcance (territorio + equipo; campo: solo lo suyo).
  sql += await filtroAlcance(req.usuario, params, COLS_PROMOVIDO);
  if (seccion) { params.push(seccion); sql += ` AND s.numero = $${params.length}`; }
  if (registrador) { params.push(registrador); sql += ` AND p.registrado_por = $${params.length}`; }
  if (buscar) { params.push(`%${buscar}%`); sql += ` AND (unaccent(p.nombre) ILIKE unaccent($${params.length}) OR p.telefono ILIKE $${params.length})`; }
  sql += orden === 'puntuacion' ? ' ORDER BY puntuacion DESC' : ' ORDER BY p.creado_en DESC';
  sql += ' LIMIT 2000';

  const resultado = await query(sql, params);
  res.json({ ok: true, data: resultado.rows });
});

/**
 * GET /api/promovidos/resumen
 * Números clave para el Dashboard: cuántos Base/Persuadible/Adversario,
 * cuántos sin contacto reciente (>15 días), etc.
 */
/**
 * GET /api/promovidos/duplicados
 * Promovidos que más veces han intentado registrarse duplicados —
 * señal de que varios promotores están tocando a la misma persona
 * (puede ser bueno: alta relevancia social; o mala señal: territorio
 * mal repartido entre promotores).
 */
router.get('/duplicados', async (req, res) => {
  const params = [req.usuario.campana_id];
  const filtro = await filtroAlcance(req.usuario, params, COLS_PROMOVIDO);
  const resultado = await query(
    `SELECT p.*, s.numero as seccion_numero, u.nombre as registrado_por_nombre
     FROM promovidos p
     LEFT JOIN secciones s ON s.id = p.seccion_id
     LEFT JOIN usuarios u ON u.id = p.registrado_por
     WHERE p.campana_id = $1 AND p.veces_intentado > 1
       ${filtro}
     ORDER BY p.veces_intentado DESC LIMIT 100`,
    params
  );
  res.json({ ok: true, data: resultado.rows });
});

router.get('/resumen', async (req, res) => {
  const campanaId = req.usuario.campana_id;
  // 🔒 Totales de SU alcance (coinciden con lo que ve en su lista).
  const pr = [campanaId];
  const f = await filtroAlcance(req.usuario, pr, { personas: ['registrado_por', 'asignado_seguimiento_a'], seccion: 'seccion_id' });

  // 🆕 Corregido — antes agrupaba por "clasificación" (campo ya
  // quitado); ahora agrupa por el único campo real: ¿va a votar?
  const porVaAVotar = await query(
    `SELECT
       COUNT(*) FILTER (WHERE comprometido IS TRUE) as si,
       COUNT(*) FILTER (WHERE comprometido IS FALSE) as no,
       COUNT(*) FILTER (WHERE comprometido IS NULL) as sin_definir
     FROM promovidos WHERE campana_id=$1 ${f}`,
    pr
  );

  const sinSeguimiento = await query(
    `SELECT COUNT(*) as total FROM promovidos
     WHERE campana_id=$1 AND comprometido IS NULL
       AND (ultimo_contacto IS NULL OR ultimo_contacto < now() - interval '15 days') ${f}`,
    pr
  );

  const totalHoy = await query(
    `SELECT COUNT(*) as total FROM promovidos WHERE campana_id=$1 AND creado_en::date = CURRENT_DATE ${f}`,
    pr
  );

  res.json({
    ok: true,
    data: {
      por_va_a_votar: { si: parseInt(porVaAVotar.rows[0].si), no: parseInt(porVaAVotar.rows[0].no), sin_definir: parseInt(porVaAVotar.rows[0].sin_definir) },
      sin_definir_sin_seguimiento: parseInt(sinSeguimiento.rows[0].total),
      registrados_hoy: parseInt(totalHoy.rows[0].total),
    },
  });
});

/**
 * GET /api/promovidos/seguimiento-prioritario
 * "¿A quién le hablo hoy?" — los persuadibles que llevan más tiempo
 * sin que nadie les dé seguimiento. Esto es directamente el principio
 * de los 7 toques aplicado: sin esto, un promovido persuadible se
 * registra una vez y nunca más se le vuelve a tocar.
 */
router.get('/seguimiento-prioritario', async (req, res) => {
  const params = [req.usuario.campana_id];
  const filtro = await filtroAlcance(req.usuario, params, COLS_PROMOVIDO);
  const resultado = await query(
    `SELECT p.*, s.numero as seccion_numero,
       EXTRACT(DAY FROM now() - COALESCE(p.ultimo_contacto, p.creado_en))::int as dias_sin_contacto
     FROM promovidos p
     LEFT JOIN secciones s ON s.id = p.seccion_id
     WHERE p.campana_id = $1 AND p.comprometido IS NULL
       ${filtro}
     ORDER BY p.ultimo_contacto ASC NULLS FIRST, p.creado_en ASC
     LIMIT 50`,
    params
  );
  res.json({ ok: true, data: resultado.rows });
});

// ── VALIDACIÓN DE ENTRADA ──────────────────────────────────────
/**
 * 🆕 Mayúsculas siempre — mismo formato que imprime la credencial del
 * INE, para que no queden nombres mezclados ("Juan Pérez" junto a
 * "MARIA LOPEZ" junto a "pedro garcia"). Se limpia espacios extra de
 * paso (a veces el teclado del celular deja dobles espacios).
 */
const aMayusculas = (s) => s.trim().replace(/\s+/g, ' ').toUpperCase();

const esquemaPromovido = z.object({
  nombre: z.string().min(2).max(200).transform(aMayusculas),
  telefono: z.string().max(20).optional(),
  curp: z.string().max(18).optional(),
  seccion_numero: z.number().int().optional(),
  calle: z.string().max(255).optional().transform((v) => (v ? aMayusculas(v) : v)),
  partido: z.string().max(20).optional(),
  // 🆕 Ya no tiene default forzado a "false" — si no se elige Sí/No,
  // debe quedar como "sin definir" (null), no como "No" silencioso.
  comprometido: z.boolean().nullable().default(null),
  lat: z.number().optional(),
  lng: z.number().optional(),
  // 🆕 Verificación de campo — la ubicación GPS REAL del celular del
  // promotor en el momento de guardar, distinta de "lat/lng" de
  // arriba (que es la dirección del ciudadano promovido). Si ambas
  // quedan muy lejos entre sí de forma repetida, sugiere que no se
  // está haciendo el toque de puertas de verdad.
  promotor_lat: z.number().optional(),
  promotor_lng: z.number().optional(),
  // 🛡️ Solo un mando puede saltarse el tope de una sección (queda auditado).
  forzar_tope: z.boolean().optional(),
  encuesta: z.record(z.any()).optional(),
  situacion_grave: z.string().max(500).optional(),
  consentimiento: z.boolean(),
  genero: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['hombre', 'mujer', 'otro']).optional()),
  rango_edad: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['18-29', '30-44', '45-59', '60+']).optional()),
});

/**
 * POST /api/promovidos
 * consentimiento=true es OBLIGATORIO — sin esto no se guarda, es
 * el requisito de la LFPDPPP (Ley Federal de Protección de Datos).
 */
/**
 * GET /api/promovidos/mi-resumen
 * La pantalla que ve un promotor — SOLO sus propios números, nada
 * del resto de la campaña. Cuántos lleva, de qué sección, y qué
 * tan cerca está de su meta mínima (5 personas que lleve a votar).
 */
const META_MINIMA_PROMOTOR = 5;

/**
 * GET /api/promovidos/seguimiento
 * Los persuadibles que necesitan que alguien vuelva por ellos —
 * ordenados con los vencidos primero (nadie los ha contactado a
 * tiempo), luego por fecha de próximo contacto más próxima.
 */
router.get('/seguimiento', async (req, res) => {
  // 🔒 Roles de campo siempre ven solo los suyos, pidan lo que pidan.
  const soloMios = req.query.solo_mios === 'true' || soloVeLoPropio(req.usuario);
  const params = soloMios ? [req.usuario.campana_id, req.usuario.sub] : [req.usuario.campana_id];
  const filtroAsignado = soloMios
    ? 'AND (p.asignado_seguimiento_a=$2 OR p.registrado_por=$2)'
    : await filtroAlcance(req.usuario, params, COLS_PROMOVIDO);

  const resultado = await query(
    `SELECT p.id, p.nombre, p.telefono, p.veces_contactado, p.proximo_seguimiento, p.notas_seguimiento,
            s.numero as seccion_numero, u.nombre as asignado_a_nombre, p.asignado_seguimiento_a,
            (p.proximo_seguimiento IS NOT NULL AND p.proximo_seguimiento < CURRENT_DATE) as vencido
     FROM promovidos p
     LEFT JOIN secciones s ON s.id = p.seccion_id
     LEFT JOIN usuarios u ON u.id = p.asignado_seguimiento_a
     WHERE p.campana_id=$1 AND p.comprometido IS NULL ${filtroAsignado}
     ORDER BY (p.proximo_seguimiento IS NULL) ASC, p.proximo_seguimiento ASC NULLS LAST
     LIMIT 2000`,
    params
  );
  res.json({ ok: true, data: resultado.rows });
});

/**
 * PATCH /api/promovidos/:id/seguimiento
 * Registrar un intento de contacto: qué pasó, cuándo volver a
 * intentarlo, y a quién se le asigna esa siguiente vuelta. Si en el
 * mismo movimiento la persona ya se convenció, se actualiza directo
 * a comprometido — no hace falta un paso aparte.
 */
router.patch('/:id/seguimiento', async (req, res) => {
  const { notas, proximo_seguimiento, asignado_a, se_convencio } = req.body;

  if (!(await puedeTocarPromovido(req.usuario, req.params.id))) return res.status(404).json({ ok: false, error: 'No encontrado' });
  // 🔒 Solo se reasigna a alguien de esta misma campaña.
  if (asignado_a && !(await usuarioEsDeMiCampana(asignado_a, req.usuario.campana_id))) {
    return res.status(400).json({ ok: false, error: 'La persona asignada no pertenece a esta campaña' });
  }
  // 🔒 Un coordinador solo reasigna a gente de SU equipo (antes podía
  // "regalar" un promovido a otra rama y abrirle el acceso).
  if (asignado_a && !ROLES_MANDO.includes(req.usuario.rol) && asignado_a !== req.usuario.sub) {
    const { equipo } = await alcanceDe(req.usuario);
    if (!equipo.includes(asignado_a)) return res.status(403).json({ ok: false, error: 'Solo puedes asignar el seguimiento a alguien de tu equipo.' });
  }

  if (se_convencio) {
    const resultado = await query(
      `UPDATE promovidos SET comprometido=true, notas_seguimiento=$1,
              veces_contactado=veces_contactado+1, proximo_seguimiento=NULL
       WHERE id=$2 AND campana_id=$3 RETURNING *`,
      [notas || null, req.params.id, req.usuario.campana_id]
    );
    return res.json({ ok: true, data: resultado.rows[0], mensaje: '🎉 ¡Se convenció! Ya va a votar por nosotros.' });
  }

  const resultado = await query(
    `UPDATE promovidos SET notas_seguimiento=$1, proximo_seguimiento=$2, asignado_seguimiento_a=$3, veces_contactado=veces_contactado+1
     WHERE id=$4 AND campana_id=$5 RETURNING *`,
    [notas || null, proximo_seguimiento || null, asignado_a || null, req.params.id, req.usuario.campana_id]
  );
  res.json({ ok: true, data: resultado.rows[0] });
});

router.get('/mi-resumen', async (req, res) => {
  const misPromovidos = await query(
    `SELECT p.id, p.nombre, p.comprometido, s.numero as seccion_numero, p.creado_en
     FROM promovidos p LEFT JOIN secciones s ON s.id = p.seccion_id
     WHERE p.campana_id=$1 AND p.registrado_por=$2 ORDER BY p.creado_en DESC`,
    [req.usuario.campana_id, req.usuario.sub]
  );

  const total = misPromovidos.rows.length;
  const comprometidos = misPromovidos.rows.filter((p) => p.comprometido).length;
  const porSeccion = {};
  misPromovidos.rows.forEach((p) => {
    const s = p.seccion_numero || 'sin sección';
    porSeccion[s] = (porSeccion[s] || 0) + 1;
  });

  res.json({
    ok: true,
    data: {
      total,
      comprometidos,
      meta: META_MINIMA_PROMOTOR,
      porcentaje_meta: Math.min(100, Math.round((comprometidos / META_MINIMA_PROMOTOR) * 100)),
      por_seccion: Object.entries(porSeccion).map(([seccion, total]) => ({ seccion, total })).sort((a, b) => b.total - a.total),
      ultimos: misPromovidos.rows.slice(0, 5),
    },
  });
});

// 🆕 TODOS los promovidos propios con teléfono (comprometidos o no)
// — la usa "Mi Avance" para repartir contenido de campaña (lo que
// sube el equipo de redes) a toda su gente, no solo a los ya
// comprometidos a votar.
router.get('/mis-contactos', async (req, res) => {
  const resultado = await query(
    `SELECT p.id, p.nombre, p.telefono, s.numero as seccion_numero
     FROM promovidos p LEFT JOIN secciones s ON s.id = p.seccion_id
     WHERE p.campana_id=$1 AND p.registrado_por=$2
       AND p.telefono IS NOT NULL AND p.telefono <> ''
     ORDER BY p.nombre`,
    [req.usuario.campana_id, req.usuario.sub]
  );
  res.json({ ok: true, data: resultado.rows });
});

// 🆕 Lista propia de comprometidos CON teléfono — es la que usa "Mi
// Avance" para armar los recordatorios de voto: cada promotor manda
// el mensaje por SU whatsapp, a SU gente, nunca pasa por el servidor.
router.get('/mis-comprometidos', async (req, res) => {
  const resultado = await query(
    `SELECT p.id, p.nombre, p.telefono, s.numero as seccion_numero
     FROM promovidos p LEFT JOIN secciones s ON s.id = p.seccion_id
     WHERE p.campana_id=$1 AND p.registrado_por=$2 AND p.comprometido = true
       AND p.telefono IS NOT NULL AND p.telefono <> ''
     ORDER BY p.nombre`,
    [req.usuario.campana_id, req.usuario.sub]
  );
  res.json({ ok: true, data: resultado.rows });
});

router.post('/', async (req, res) => {
  const parseado = esquemaPromovido.safeParse(req.body);
  if (!parseado.success) {
    return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  }
  const d = parseado.data;

  if (!d.consentimiento) {
    return res.status(400).json({ ok: false, error: 'Se requiere el consentimiento del ciudadano para registrar sus datos (LFPDPPP)' });
  }

  try {
    // 🆕 Si esta persona pidió que se borraran sus datos, no se vuelve a capturar.
    if (d.telefono && await estaEnListaNoRegistrar(req.usuario.campana_id, d.telefono)) {
      return res.status(409).json({ ok: false, no_registrar: true, error: 'Esta persona pidió que se borraran sus datos de la campaña. No se puede volver a registrar. Si ella misma quiere regresar, puede hacerlo desde el enlace público de afiliación.' });
    }

    // ── DETECCIÓN DE DUPLICADOS ──────────────────────────────
    // Se busca primero por CURP (identificador único real), y si no
    // viene CURP, por nombre + teléfono dentro de la misma campaña.
    // Si ya existe, NO se crea un registro nuevo — se cuenta el
    // intento y se avisa quién lo registró la primera vez.
    let duplicado = null;
    if (d.curp) {
      const porCurp = await query(
        `SELECT p.*, u.nombre as registrado_por_nombre FROM promovidos p
         JOIN usuarios u ON u.id = p.registrado_por
         WHERE p.campana_id=$1 AND p.curp=$2`,
        [req.usuario.campana_id, d.curp]
      );
      duplicado = porCurp.rows[0] || null;
    }
    if (!duplicado && d.telefono) {
      const porNombreTel = await query(
        `SELECT p.*, u.nombre as registrado_por_nombre FROM promovidos p
         JOIN usuarios u ON u.id = p.registrado_por
         WHERE p.campana_id=$1 AND lower(p.nombre)=lower($2) AND p.telefono=$3`,
        [req.usuario.campana_id, d.nombre, d.telefono]
      );
      duplicado = porNombreTel.rows[0] || null;
    }

    if (duplicado) {
      await query('UPDATE promovidos SET veces_intentado = veces_intentado + 1 WHERE id=$1', [duplicado.id]);
      return res.status(409).json({
        ok: false,
        duplicado: true,
        error: `${d.nombre} ya está registrado en el sistema`,
        data: {
          id: duplicado.id,
          registrado_por: duplicado.registrado_por_nombre,
          fecha_registro: duplicado.creado_en,
          veces_intentado: duplicado.veces_intentado + 1,
        },
      });
    }

    let seccionId = null;
    if (d.seccion_numero) {
      const s = await query('SELECT id FROM secciones WHERE estado_id=$2 AND numero=$1', [d.seccion_numero, req.usuario.estado_id]);
      seccionId = s.rows[0]?.id || null;
    }

    // 🛡️ CANDADO 1 — TOPE POR SECCIÓN. No puede haber más promovidos
    // que electores en una sección (lista nominal). Si ya se llenó, no
    // se guarda y se avisa; si va por encima del 60 %, se guarda con aviso.
    // Si la sección no tiene lista nominal cargada, nunca se bloquea.
    await asegurarColumnasControl();
    let avisoTopeSeccion = null;
    if (seccionId) {
      const tope = await topeDeSeccion(req.usuario.campana_id, seccionId);
      if (tope?.nivel === 'tope') {
        const esMando = ROLES_MANDO.includes(req.usuario.rol);
        if (!(esMando && d.forzar_tope)) {
          return res.status(409).json({
            ok: false, tope_seccion: true, puede_forzar: esMando,
            error: mensajeTope(tope, tope.numero),
          });
        }
        await registrarAuditoria({
          campanaId: req.usuario.campana_id, usuarioId: req.usuario.sub, usuarioNombre: req.usuario.nombre,
          accion: 'forzar_tope_seccion', tabla: 'promovidos', registroId: null,
          detalle: { seccion: tope.numero, promovidos: tope.promovidos, lista_nominal: tope.listaNominal }, ip: req.ip,
        });
      } else if (tope?.nivel === 'aviso') {
        avisoTopeSeccion = mensajeTope(tope, tope.numero);
      }
    }

    // 🆕 VERIFICACIÓN DE CAMPO — distancia real entre dónde estaba el
    // celular del promotor al guardar, y la dirección que capturó.
    // Fórmula de Haversine (distancia entre 2 puntos GPS en metros).
    let distanciaMetros = null;
    if (d.promotor_lat && d.promotor_lng && d.lat && d.lng) {
      const R = 6371000; // radio de la Tierra en metros
      const radianes = (g) => (g * Math.PI) / 180;
      const dLat = radianes(d.lat - d.promotor_lat);
      const dLng = radianes(d.lng - d.promotor_lng);
      const a = Math.sin(dLat / 2) ** 2 + Math.cos(radianes(d.promotor_lat)) * Math.cos(radianes(d.lat)) * Math.sin(dLng / 2) ** 2;
      distanciaMetros = Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
    }

    const resultado = await query(
      `INSERT INTO promovidos
        (campana_id, nombre, telefono, curp, seccion_id, calle, partido, comprometido,
         lat, lng, encuesta, situacion_grave, registrado_por, consentimiento, genero, rango_edad,
         promotor_lat, promotor_lng, distancia_verificacion_metros)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       RETURNING *`,
      [req.usuario.campana_id, d.nombre, d.telefono || null, d.curp || null, seccionId,
       d.calle || null, d.partido || null, d.comprometido,
       d.lat || null, d.lng || null, d.encuesta ? JSON.stringify(d.encuesta) : null,
       d.situacion_grave || null, req.usuario.sub, d.consentimiento, d.genero || null, d.rango_edad || null,
       d.promotor_lat || null, d.promotor_lng || null, distanciaMetros]
    );

    // 🆕 Si se dio una sección Y una ubicación exacta, se revisa que
    // esa dirección de verdad caiga dentro del polígono de esa
    // sección — un promovido puede tener su credencial de una
    // sección, pero la calle que se buscó cae geográficamente en
    // otra (pasa seguido: la gente se muda, o se teclea mal el
    // número). No bloquea el guardado, solo avisa para que se pueda
    // corregir si fue un error.
    let alertaSeccionNoCoincide = null;
    if (seccionId && d.lat && d.lng) {
      const seccionReal = await encontrarSeccionRealDelPunto(d.lat, d.lng, { estadoId: req.usuario.estado_id, seccionId });
      if (seccionReal && seccionReal !== d.seccion_numero) {
        alertaSeccionNoCoincide = `⚠️ Escribiste sección ${d.seccion_numero}, pero la dirección que buscaste cae geográficamente en la sección ${seccionReal}. Revisa cuál es la correcta.`;
      }
    }

    res.status(201).json({ ok: true, data: resultado.rows[0], alerta_seccion_no_coincide: alertaSeccionNoCoincide, aviso_tope_seccion: avisoTopeSeccion });
  } catch (e) {
    console.error('Error creando promovido:', e);
    res.status(500).json({ ok: false, error: 'Error al guardar' });
  }
});

/**
 * POST /api/promovidos/:id/contacto
 * Registra un toque de seguimiento — esto es lo que alimenta el
 * conteo de frecuencia de contacto.
 */
const esquemaContacto = z.object({
  tipo: z.enum(['visita', 'llamada', 'whatsapp', 'evento']).default('visita'),
  resultado: z.enum(['positivo', 'neutral', 'negativo', 'sin_respuesta']).optional(),
  notas: z.string().max(500).optional(),
});

router.post('/:id/contacto', async (req, res) => {
  const parseado = esquemaContacto.safeParse(req.body);
  if (!parseado.success) {
    return res.status(400).json({ ok: false, error: 'Datos de contacto inválidos' });
  }
  const d = parseado.data;

  try {
    // Verificar que el promovido pertenece a la campaña del usuario
    // (aislamiento multi-tenant) y que este usuario lo puede tocar.
    if (!(await puedeTocarPromovido(req.usuario, req.params.id))) {
      return res.status(404).json({ ok: false, error: 'Promovido no encontrado' });
    }

    const resultado = await query(
      `INSERT INTO contactos (campana_id, promovido_id, usuario_id, tipo, resultado, notas)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [req.usuario.campana_id, req.params.id, req.usuario.sub, d.tipo, d.resultado || null, d.notas || null]
    );

    res.status(201).json({ ok: true, data: resultado.rows[0] });
  } catch (e) {
    console.error('Error registrando contacto:', e);
    res.status(500).json({ ok: false, error: 'Error al registrar el contacto' });
  }
});

/**
 * GET /api/promovidos/:id
 * Ficha completa de un promovido — incluye TODO su historial de
 * contactos, para ver la evolución real de la relación, no solo
 * el contador.
 */
/**
 * 🆕 GET /api/promovidos/verificacion-campo
 * Resumen por promotor de qué tan lejos capturan de la dirección
 * que registran — para que un coordinador detecte patrones
 * sospechosos (todo capturado desde el mismo punto = probable que
 * no esté saliendo a tocar puertas). Solo altos mandos y
 * coordinadores deberían ver esto.
 */
/**
 * 🆕 GET /api/promovidos/:id/interacciones
 * Historial de conversaciones con un promovido — lo que se platicó
 * por WhatsApp, en persona, etc. No hay forma de leer un chat de
 * WhatsApp automáticamente, así que esto lo registra quien tuvo la
 * conversación, a mano, en 2 clics.
 */
router.get('/:id/interacciones', async (req, res) => {
  if (!(await puedeTocarPromovido(req.usuario, req.params.id))) return res.status(404).json({ ok: false, error: 'No encontrado' });
  const resultado = await query(
    `SELECT pi.*, u.nombre as creado_por_nombre
     FROM promovidos_interacciones pi
     LEFT JOIN usuarios u ON u.id = pi.creado_por
     JOIN promovidos p ON p.id = pi.promovido_id
     WHERE pi.promovido_id=$1 AND p.campana_id=$2
     ORDER BY pi.creado_en DESC`,
    [req.params.id, req.usuario.campana_id]
  );
  res.json({ ok: true, data: resultado.rows });
});

router.post('/:id/interacciones', async (req, res) => {
  const { nota, canal } = req.body;
  if (!nota || nota.trim().length < 2) return res.status(400).json({ ok: false, error: 'Escribe qué se platicó' });
  if (!(await puedeTocarPromovido(req.usuario, req.params.id))) return res.status(404).json({ ok: false, error: 'Promovido no encontrado' });
  const resultado = await query(
    `INSERT INTO promovidos_interacciones (campana_id, promovido_id, canal, nota, creado_por) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [req.usuario.campana_id, req.params.id, canal || 'whatsapp', nota.trim(), req.usuario.sub]
  );
  res.status(201).json({ ok: true, data: resultado.rows[0] });
});

// 🔒 Supervisión de promotores: solo coordinadores y mandos.
router.get('/verificacion-campo', requiereRol(...ROLES_COORDINACION), async (req, res) => {
  const params = [req.usuario.campana_id];
  const filtro = await filtroAlcance(req.usuario, params, { personas: ['u.id'] });
  const resultado = await query(
    `SELECT
       u.id as promotor_id, u.nombre as promotor_nombre,
       COUNT(p.id) as total_con_gps,
       ROUND(AVG(p.distancia_verificacion_metros)) as distancia_promedio_metros,
       COUNT(*) FILTER (WHERE p.distancia_verificacion_metros > 500) as capturas_lejanas,
       -- Si casi todos sus puntos de celular caen muy cerca entre sí,
       -- probablemente nunca se movió de un solo lugar.
       ROUND(STDDEV(p.promotor_lat)::numeric * 111000) as variacion_ubicacion_metros
     FROM promovidos p
     JOIN usuarios u ON u.id = p.registrado_por
     WHERE p.campana_id = $1 AND p.promotor_lat IS NOT NULL ${filtro}
     GROUP BY u.id, u.nombre
     ORDER BY capturas_lejanas DESC NULLS LAST`,
    params
  );
  res.json({ ok: true, data: resultado.rows });
});

/**
 * 🆕 GET /api/promovidos/ubicaciones-promotores
 * Para la capa del mapa "Promotores en campo" — la ÚLTIMA ubicación
 * GPS conocida de cada promotor (de la que ya se captura al guardar
 * un promovido, reusando ese mismo dato en vez de pedir uno nuevo).
 * Solo trae promotores que sí tienen al menos una captura con GPS.
 */
// 🔒 Ubicación GPS del equipo: solo coordinadores y mandos (antes cualquier promotor veía dónde estaban todos).
router.get('/ubicaciones-promotores', requiereRol(...ROLES_COORDINACION), async (req, res) => {
  const params = [req.usuario.campana_id];
  const filtro = await filtroAlcance(req.usuario, params, { personas: ['u.id'] });
  const resultado = await query(
    `SELECT DISTINCT ON (p.registrado_por)
       p.registrado_por as promotor_id, u.nombre as promotor_nombre,
       p.promotor_lat as lat, p.promotor_lng as lng, p.creado_en as ultima_captura
     FROM promovidos p
     JOIN usuarios u ON u.id = p.registrado_por
     WHERE p.campana_id = $1 AND p.promotor_lat IS NOT NULL AND p.promotor_lng IS NOT NULL ${filtro}
     ORDER BY p.registrado_por, p.creado_en DESC`,
    params
  );
  res.json({ ok: true, data: resultado.rows });
});

// 🆕 IMPORTANTE — todo lo de arriba debe ir ANTES de esta ruta con
// parámetro dinámico. Express hace coincidir las rutas en el orden
// en que están escritas — '/:id' aceptaría cualquier texto como si
// fuera un ID (incluyendo 'ubicaciones-promotores'), y eso causaba
// un error 500 al intentar buscar un promovido con ese "id" inválido.
router.get('/:id', async (req, res) => {
  if (!(await puedeTocarPromovido(req.usuario, req.params.id))) return res.status(404).json({ ok: false, error: 'No encontrado' });
  const promovido = await query(
    `SELECT p.*, s.numero as seccion_numero, u.nombre as registrado_por_nombre
     FROM promovidos p
     LEFT JOIN secciones s ON s.id = p.seccion_id
     LEFT JOIN usuarios u ON u.id = p.registrado_por
     WHERE p.id=$1 AND p.campana_id=$2`,
    [req.params.id, req.usuario.campana_id]
  );
  if (!promovido.rows[0]) return res.status(404).json({ ok: false, error: 'No encontrado' });

  const historial = await query(
    `SELECT c.*, u.nombre as usuario_nombre FROM contactos c
     JOIN usuarios u ON u.id = c.usuario_id
     WHERE c.promovido_id=$1 AND c.campana_id=$2 ORDER BY c.creado_en DESC`,
    [req.params.id, req.usuario.campana_id]
  );

  res.json({ ok: true, data: { ...promovido.rows[0], historial: historial.rows } });
});

const esquemaEditar = z.object({
  nombre: z.string().min(2).max(200).optional().transform((v) => (v ? aMayusculas(v) : v)),
  telefono: z.string().max(20).optional(),
  curp: z.string().max(18).optional(),
  seccion_numero: z.number().int().optional(),
  calle: z.string().max(255).optional().transform((v) => (v ? aMayusculas(v) : v)),
  partido: z.string().max(20).optional(),
  comprometido: z.boolean().optional(),
  // 🆕 Faltaban en la edición — sí existían al crear, pero no se
  // podían corregir después.
  genero: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['hombre', 'mujer', 'otro']).optional()),
  rango_edad: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['18-29', '30-44', '45-59', '60+']).optional()),
  lat: z.number().nullable().optional(),
  lng: z.number().nullable().optional(),
});

/**
 * PATCH /api/promovidos/:id
 * Corregir datos — el trigger de clasificación automática se vuelve
 * a disparar solo (partido/comprometido/temperatura cambiaron), así
 * que si editas el partido, la clasificación Base/Persuadible/
 * Adversario se recalcula sola.
 */
router.patch('/:id', async (req, res) => {
  const parseado = esquemaEditar.safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  const d = parseado.data;
  // 🔒 Roles de campo solo editan sus propios promovidos.
  if (!(await puedeTocarPromovido(req.usuario, req.params.id))) return res.status(404).json({ ok: false, error: 'No encontrado' });

  let seccionId;
  if (d.seccion_numero) {
    const s = await query('SELECT id FROM secciones WHERE estado_id=$2 AND numero=$1', [d.seccion_numero, req.usuario.estado_id]);
    seccionId = s.rows[0]?.id;
  }

  const campos = [];
  const valores = [];
  let i = 1;
  for (const [campo, valor] of Object.entries(d)) {
    if (campo === 'seccion_numero') continue;
    campos.push(`${campo}=$${i}`);
    valores.push(valor);
    i++;
  }
  if (seccionId) { campos.push(`seccion_id=$${i}`); valores.push(seccionId); i++; }
  if (campos.length === 0) return res.status(400).json({ ok: false, error: 'Nada que actualizar' });

  valores.push(req.params.id, req.usuario.campana_id);
  const resultado = await query(
    `UPDATE promovidos SET ${campos.join(', ')} WHERE id=$${i} AND campana_id=$${i + 1} RETURNING *`,
    valores
  );
  if (!resultado.rows[0]) return res.status(404).json({ ok: false, error: 'No encontrado' });
  res.json({ ok: true, data: resultado.rows[0] });
});

const esquemaFilaImportar = z.object({
  nombre: z.string().min(2).max(200),
  telefono: z.string().max(20).optional(),
  seccion_numero: z.number().int().optional(),
  partido: z.string().max(20).optional(),
  comprometido: z.boolean().optional(),
});

/**
 * POST /api/promovidos/importar
 * Importación masiva de una base de datos QUE EL CANDIDATO YA TIENE
 * (su propio Excel/CSV de contactos previos) — distinto por completo
 * al padrón electoral oficial, que nunca se importa a esta plataforma.
 * El candidato declara aquí que esos contactos son suyos y que ya
 * contaba con su consentimiento al recopilarlos.
 */
// 🔒 Importar hasta 5,000 contactos de golpe: solo mandos (antes cualquier
// promotor podía meter miles de registros basura a la base).
router.post('/importar', requiereRol(...ROLES_MANDO), async (req, res) => {
  const { filas, declaro_consentimiento } = req.body;
  if (!declaro_consentimiento) {
    return res.status(400).json({ ok: false, error: 'Debes confirmar que ya contabas con el consentimiento de estos contactos' });
  }
  if (!Array.isArray(filas) || filas.length === 0 || filas.length > 5000) {
    return res.status(400).json({ ok: false, error: 'Se requiere una lista de 1 a 5000 registros' });
  }

  let importados = 0, duplicados = 0, errores = 0, bloqueados = 0, bloqueadosTope = 0;
  await asegurarColumnasControl();
  const cupoPorSeccion = new Map(); // seccion_id → registros que aún caben
  // 🆕 Personas que pidieron que se borraran sus datos: no se vuelven a subir.
  const noRegistrar = await huellasNoRegistrar(req.usuario.campana_id);
  for (const fila of filas) {
    const parseado = esquemaFilaImportar.safeParse(fila);
    if (!parseado.success) { errores++; continue; }
    const d = parseado.data;

    try {
      if (d.telefono && noRegistrar.size > 0 && noRegistrar.has(huellaTelefono(req.usuario.campana_id, d.telefono))) { bloqueados++; continue; }
      // Misma lógica de duplicados que el registro individual — no
      // crear dos veces a la misma persona si ya existía.
      let duplicado = null;
      if (d.telefono) {
        const existente = await query(
          `SELECT id FROM promovidos WHERE campana_id=$1 AND lower(nombre)=lower($2) AND telefono=$3`,
          [req.usuario.campana_id, d.nombre, d.telefono]
        );
        duplicado = existente.rows[0];
      }
      if (duplicado) { duplicados++; continue; }

      let seccionId = null;
      if (d.seccion_numero) {
        const s = await query('SELECT id FROM secciones WHERE estado_id=$2 AND numero=$1', [d.seccion_numero, req.usuario.estado_id]);
        seccionId = s.rows[0]?.id || null;
      }

      // 🛡️ Tope por sección también en la importación: lo que no cabe no se sube.
      if (seccionId) {
        if (!cupoPorSeccion.has(seccionId)) {
          const t = await topeDeSeccion(req.usuario.campana_id, seccionId);
          cupoPorSeccion.set(seccionId, !t || t.nivel === 'sin_dato' ? Infinity : Math.max(0, t.listaNominal - t.promovidos));
        }
        if (cupoPorSeccion.get(seccionId) <= 0) { bloqueadosTope++; continue; }
        cupoPorSeccion.set(seccionId, cupoPorSeccion.get(seccionId) - 1);
      }

      await query(
        `INSERT INTO promovidos (campana_id, nombre, telefono, seccion_id, partido, comprometido, registrado_por, consentimiento)
         VALUES ($1,$2,$3,$4,$5,$6,$7,true)`,
        [req.usuario.campana_id, d.nombre, d.telefono || null, seccionId, d.partido || null, d.comprometido ?? null, req.usuario.sub]
      );
      importados++;
    } catch (e) {
      errores++;
    }
  }

  // Importar datos de ciudadanos de golpe (hasta 5000 a la vez) es
  // justo el tipo de acción que vale la pena poder rastrear después:
  // quién subió qué lote, cuándo, y cuántos registros entraron.
  await registrarAuditoria({
    campanaId: req.usuario.campana_id, usuarioId: req.usuario.sub, usuarioNombre: req.usuario.nombre,
    accion: 'crear', tabla: 'promovidos_importacion', registroId: null,
    detalle: { total_filas: filas.length, importados, duplicados, errores, bloqueados, bloqueados_tope: bloqueadosTope },
    ip: req.ip,
  });

  res.json({ ok: true, importados, duplicados, errores, bloqueados, bloqueados_tope: bloqueadosTope, total: filas.length });
});

/**
 * 🆕 DELETE /api/promovidos/:id
 * Baja de datos de una persona: borra su registro, sus notas y las
 * fotos de su credencial. No se puede deshacer. Solo mandos de campaña.
 * Cuerpo: { motivo: 'solicitud_titular' | 'duplicado' | 'error_captura' }
 * Con 'solicitud_titular' la persona queda en la lista de no volver a
 * registrar (ver lib/bajaDatos.js).
 */
router.delete('/:id', requiereRol(...ROLES_MANDO), async (req, res) => {
  const motivo = String(req.body?.motivo || '');
  if (!MOTIVOS_BAJA[motivo]) {
    return res.status(400).json({ ok: false, error: 'Indica el motivo de la baja.' });
  }
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ ok: false, error: 'No encontrado' });
  try {
    const resultado = await darDeBajaPromovido({
      campanaId: req.usuario.campana_id, promovidoId: req.params.id, motivo, usuario: req.usuario, ip: req.ip,
    });
    if (!resultado) return res.status(404).json({ ok: false, error: 'No encontrado' });
    res.json({
      ok: true, data: resultado,
      mensaje: resultado.fotos_con_error > 0
        ? 'Se borraron los datos de la persona, pero no se pudo borrar alguna foto de su credencial. Avisa a soporte.'
        : '✅ Se borraron los datos de la persona',
    });
  } catch (e) {
    console.error('Error en baja de datos:', e);
    res.status(500).json({ ok: false, error: 'No se pudieron borrar los datos. Intenta de nuevo.' });
  }
});

export default router;
