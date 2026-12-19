import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { requiereAuth } from '../middleware/auth.js';
import { eventoEsDeMiCampana, usuarioEsDeMiCampana, ROLES_MANDO, ROLES_COORDINACION } from '../lib/pertenencia.js';
import { asegurarTablasLogisticaJornada, evaluarPlan, tamanoDeEquipos, ramaHaciaAbajo, TIPOS_DE_APOYO } from '../lib/logisticaJornada.js';

const router = Router();
router.use(requiereAuth);

// ═══════════════════════════════════════════════════════════════
// 🚗 VEHÍCULOS — se guardan como un tipo más de Activo (hereda
// gratis código de inventario, responsable, kardex, y dar de baja
// al terminar la campaña — todo el ciclo de vida ya construido).
// ═══════════════════════════════════════════════════════════════

router.get('/vehiculos', async (req, res) => {
  const resultado = await query(
    `SELECT a.*, r.nombre as responsable_nombre,
            c.id as chofer_id, c.nombre as chofer_nombre, c.telefono as chofer_telefono
     FROM activos a
     LEFT JOIN usuarios r ON r.id = a.responsable_id
     LEFT JOIN choferes c ON c.vehiculo_id = a.id
     WHERE a.campana_id=$1 AND a.tipo='vehiculo' ORDER BY a.creado_en DESC`,
    [req.usuario.campana_id]
  );
  res.json({ ok: true, data: resultado.rows });
});

const esquemaVehiculo = z.object({
  subtipo: z.string().max(100).optional(),
  notas: z.string().max(300).optional(),
  costo: z.number().optional(),
  responsable_id: z.string().uuid().optional(),
});

router.post('/vehiculos', async (req, res) => {
  const parseado = esquemaVehiculo.safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  const d = parseado.data;

  const conteoRes = await query('SELECT COUNT(*) as total FROM activos WHERE campana_id=$1', [req.usuario.campana_id]);
  const codigoInventario = `ACT-${new Date().getFullYear()}-${String(parseInt(conteoRes.rows[0].total) + 1).padStart(6, '0')}`;

  const resultado = await query(
    `INSERT INTO activos (campana_id, tipo, subtipo, notas, costo, responsable_id, codigo_inventario, fecha_ini, registrado_por)
     VALUES ($1,'vehiculo',$2,$3,$4,$5,$6,CURRENT_DATE,$7) RETURNING *`,
    [req.usuario.campana_id, d.subtipo || null, d.notas || null, d.costo || null, d.responsable_id || null, codigoInventario, req.usuario.sub]
  );
  await query(
    `INSERT INTO kardex_activos (activo_id, tipo_movimiento, descripcion, responsable_nuevo_id, realizado_por)
     VALUES ($1,'alta',$2,$3,$4)`,
    [resultado.rows[0].id, `Alta de vehículo — ${codigoInventario}`, d.responsable_id || null, req.usuario.sub]
  );
  res.status(201).json({ ok: true, data: resultado.rows[0] });
});

// ═══════════════════════════════════════════════════════════════
// 🧑‍✈️ CHOFERES
// ═══════════════════════════════════════════════════════════════

router.get('/choferes', async (req, res) => {
  const resultado = await query(
    `SELECT c.*, a.subtipo as vehiculo_subtipo, a.notas as vehiculo_notas, a.codigo_inventario as vehiculo_codigo
     FROM choferes c LEFT JOIN activos a ON a.id = c.vehiculo_id AND a.campana_id = c.campana_id
     WHERE c.campana_id=$1 ORDER BY c.nombre`,
    [req.usuario.campana_id]
  );
  res.json({ ok: true, data: resultado.rows });
});

const esquemaChofer = z.object({
  nombre: z.string().min(2).max(200),
  telefono: z.string().max(20).optional(),
  licencia_vigencia: z.string().optional(),
  vehiculo_id: z.string().uuid().optional(),
  disponible: z.boolean().optional(),
  notas: z.string().max(300).optional(),
});

router.post('/choferes', async (req, res) => {
  const parseado = esquemaChofer.safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  const d = parseado.data;
  // 🔒 El vehículo debe ser de MI campaña (antes se podía ligar un
  // vehículo de otra campaña y ver sus datos en el listado de choferes).
  if (d.vehiculo_id) {
    const v = await query('SELECT 1 FROM activos WHERE id=$1 AND campana_id=$2', [d.vehiculo_id, req.usuario.campana_id]);
    if (!v.rows[0]) return res.status(400).json({ ok: false, error: 'El vehículo no pertenece a esta campaña' });
  }
  const resultado = await query(
    `INSERT INTO choferes (campana_id, nombre, telefono, licencia_vigencia, vehiculo_id, disponible, notas, creado_por)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [req.usuario.campana_id, d.nombre, d.telefono || null, d.licencia_vigencia || null, d.vehiculo_id || null, d.disponible !== false, d.notas || null, req.usuario.sub]
  );
  res.status(201).json({ ok: true, data: resultado.rows[0] });
});

router.patch('/choferes/:id', async (req, res) => {
  const parseado = esquemaChofer.partial().safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  const d = parseado.data;
  // 🔒 El vehículo debe ser de MI campaña (antes se podía ligar un
  // vehículo de otra campaña y ver sus datos en el listado de choferes).
  if (d.vehiculo_id) {
    const v = await query('SELECT 1 FROM activos WHERE id=$1 AND campana_id=$2', [d.vehiculo_id, req.usuario.campana_id]);
    if (!v.rows[0]) return res.status(400).json({ ok: false, error: 'El vehículo no pertenece a esta campaña' });
  }
  const campos = [];
  const valores = [];
  let i = 1;
  for (const [campo, valor] of Object.entries(d)) { campos.push(`${campo}=$${i++}`); valores.push(valor); }
  if (campos.length === 0) return res.status(400).json({ ok: false, error: 'Nada que actualizar' });
  valores.push(req.params.id, req.usuario.campana_id);
  const resultado = await query(`UPDATE choferes SET ${campos.join(', ')} WHERE id=$${i} AND campana_id=$${i + 1} RETURNING *`, valores);
  res.json({ ok: true, data: resultado.rows[0] });
});

router.delete('/choferes/:id', async (req, res) => {
  await query('DELETE FROM choferes WHERE id=$1 AND campana_id=$2', [req.params.id, req.usuario.campana_id]);
  res.json({ ok: true });
});

// ═══════════════════════════════════════════════════════════════
// ✅ CHECKLIST POR EVENTO — ligado a Agenda.
// ═══════════════════════════════════════════════════════════════

const CATEGORIA_LABEL = {
  sonido: '🔊 Sonido', templete: '🎪 Templete/tarima', sillas: '🪑 Sillas', pantalla: '📺 Pantalla/proyector',
  planta_electrica: '🔌 Planta eléctrica', permisos: '📋 Permisos', transporte: '🚗 Transporte',
  hospedaje: '🏨 Hospedaje', alimentacion: '🍽️ Alimentación', otro: '📦 Otro',
};

const CHECKLIST_ESTANDAR = [
  { categoria: 'sonido', item: 'Equipo de sonido' },
  { categoria: 'templete', item: 'Templete o tarima' },
  { categoria: 'sillas', item: 'Sillas para asistentes' },
  { categoria: 'pantalla', item: 'Pantalla/proyector' },
  { categoria: 'planta_electrica', item: 'Planta eléctrica de respaldo' },
  { categoria: 'permisos', item: 'Permiso municipal del espacio' },
  { categoria: 'transporte', item: 'Transporte del candidato' },
];

router.get('/checklist/:eventoId', async (req, res) => {
  const resultado = await query(
    `SELECT c.*, r.nombre as responsable_nombre FROM agenda_checklist c
     LEFT JOIN usuarios r ON r.id = c.responsable_id AND r.campana_id = c.campana_id
     WHERE c.evento_id=$1 AND c.campana_id=$2 ORDER BY c.categoria`,
    [req.params.eventoId, req.usuario.campana_id]
  );
  res.json({ ok: true, data: resultado.rows, categorias: CATEGORIA_LABEL });
});

router.post('/checklist/:eventoId/generar-estandar', async (req, res) => {
  const evento = await query('SELECT id FROM agenda WHERE id=$1 AND campana_id=$2', [req.params.eventoId, req.usuario.campana_id]);
  if (!evento.rows[0]) return res.status(404).json({ ok: false, error: 'Evento no encontrado' });

  const existentes = await query('SELECT COUNT(*) as total FROM agenda_checklist WHERE evento_id=$1', [req.params.eventoId]);
  if (parseInt(existentes.rows[0].total) > 0) {
    return res.status(400).json({ ok: false, error: 'Este evento ya tiene un checklist — agrega puntos manualmente si necesitas más.' });
  }

  for (const punto of CHECKLIST_ESTANDAR) {
    await query(
      `INSERT INTO agenda_checklist (evento_id, campana_id, categoria, item) VALUES ($1,$2,$3,$4)`,
      [req.params.eventoId, req.usuario.campana_id, punto.categoria, punto.item]
    );
  }
  const resultado = await query('SELECT * FROM agenda_checklist WHERE evento_id=$1 ORDER BY categoria', [req.params.eventoId]);
  res.status(201).json({ ok: true, data: resultado.rows });
});

const esquemaChecklistItem = z.object({
  categoria: z.enum(Object.keys(CATEGORIA_LABEL)),
  item: z.string().min(2).max(200),
  responsable_id: z.string().uuid().optional(),
  notas: z.string().max(300).optional(),
});

router.post('/checklist/:eventoId', async (req, res) => {
  const parseado = esquemaChecklistItem.safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  const d = parseado.data;
  // 🔒 Evento y responsable deben ser de MI campaña.
  if (!(await eventoEsDeMiCampana(req.params.eventoId, req.usuario.campana_id))) {
    return res.status(404).json({ ok: false, error: 'Evento no encontrado' });
  }
  if (d.responsable_id && !(await usuarioEsDeMiCampana(d.responsable_id, req.usuario.campana_id))) {
    return res.status(400).json({ ok: false, error: 'El responsable no pertenece a esta campaña' });
  }
  const resultado = await query(
    `INSERT INTO agenda_checklist (evento_id, campana_id, categoria, item, responsable_id, notas)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [req.params.eventoId, req.usuario.campana_id, d.categoria, d.item, d.responsable_id || null, d.notas || null]
  );
  res.status(201).json({ ok: true, data: resultado.rows[0] });
});

router.patch('/checklist/item/:itemId/completar', async (req, res) => {
  const resultado = await query('UPDATE agenda_checklist SET completado = NOT completado WHERE id=$1 AND campana_id=$2 RETURNING *', [req.params.itemId, req.usuario.campana_id]);
  res.json({ ok: true, data: resultado.rows[0] });
});

router.delete('/checklist/item/:itemId', async (req, res) => {
  await query('DELETE FROM agenda_checklist WHERE id=$1 AND campana_id=$2', [req.params.itemId, req.usuario.campana_id]);
  res.json({ ok: true });
});

// ═══════════════════════════════════════════════════════════════
// 🆕 ASIGNACIONES POR EVENTO — la pieza que faltaba. Antes,
// Vehículos y Choferes eran solo un inventario general, sin ninguna
// forma de decir "para el mitin del sábado, usa el Vehículo #2 con
// el chofer Juan" — cada evento necesitaba coordinarse aparte, por
// fuera del sistema. Ahora se conecta directo con la Agenda.
// ═══════════════════════════════════════════════════════════════

router.get('/asignaciones/:agendaId', async (req, res) => {
  const resultado = await query(
    `SELECT la.*, a.subtipo as vehiculo_nombre, c.nombre as chofer_nombre, c.telefono as chofer_telefono
     FROM logistica_asignaciones la
     LEFT JOIN activos a ON a.id = la.vehiculo_id AND a.campana_id = la.campana_id
     LEFT JOIN choferes c ON c.id = la.chofer_id AND c.campana_id = la.campana_id
     WHERE la.agenda_id=$1 AND la.campana_id=$2 ORDER BY la.creado_en`,
    [req.params.agendaId, req.usuario.campana_id]
  );
  res.json({ ok: true, data: resultado.rows });
});

const esquemaAsignacion = z.object({
  vehiculo_id: z.string().uuid().optional(),
  chofer_id: z.string().uuid().optional(),
  hora_salida: z.string().optional(),
  notas: z.string().max(300).optional(),
});

router.post('/asignaciones/:agendaId', async (req, res) => {
  const parseado = esquemaAsignacion.safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  const d = parseado.data;
  if (!d.vehiculo_id && !d.chofer_id) return res.status(400).json({ ok: false, error: 'Elige al menos un vehículo o un chofer' });
  // 🔒 Evento, vehículo y chofer deben ser de MI campaña (antes se podía
  // "asignar" el chofer de otra campaña y así ver su nombre y teléfono).
  if (!(await eventoEsDeMiCampana(req.params.agendaId, req.usuario.campana_id))) {
    return res.status(404).json({ ok: false, error: 'Evento no encontrado' });
  }
  if (d.vehiculo_id) {
    const v = await query('SELECT 1 FROM activos WHERE id=$1 AND campana_id=$2', [d.vehiculo_id, req.usuario.campana_id]);
    if (!v.rows[0]) return res.status(400).json({ ok: false, error: 'El vehículo no pertenece a esta campaña' });
  }
  if (d.chofer_id) {
    const c = await query('SELECT 1 FROM choferes WHERE id=$1 AND campana_id=$2', [d.chofer_id, req.usuario.campana_id]);
    if (!c.rows[0]) return res.status(400).json({ ok: false, error: 'El chofer no pertenece a esta campaña' });
  }
  const resultado = await query(
    `INSERT INTO logistica_asignaciones (campana_id, agenda_id, vehiculo_id, chofer_id, hora_salida, notas)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [req.usuario.campana_id, req.params.agendaId, d.vehiculo_id || null, d.chofer_id || null, d.hora_salida || null, d.notas || null]
  );
  res.status(201).json({ ok: true, data: resultado.rows[0] });
});

router.delete('/asignaciones/:id', async (req, res) => {
  await query('DELETE FROM logistica_asignaciones WHERE id=$1 AND campana_id=$2', [req.params.id, req.usuario.campana_id]);
  res.json({ ok: true });
});

router.get('/resumen', async (req, res) => {
  const proximosEventos = await query(
    `SELECT a.id, a.titulo, a.fecha_inicio,
            (SELECT COUNT(*) FROM agenda_checklist WHERE evento_id=a.id) as total_items,
            (SELECT COUNT(*) FROM agenda_checklist WHERE evento_id=a.id AND completado=true) as completados
     FROM agenda a
     WHERE a.campana_id=$1 AND a.fecha_inicio > now() AND a.fecha_inicio < now() + interval '7 days' AND a.estado != 'cancelado'
     ORDER BY a.fecha_inicio ASC`,
    [req.usuario.campana_id]
  );
  const totalVehiculos = await query(`SELECT COUNT(*) as total FROM activos WHERE campana_id=$1 AND tipo='vehiculo' AND estado != 'baja'`, [req.usuario.campana_id]);
  const totalChoferes = await query(`SELECT COUNT(*) as total, COUNT(*) FILTER (WHERE disponible=true) as disponibles FROM choferes WHERE campana_id=$1`, [req.usuario.campana_id]);

  res.json({
    ok: true,
    data: {
      proximos_eventos: proximosEventos.rows,
      total_vehiculos: parseInt(totalVehiculos.rows[0].total),
      total_choferes: parseInt(totalChoferes.rows[0].total),
      choferes_disponibles: parseInt(totalChoferes.rows[0].disponibles),
    },
  });
});

// ══════════════════════════════════════════════════════
// 🆕 LOGÍSTICA DEL DÍA DE LA ELECCIÓN, POR ESTRUCTURA
// Cada coordinador arma el plan de su equipo; el candidato ve quién
// está listo. Solo apoyos AL EQUIPO (ver lib/logisticaJornada.js).
// ══════════════════════════════════════════════════════

/** Usuarios activos de la campaña (para equipos y permisos). */
async function usuariosDeLaCampana(campanaId) {
  const r = await query('SELECT id, nombre, rol, parent_id, telefono FROM usuarios WHERE campana_id=$1 AND activo != false', [campanaId]);
  return r.rows;
}

/** ¿Quién puede ver o editar el plan de quién? Mando: todos. Coordinador: el suyo y los de su rama. */
function planesVisibles(usuario, usuarios) {
  const coordinadores = usuarios.filter((u) => ROLES_COORDINACION.includes(u.rol) && !ROLES_MANDO.includes(u.rol));
  if (ROLES_MANDO.includes(usuario.rol)) return coordinadores;
  if (!ROLES_COORDINACION.includes(usuario.rol)) return [];
  const rama = ramaHaciaAbajo(usuario.sub, usuarios);
  return coordinadores.filter((u) => u.id === usuario.sub || rama.has(u.id));
}

/** Middleware: prepara tablas y revisa que el plan pedido esté a su alcance. */
async function conPlanPermitido(req, res, next) {
  try {
    await asegurarTablasLogisticaJornada();
    const usuarios = await usuariosDeLaCampana(req.usuario.campana_id);
    const visibles = planesVisibles(req.usuario, usuarios);
    const coordinador = visibles.find((u) => u.id === req.params.coordinadorId);
    if (!coordinador) return res.status(403).json({ ok: false, error: 'Ese plan no está a tu cargo.' });
    req.logistica = { usuarios, coordinador };
    next();
  } catch (e) {
    console.error('Error preparando logística de jornada:', e);
    res.status(500).json({ ok: false, error: 'No se pudo cargar la logística' });
  }
}

/**
 * GET /api/logistica/jornada
 * Lista de estructuras a tu cargo con su estado: lista, incompleta o sin plan.
 */
router.get('/jornada', async (req, res) => {
  try {
    await asegurarTablasLogisticaJornada();
    const usuarios = await usuariosDeLaCampana(req.usuario.campana_id);
    const visibles = planesVisibles(req.usuario, usuarios);
    if (visibles.length === 0) return res.json({ ok: true, data: { estructuras: [], resumen: null, tipos: TIPOS_DE_APOYO } });
    const ids = visibles.map((u) => u.id);
    const [planes, apoyos] = await Promise.all([
      query('SELECT * FROM logistica_jornada WHERE campana_id=$1 AND coordinador_id = ANY($2)', [req.usuario.campana_id, ids]),
      query('SELECT * FROM logistica_jornada_apoyos WHERE campana_id=$1 AND coordinador_id = ANY($2)', [req.usuario.campana_id, ids]),
    ]);
    const equipos = tamanoDeEquipos(usuarios);
    const porId = new Map(usuarios.map((u) => [u.id, u]));
    const orden = { sin_plan: 0, incompleto: 1, listo: 2 };
    const estructuras = visibles.map((u) => {
      const plan = planes.rows.find((p) => p.coordinador_id === u.id) || null;
      const evaluacion = evaluarPlan({ plan, apoyos: apoyos.rows.filter((a) => a.coordinador_id === u.id), personasEquipo: equipos.get(u.id) || 1 });
      return {
        id: u.id, nombre: u.nombre, rol: u.rol, telefono: u.telefono || null,
        reporta_a: porId.get(u.parent_id)?.nombre || null, es_mio: u.id === req.usuario.sub,
        punto_reunion: plan?.punto_reunion || null, hora_reunion: plan?.hora_reunion || null,
        ...evaluacion,
      };
    }).sort((a, b) => orden[a.estado] - orden[b.estado] || b.personas_equipo - a.personas_equipo);
    const cuenta = (e) => estructuras.filter((x) => x.estado === e).length;
    res.json({
      ok: true,
      data: {
        tipos: TIPOS_DE_APOYO, estructuras,
        resumen: {
          total: estructuras.length, listas: cuenta('listo'), incompletas: cuenta('incompleto'), sin_plan: cuenta('sin_plan'),
          costo_total: +estructuras.reduce((a, x) => a + x.costo_total, 0).toFixed(2),
        },
      },
    });
  } catch (e) {
    console.error('Error en logística de jornada:', e);
    res.status(500).json({ ok: false, error: 'No se pudo cargar la logística' });
  }
});

/** GET /api/logistica/jornada/:coordinadorId — el plan completo de una estructura. */
router.get('/jornada/:coordinadorId', conPlanPermitido, async (req, res) => {
  const { coordinador, usuarios } = req.logistica;
  const [plan, apoyos] = await Promise.all([
    query('SELECT punto_reunion, hora_reunion, notas, actualizado_en FROM logistica_jornada WHERE campana_id=$1 AND coordinador_id=$2', [req.usuario.campana_id, coordinador.id]),
    query('SELECT id, tipo, descripcion, cantidad, costo_unitario, listo FROM logistica_jornada_apoyos WHERE campana_id=$1 AND coordinador_id=$2 ORDER BY creado_en', [req.usuario.campana_id, coordinador.id]),
  ]);
  const personasEquipo = tamanoDeEquipos(usuarios).get(coordinador.id) || 1;
  res.json({
    ok: true,
    data: {
      coordinador: { id: coordinador.id, nombre: coordinador.nombre, rol: coordinador.rol },
      plan: plan.rows[0] || { punto_reunion: null, hora_reunion: null, notas: null },
      apoyos: apoyos.rows.map((a) => ({ ...a, costo_unitario: Number(a.costo_unitario) })),
      evaluacion: evaluarPlan({ plan: plan.rows[0], apoyos: apoyos.rows, personasEquipo }),
    },
  });
});

const esquemaPlanJornada = z.object({
  punto_reunion: z.string().trim().max(255).nullable().optional(),
  hora_reunion: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'La hora va como 06:30').nullable().optional().or(z.literal('')),
  notas: z.string().trim().max(1000).nullable().optional(),
});

/** PUT /api/logistica/jornada/:coordinadorId — guarda punto, hora y notas. */
router.put('/jornada/:coordinadorId', conPlanPermitido, async (req, res) => {
  const parseado = esquemaPlanJornada.safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  const d = parseado.data;
  await query(
    `INSERT INTO logistica_jornada (campana_id, coordinador_id, punto_reunion, hora_reunion, notas, actualizado_por)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (campana_id, coordinador_id) DO UPDATE SET punto_reunion=$3, hora_reunion=$4, notas=$5, actualizado_por=$6, actualizado_en=now()`,
    [req.usuario.campana_id, req.logistica.coordinador.id, d.punto_reunion || null, d.hora_reunion || null, d.notas || null, req.usuario.sub]
  );
  res.json({ ok: true, mensaje: '✅ Plan guardado' });
});

const esquemaApoyoJornada = z.object({
  tipo: z.enum(Object.keys(TIPOS_DE_APOYO)),
  descripcion: z.string().trim().max(255).optional().default(''),
  cantidad: z.number().int().min(1).max(10000),
  costo_unitario: z.number().min(0).max(1000000).optional().default(0),
});

/** POST /api/logistica/jornada/:coordinadorId/apoyos — agrega un apoyo para el equipo. */
router.post('/jornada/:coordinadorId/apoyos', conPlanPermitido, async (req, res) => {
  const parseado = esquemaApoyoJornada.safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: 'Revisa el tipo, la cantidad y el costo.' });
  const d = parseado.data;
  const r = await query(
    `INSERT INTO logistica_jornada_apoyos (campana_id, coordinador_id, tipo, descripcion, cantidad, costo_unitario, creado_por)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [req.usuario.campana_id, req.logistica.coordinador.id, d.tipo, d.descripcion, d.cantidad, d.costo_unitario, req.usuario.sub]
  );
  res.status(201).json({ ok: true, data: { id: r.rows[0].id } });
});

/** PATCH /api/logistica/jornada/:coordinadorId/apoyos/:apoyoId — marcar confirmado o no. */
router.patch('/jornada/:coordinadorId/apoyos/:apoyoId', conPlanPermitido, async (req, res) => {
  if (typeof req.body?.listo !== 'boolean' || !/^\d+$/.test(req.params.apoyoId)) return res.status(400).json({ ok: false, error: 'Datos inválidos' });
  const r = await query(
    'UPDATE logistica_jornada_apoyos SET listo=$1 WHERE id=$2 AND campana_id=$3 AND coordinador_id=$4',
    [req.body.listo, req.params.apoyoId, req.usuario.campana_id, req.logistica.coordinador.id]
  );
  if (!r.rowCount) return res.status(404).json({ ok: false, error: 'No encontrado' });
  res.json({ ok: true });
});

/** DELETE /api/logistica/jornada/:coordinadorId/apoyos/:apoyoId */
router.delete('/jornada/:coordinadorId/apoyos/:apoyoId', conPlanPermitido, async (req, res) => {
  if (!/^\d+$/.test(req.params.apoyoId)) return res.status(404).json({ ok: false, error: 'No encontrado' });
  const r = await query(
    'DELETE FROM logistica_jornada_apoyos WHERE id=$1 AND campana_id=$2 AND coordinador_id=$3',
    [req.params.apoyoId, req.usuario.campana_id, req.logistica.coordinador.id]
  );
  if (!r.rowCount) return res.status(404).json({ ok: false, error: 'No encontrado' });
  res.json({ ok: true });
});

export default router;
