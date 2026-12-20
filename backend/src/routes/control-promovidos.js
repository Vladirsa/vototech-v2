import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { requiereAuth, requiereRol } from '../middleware/auth.js';
import { registrarAuditoria } from '../lib/auditoria.js';
import { filtroAlcance, dentroDeAlcance } from '../lib/alcance.js';
import { ROLES_COORDINACION } from '../lib/pertenencia.js';
import {
  asegurarColumnasControl, evaluarTopeSeccion, telefonosCompartidos, metricasDePromotor, evaluarPromotor,
  enlaceVigente, UMBRALES,
} from '../lib/confiabilidadPromotores.js';

/**
 * 🛡️ CONTROL DE CALIDAD DE PROMOVIDOS — solo coordinadores y mandos.
 *
 *  GET  /secciones                  → secciones con muchos promovidos vs. electores
 *  GET  /promotores                 → semáforo de cada promotor (con sus indicadores)
 *  GET  /verificacion/resumen       → cuántos están confirmados, pendientes, etc.
 *  GET  /verificacion/cola          → promovidos con teléfono que falta confirmar
 *  GET  /verificacion/muestra       → muestra al azar por promotor (para llamar)
 *  POST /verificacion/:id/enlace    → genera el enlace que se manda por WhatsApp
 *  POST /verificacion/:id/resultado → anota el resultado de una llamada
 *
 * El semáforo NO acusa a nadie: marca a quién conviene revisar.
 */
const router = Router();
router.use(requiereAuth, requiereRol(...ROLES_COORDINACION));
router.use(async (req, res, next) => {
  try { await asegurarColumnasControl(); next(); } catch (e) { next(e); }
});

const COLS = { personas: ['p.registrado_por', 'p.asignado_seguimiento_a'], seccion: 'p.seccion_id' };
const MAX_FILAS_ANALISIS = 300000;

/** GET /api/control-promovidos/secciones */
router.get('/secciones', async (req, res) => {
  const params = [req.usuario.campana_id];
  // Se cuenta TODA la campaña en la sección (no solo lo que ve esta persona), pero solo se listan sus secciones.
  const filtro = await filtroAlcance(req.usuario, params, { seccion: 's.id' });
  const r = await query(
    `SELECT s.numero, s.lista_nominal, m.nombre AS municipio,
            COUNT(p.id)::int AS promovidos,
            COUNT(DISTINCT p.registrado_por)::int AS promotores
     FROM promovidos p
     JOIN secciones s ON s.id = p.seccion_id
     JOIN municipios m ON m.id = s.municipio_id
     WHERE p.campana_id = $1 ${filtro}
     GROUP BY s.id, m.nombre
     HAVING COUNT(p.id) > 0`,
    params
  );
  const filas = r.rows
    .map((f) => ({ ...f, ...evaluarTopeSeccion({ promovidos: f.promovidos, listaNominal: f.lista_nominal }) }))
    .sort((a, b) => (b.porcentaje ?? -1) - (a.porcentaje ?? -1));
  const resumen = {
    secciones: filas.length,
    en_tope: filas.filter((f) => f.nivel === 'tope').length,
    en_aviso: filas.filter((f) => f.nivel === 'aviso').length,
    sin_dato: filas.filter((f) => f.nivel === 'sin_dato').length,
  };
  res.json({ ok: true, resumen, umbrales: UMBRALES.tope, data: filas.slice(0, 300) });
});

/** GET /api/control-promovidos/promotores */
router.get('/promotores', async (req, res) => {
  const params = [req.usuario.campana_id];
  const filtro = await filtroAlcance(req.usuario, params, COLS);
  const filas = await query(
    `SELECT p.registrado_por, u.nombre AS promotor_nombre, u.rol AS promotor_rol,
            p.creado_en, p.distancia_verificacion_metros, p.promotor_lat, p.telefono,
            p.verificacion_estado
     FROM promovidos p JOIN usuarios u ON u.id = p.registrado_por
     WHERE p.campana_id = $1 ${filtro}
     ORDER BY p.creado_en DESC
     LIMIT ${MAX_FILAS_ANALISIS}`,
    params
  );
  // Los teléfonos repetidos se buscan en TODA la campaña (otro promotor pudo capturar al mismo).
  const tels = await query(
    `SELECT registrado_por, telefono FROM promovidos WHERE campana_id=$1 AND telefono IS NOT NULL AND telefono <> '' LIMIT ${MAX_FILAS_ANALISIS}`,
    [req.usuario.campana_id]
  );
  const compartidos = telefonosCompartidos(tels.rows);

  const porPromotor = new Map();
  for (const f of filas.rows) {
    if (!porPromotor.has(f.registrado_por)) porPromotor.set(f.registrado_por, { nombre: f.promotor_nombre, rol: f.promotor_rol, filas: [] });
    porPromotor.get(f.registrado_por).filas.push(f);
  }
  const ORDEN = { rojo: 0, amarillo: 1, verde: 2, sin_datos: 3 };
  const data = [...porPromotor.entries()].map(([id, v]) => {
    const metricas = metricasDePromotor(v.filas, compartidos.get(id) || 0);
    const ev = evaluarPromotor(metricas);
    return {
      promotor_id: id, nombre: v.nombre, rol: v.rol,
      total: metricas.total, dias_activos: metricas.diasActivos,
      confirmados: metricas.verificacion.confirmados, negados: metricas.verificacion.negados,
      semaforo: ev.semaforo, resumen: ev.resumen, indicadores: ev.indicadores,
    };
  }).sort((a, b) => ORDEN[a.semaforo] - ORDEN[b.semaforo] || b.total - a.total);

  const cuenta = (s) => data.filter((d) => d.semaforo === s).length;
  res.json({
    ok: true,
    resumen: { promotores: data.length, rojo: cuenta('rojo'), amarillo: cuenta('amarillo'), verde: cuenta('verde'), sin_datos: cuenta('sin_datos') },
    truncado: filas.rows.length >= MAX_FILAS_ANALISIS,
    data,
  });
});

/** GET /api/control-promovidos/verificacion/resumen */
router.get('/verificacion/resumen', async (req, res) => {
  const params = [req.usuario.campana_id];
  const filtro = await filtroAlcance(req.usuario, params, COLS);
  const r = await query(
    `SELECT COALESCE(p.verificacion_estado,'sin_verificar') AS estado, COUNT(*)::int AS n,
            COUNT(*) FILTER (WHERE p.telefono IS NOT NULL AND p.telefono <> '')::int AS con_telefono
     FROM promovidos p WHERE p.campana_id = $1 ${filtro} GROUP BY 1`,
    params
  );
  const por = Object.fromEntries(r.rows.map((x) => [x.estado, x]));
  const n = (e) => por[e]?.n || 0;
  const total = r.rows.reduce((a, x) => a + x.n, 0);
  const respondieron = n('confirmado') + n('negado');
  res.json({
    ok: true,
    data: {
      total, sin_verificar: n('sin_verificar'), enviado: n('enviado'), confirmado: n('confirmado'), negado: n('negado'), no_contesta: n('no_contesta'),
      sin_telefono: r.rows.reduce((a, x) => a + (x.n - x.con_telefono), 0),
      porcentaje_confirmado: total ? n('confirmado') / total : 0,
      porcentaje_negado_de_respondieron: respondieron ? n('negado') / respondieron : 0,
    },
  });
});

const columnasCola = `p.id, p.nombre, p.telefono, p.creado_en, p.verificacion_estado, p.verificacion_enviada_en,
  u.id AS promotor_id, u.nombre AS promotor_nombre, s.numero AS seccion`;

/** GET /api/control-promovidos/verificacion/cola?promotor_id=&limite= */
router.get('/verificacion/cola', async (req, res) => {
  const params = [req.usuario.campana_id];
  const filtro = await filtroAlcance(req.usuario, params, COLS);
  let extra = '';
  if (req.query.promotor_id && /^[0-9a-f-]{36}$/i.test(req.query.promotor_id)) {
    params.push(req.query.promotor_id);
    extra = ` AND p.registrado_por = $${params.length}`;
  }
  const limite = Math.min(Math.max(parseInt(req.query.limite, 10) || 50, 1), 200);
  const r = await query(
    `SELECT ${columnasCola}
     FROM promovidos p JOIN usuarios u ON u.id = p.registrado_por LEFT JOIN secciones s ON s.id = p.seccion_id
     WHERE p.campana_id = $1 ${filtro} ${extra}
       AND COALESCE(p.verificacion_estado,'sin_verificar') IN ('sin_verificar','enviado','no_contesta')
       AND p.telefono IS NOT NULL AND p.telefono <> ''
     ORDER BY (COALESCE(p.verificacion_estado,'sin_verificar') = 'sin_verificar') DESC, p.creado_en DESC
     LIMIT ${limite}`,
    params
  );
  res.json({ ok: true, data: r.rows });
});

/** GET /api/control-promovidos/verificacion/muestra?por_promotor=5 — al azar, para llamar. */
router.get('/verificacion/muestra', async (req, res) => {
  const porPromotor = Math.min(Math.max(parseInt(req.query.por_promotor, 10) || 5, 1), 20);
  const params = [req.usuario.campana_id];
  const filtro = await filtroAlcance(req.usuario, params, COLS);
  const r = await query(
    `SELECT * FROM (
       SELECT ${columnasCola},
              ROW_NUMBER() OVER (PARTITION BY p.registrado_por ORDER BY random()) AS rn
       FROM promovidos p JOIN usuarios u ON u.id = p.registrado_por LEFT JOIN secciones s ON s.id = p.seccion_id
       WHERE p.campana_id = $1 ${filtro}
         AND COALESCE(p.verificacion_estado,'sin_verificar') IN ('sin_verificar','no_contesta')
         AND p.telefono IS NOT NULL AND p.telefono <> ''
     ) t WHERE rn <= ${porPromotor}
     ORDER BY promotor_nombre, rn LIMIT 400`,
    params
  );
  res.json({ ok: true, data: r.rows });
});

/** Busca un promovido de la campaña dentro del alcance de quien pregunta. */
async function promovidoPermitido(req, id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const r = await query(
    `SELECT id, nombre, telefono, registrado_por, asignado_seguimiento_a, seccion_id, verificacion_estado, verificacion_token, verificacion_enviada_en
     FROM promovidos WHERE id=$1 AND campana_id=$2`,
    [id, req.usuario.campana_id]
  );
  const p = r.rows[0];
  if (!p) return null;
  const ok = await dentroDeAlcance(req.usuario, { personas: [p.registrado_por, p.asignado_seguimiento_a], seccionId: p.seccion_id });
  return ok ? p : null;
}

/** POST /api/control-promovidos/verificacion/:id/enlace → { token } */
router.post('/verificacion/:id/enlace', async (req, res) => {
  const p = await promovidoPermitido(req, req.params.id);
  if (!p) return res.status(404).json({ ok: false, error: 'No encontrado' });
  if (!p.telefono) return res.status(400).json({ ok: false, error: 'Este promovido no tiene teléfono.' });
  if (['confirmado', 'negado'].includes(p.verificacion_estado)) {
    return res.status(409).json({ ok: false, error: 'Esta persona ya respondió.' });
  }
  // Se reutiliza el enlace mientras siga vigente; si venció, se genera uno nuevo.
  let token = p.verificacion_token;
  if (!token || !enlaceVigente(p.verificacion_enviada_en)) token = crypto.randomBytes(24).toString('hex');
  await query(
    `UPDATE promovidos SET verificacion_token=$1, verificacion_estado='enviado', verificacion_enviada_en=now(),
            verificacion_canal='enlace', verificacion_por=$2 WHERE id=$3 AND campana_id=$4`,
    [token, req.usuario.sub, p.id, req.usuario.campana_id]
  );
  res.json({ ok: true, data: { token, telefono: p.telefono, nombre: p.nombre } });
});

const esquemaResultado = z.object({ resultado: z.enum(['confirmado', 'negado', 'no_contesta']) });

/** POST /api/control-promovidos/verificacion/:id/resultado — para llamadas. */
router.post('/verificacion/:id/resultado', async (req, res) => {
  const parseado = esquemaResultado.safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: 'Resultado inválido' });
  const p = await promovidoPermitido(req, req.params.id);
  if (!p) return res.status(404).json({ ok: false, error: 'No encontrado' });
  const { resultado } = parseado.data;
  await query(
    `UPDATE promovidos SET verificacion_estado=$1, verificacion_resuelta_en=now(), verificacion_canal='llamada', verificacion_por=$2
     WHERE id=$3 AND campana_id=$4`,
    [resultado, req.usuario.sub, p.id, req.usuario.campana_id]
  );
  await registrarAuditoria({
    campanaId: req.usuario.campana_id, usuarioId: req.usuario.sub, usuarioNombre: req.usuario.nombre,
    accion: 'verificar_promovido', tabla: 'promovidos', registroId: p.id,
    detalle: { resultado, canal: 'llamada', promotor: p.registrado_por }, ip: req.ip,
  });
  res.json({ ok: true });
});

export default router;
