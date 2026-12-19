import { Router } from 'express';
import { filtroAlcance } from '../lib/alcance.js';
import { ROLES_MANDO } from '../lib/pertenencia.js';
import { z } from 'zod';
import multer from 'multer';
import crypto from 'crypto';
import Anthropic from '@anthropic-ai/sdk';
import { createClient } from '@supabase/supabase-js';
import { query } from '../db/pool.js';
import { nombreDelEstado } from '../lib/geoUtils.js';
import { requiereAuth, requiereRol } from '../middleware/auth.js';
import { enviarPushMasivo } from './push.js';

const router = Router();
router.use(requiereAuth);

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
function clienteSupabase() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) return null;
  return createClient(url, key);
}
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

// 🔒 Estas subidas van a carpetas PÚBLICAS. Antes aceptaban cualquier
// tipo de archivo con el nombre que mandara el usuario: alguien podía
// subir una página HTML falsa (con apariencia de VotoTech) o un
// programa, y usar tu dominio de almacenamiento para engañar gente.
// Ahora solo fotos, videos cortos y PDF, y el nombre se limpia.
const TIPOS_IMAGEN = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const TIPOS_BIBLIOTECA = [...TIPOS_IMAGEN, 'video/mp4', 'video/quicktime', 'video/webm', 'application/pdf', 'audio/mpeg', 'audio/mp4', 'audio/ogg'];
const EXTENSION_POR_TIPO = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'application/pdf': 'pdf',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg',
};
function nombreSeguro(archivo) {
  const base = (archivo.originalname || 'archivo').replace(/\.[^.]*$/, '').normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'archivo';
  return `${crypto.randomBytes(8).toString('hex')}-${base}.${EXTENSION_POR_TIPO[archivo.mimetype]}`;
}

// 🆕 QUITADO — el envío automático por Twilio (WhatsApp Business API)
// se eliminó por completo. Mandar mensajes de campaña a gente que
// nunca dio opt-in específico de WhatsApp (distinto al consentimiento
// de privacidad LFPDPPP) es justo lo que Meta sanciona con
// suspensión de cuenta. El modo de enlaces (wa.me, cada persona del
// equipo manda desde su propio WhatsApp) es el único que se queda —
// imita cómo ya opera de verdad una campaña real, sin ese riesgo.

// ═══════════════════════════════════════════════════════════════
// PLANTILLAS
// ═══════════════════════════════════════════════════════════════

router.get('/plantillas', async (req, res) => {
  const resultado = await query('SELECT * FROM marketing_plantillas WHERE campana_id=$1 ORDER BY creado_en DESC', [req.usuario.campana_id]);
  res.json({ ok: true, data: resultado.rows });
});

const esquemaPlantilla = z.object({
  categoria: z.enum(['motivacional', 'informativo', 'recordatorio', 'urgente']).default('informativo'),
  titulo: z.string().min(2).max(150),
  mensaje: z.string().min(2).max(2000),
});

router.post('/plantillas', async (req, res) => {
  const parseado = esquemaPlantilla.safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  const d = parseado.data;
  const resultado = await query(
    `INSERT INTO marketing_plantillas (campana_id, categoria, titulo, mensaje) VALUES ($1,$2,$3,$4) RETURNING *`,
    [req.usuario.campana_id, d.categoria, d.titulo, d.mensaje]
  );
  res.status(201).json({ ok: true, data: resultado.rows[0] });
});

router.delete('/plantillas/:id', async (req, res) => {
  await query('DELETE FROM marketing_plantillas WHERE id=$1 AND campana_id=$2', [req.params.id, req.usuario.campana_id]);
  res.json({ ok: true });
});

// ═══════════════════════════════════════════════════════════════
// AUDIENCIA
// ═══════════════════════════════════════════════════════════════

async function calcularAudiencia(campanaId, tipo, filtros = {}, estadoId = 29, usuario = null) {
  if (tipo === 'promovidos') {
    let sql = `SELECT p.id, p.nombre, p.telefono FROM promovidos p WHERE p.campana_id=$1 AND p.telefono IS NOT NULL AND p.telefono != ''`;
    const params = [campanaId];
    if (filtros.seccion_numero) {
      params.push(filtros.seccion_numero);
      params.push(estadoId);
      sql += ` AND p.seccion_id = (SELECT id FROM secciones WHERE estado_id=$${params.length} AND numero=$${params.length - 1})`;
    }
    if (filtros.partido) { params.push(filtros.partido); sql += ` AND p.partido=$${params.length}`; }
    // 🆕 comprometido ahora puede ser true, false, o null ("sin
    // definir") — null necesita "IS NULL" en SQL, nunca "= NULL"
    // (eso nunca hace match con nada).
    if (filtros.comprometido === null) sql += ` AND p.comprometido IS NULL`;
    else if (filtros.comprometido !== undefined) { params.push(filtros.comprometido); sql += ` AND p.comprometido=$${params.length}`; }
    if (filtros.ya_voto !== undefined) { params.push(filtros.ya_voto); sql += ` AND p.ya_voto=$${params.length}`; }
    if (filtros.dias_sin_contacto_min) { params.push(filtros.dias_sin_contacto_min); sql += ` AND p.creado_en < now() - ($${params.length}::text || ' days')::interval`; }
    // 🔒 Un coordinador solo manda mensajes a la gente de su territorio y equipo.
    if (usuario) sql += await filtroAlcance(usuario, params, { personas: ['p.registrado_por', 'p.asignado_seguimiento_a'], seccion: 'p.seccion_id' });
    const r = await query(sql, params);
    return r.rows;
  }
  if (tipo === 'estructura') {
    let sql = `SELECT id, nombre, telefono FROM usuarios WHERE campana_id=$1 AND telefono IS NOT NULL AND telefono != '' AND activo != false`;
    const params = [campanaId];
    if (filtros.rol) { params.push(filtros.rol); sql += ` AND rol=$${params.length}`; }
    if (filtros.solo_promotores) { sql += ` AND rol='promotor'`; }
    if (usuario) sql += await filtroAlcance(usuario, params, { personas: ['id'] });
    const r = await query(sql, params);
    return r.rows;
  }
  return [];
}

router.post('/audiencia/previsualizar', async (req, res) => {
  const { tipo, filtros } = req.body;
  if (!['promovidos', 'estructura'].includes(tipo)) return res.status(400).json({ ok: false, error: 'Tipo de audiencia inválido' });
  const gente = await calcularAudiencia(req.usuario.campana_id, tipo, filtros || {}, req.usuario.estado_id, req.usuario);
  res.json({ ok: true, total: gente.length, muestra: gente.slice(0, 5) });
});

/**
 * 🆕 GET /api/marketing/segmentos-sugeridos — CORREGIDO
 * Antes 2 de los 5 segmentos usaban "clasificación" y "temperatura"
 * (campos que se quitaron del sistema al simplificar a un solo
 * campo: ¿va a votar? Sí/No). Ahora son 3 segmentos, todos basados
 * en el campo real.
 */
router.get('/segmentos-sugeridos', async (req, res) => {
  const campanaId = req.usuario.campana_id;

  const definiciones = [
    {
      id: 'sin_definir',
      nombre: 'Sin definir todavía',
      razon: 'Aún no han contestado si van a votar por nosotros o no — el mensaje correcto es invitarlos a decidir, con argumentos concretos.',
      tipo_mensaje_sugerido: 'argumentario',
      filtro: { comprometido: null },
    },
    {
      id: 'comprometidos_sin_contacto',
      nombre: 'Comprometidos, sin contacto en 15+ días',
      razon: 'Ya dijeron que sí, pero lleva tiempo sin haber ningún seguimiento — se enfrían solos si se les deja de lado. Conviene un mensaje de reactivación, recordándoles que sigues contando con ellos.',
      tipo_mensaje_sugerido: 'storytelling',
      filtro: { comprometido: true, dias_sin_contacto_min: 15 },
    },
    {
      id: 'comprometidos_sin_voto_confirmado',
      nombre: 'Comprometidos que no han confirmado su voto',
      razon: 'El grupo más importante para el día de la elección — ya están comprometidos, falta el empujón final para que de verdad vayan a votar.',
      tipo_mensaje_sugerido: 'mensaje_dia',
      filtro: { comprometido: true, ya_voto: false },
    },
  ];

  const segmentos = await Promise.all(definiciones.map(async (def) => {
    const gente = await calcularAudiencia(campanaId, 'promovidos', def.filtro, req.usuario.estado_id, req.usuario);
    return { ...def, total: gente.length };
  }));

  // Solo se muestran los segmentos que de verdad tienen gente — no
  // tiene sentido sugerir mandarle algo a 0 personas.
  res.json({ ok: true, data: segmentos.filter((s) => s.total > 0).sort((a, b) => b.total - a.total) });
});

// ═══════════════════════════════════════════════════════════════
// ENVÍOS MASIVOS
// ═══════════════════════════════════════════════════════════════

router.get('/envios', async (req, res) => {
  const resultado = await query(
    `SELECT id, titulo, modo, audiencia_tipo, total, enviados, fallidos, estado, creado_en FROM marketing_envios
     WHERE campana_id=$1 ORDER BY creado_en DESC LIMIT 50`,
    [req.usuario.campana_id]
  );
  res.json({ ok: true, data: resultado.rows });
});

router.get('/envios/:id', async (req, res) => {
  const resultado = await query('SELECT * FROM marketing_envios WHERE id=$1 AND campana_id=$2', [req.params.id, req.usuario.campana_id]);
  if (!resultado.rows[0]) return res.status(404).json({ ok: false, error: 'No encontrado' });
  // 🔒 La lista de destinatarios (nombres y teléfonos) solo la ve quien
  // creó el envío o la dirección de campaña.
  if (!ROLES_MANDO.includes(req.usuario.rol) && resultado.rows[0].creado_por !== req.usuario.sub) {
    return res.status(403).json({ ok: false, error: 'Solo quien creó este envío puede ver sus destinatarios.' });
  }
  res.json({ ok: true, data: resultado.rows[0] });
});

function rellenarVariables(plantilla, persona) {
  return plantilla.replace(/\{nombre\}/gi, persona.nombre?.split(' ')[0] || '');
}

/**
 * 🆕 ¿Hoy es veda electoral? Va desde 3 días antes de la elección (a
 * las 00:00, hora del centro de México) hasta que termina el día de
 * la elección. Si la campaña no tiene fecha de elección, no hay veda.
 */
export function periodoDeVeda(fechaEleccion, ahora = new Date()) {
  if (!fechaEleccion) return { enVeda: false };
  const f = new Date(fechaEleccion);
  if (Number.isNaN(f.getTime())) return { enVeda: false };
  const HORA_CENTRO = 6 * 60 * 60 * 1000; // UTC-6
  // Medianoche (hora del centro) del día de la elección, expresada en UTC
  const diaEleccion = Date.UTC(f.getUTCFullYear(), f.getUTCMonth(), f.getUTCDate()) + HORA_CENTRO;
  const inicio = diaEleccion - 3 * 24 * 60 * 60 * 1000;
  const fin = diaEleccion + 24 * 60 * 60 * 1000;
  const t = ahora.getTime();
  const inicioTexto = new Date(inicio).toLocaleDateString('es-MX', { day: 'numeric', month: 'long', timeZone: 'America/Mexico_City' });
  return { enVeda: t >= inicio && t < fin, inicio: new Date(inicio), fin: new Date(fin), inicioTexto };
}

const esquemaEnvio = z.object({
  titulo: z.string().min(2).max(150),
  modo: z.enum(['enlace']).default('enlace'),
  plantilla_id: z.string().uuid().optional(),
  mensaje_base: z.string().min(2).max(2000),
  audiencia_tipo: z.enum(['promovidos', 'estructura']),
  audiencia_filtro: z.record(z.any()).default({}),
  // 🆕 Enlaces de imágenes ya subidas (con /subir-imagen-envio) — se
  // agregan al final del mensaje de cada persona, para que WhatsApp
  // muestre su vista previa sola.
  imagenes: z.array(z.string().url().max(1000).regex(/^https:\/\//i, 'El enlace debe empezar con https://')).max(5).default([]),
  // 🆕 Enlace de confirmación — se agrega personalizado a cada
  // persona, para que conteste tocando un botón en vez de un chat
  // que nadie ve. 'voto' usa la pantalla ya existente de "¿ya
  // votaste?"; 'evento' necesita saber A CUÁL evento (agenda_id).
  enlace_confirmacion: z.enum(['ninguno', 'voto', 'evento']).default('ninguno'),
  agenda_id_confirmacion: z.string().uuid().optional(),
  // 🆕 A quiénes de tu equipo repartirles la lista para mandar —
  // antes, una sola persona veía TODOS los enlaces (riesgo real de
  // que WhatsApp bloqueara su número por mandar demasiado). Si no se
  // manda nada aquí, se comporta igual que antes (sin repartir).
  voluntarios_ids: z.array(z.string().uuid()).max(50).default([]),
});

/**
 * 🆕 POST /api/marketing/subir-imagen-envio
 * Sube una imagen para incluir en un mensaje de WhatsApp — como los
 * enlaces (wa.me) solo mandan texto, la imagen se sube a un lugar
 * público y su enlace se pega en el mensaje. WhatsApp muestra sola
 * una vista previa bonita de esa imagen, aunque técnicamente sea un
 * link de texto, no un archivo adjunto real.
 */
router.post('/subir-imagen-envio', upload.single('imagen'), async (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, error: 'No se recibió ninguna imagen' });
  if (!TIPOS_IMAGEN.includes(req.file.mimetype)) return res.status(400).json({ ok: false, error: 'Solo se permiten imágenes (JPG, PNG, WEBP o GIF)' });
  if (req.file.size > 8 * 1024 * 1024) return res.status(400).json({ ok: false, error: 'La imagen pesa más de 8 MB' });
  const supabase = clienteSupabase();
  if (!supabase) return res.status(500).json({ ok: false, error: 'Almacenamiento no configurado' });
  const ruta = `${req.usuario.campana_id}/envios-whatsapp/${nombreSeguro(req.file)}`;
  const { error } = await supabase.storage.from('blog-publico').upload(ruta, req.file.buffer, { contentType: req.file.mimetype });
  if (error) return res.status(500).json({ ok: false, error: 'No se pudo subir la imagen' });
  const url = supabase.storage.from('blog-publico').getPublicUrl(ruta).data.publicUrl;
  res.status(201).json({ ok: true, data: { url } });
});

/**
 * 🆕 GET /api/marketing/voluntarios-disponibles
 * Lista de tu equipo con teléfono registrado — para elegir entre
 * quiénes repartir la lista de un envío.
 */
router.get('/voluntarios-disponibles', async (req, res) => {
  const resultado = await query(
    `SELECT id, nombre, rol FROM usuarios WHERE campana_id=$1 AND telefono IS NOT NULL AND telefono != '' AND activo != false ORDER BY nombre`,
    [req.usuario.campana_id]
  );
  res.json({ ok: true, data: resultado.rows });
});

router.post('/envios', async (req, res) => {
  const parseado = esquemaEnvio.safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  const d = parseado.data;

  // 🆕 VEDA ELECTORAL — la ley (LGIPE, art. 251) prohíbe actos y
  // propaganda de campaña el día de la elección y los 3 días anteriores.
  // En ese periodo NO se permiten envíos a promovidos, con una sola
  // excepción: el enlace de "¿ya votaste?" (solo pregunta si ya fue a
  // votar, sin pedir el voto). Los mensajes internos al equipo
  // (audiencia "estructura") siguen permitidos.
  if (d.audiencia_tipo === 'promovidos' && d.enlace_confirmacion !== 'voto') {
    const c = await query('SELECT fecha_eleccion FROM campanas WHERE id=$1', [req.usuario.campana_id]);
    const veda = periodoDeVeda(c.rows[0]?.fecha_eleccion);
    if (veda.enVeda) {
      return res.status(403).json({
        ok: false, veda: true,
        error: `🔒 Estamos en veda electoral (del ${veda.inicioTexto} al día de la elección). La ley no permite enviar propaganda ni mensajes de campaña a ciudadanos en estos días. Solo puedes enviar el recordatorio con el enlace de "¿ya votaste?" o mensajes internos a tu equipo.`,
      });
    }
  }

  const gente = await calcularAudiencia(req.usuario.campana_id, d.audiencia_tipo, d.audiencia_filtro, req.usuario.estado_id, req.usuario);
  if (gente.length === 0) return res.status(400).json({ ok: false, error: 'No hay destinatarios con ese filtro (revisa que tengan teléfono registrado)' });

  // 🆕 Si se eligieron voluntarios, se reparte la lista entre ellos
  // por turnos (uno para cada quien, en orden, repitiendo) — así
  // nadie manda más de lo que le toca, y cada quien puede filtrar
  // para ver solo SU parte al abrir la cola.
  let nombresVoluntarios = {};
  if (d.voluntarios_ids.length > 0) {
    const vol = await query(`SELECT id, nombre FROM usuarios WHERE campana_id=$1 AND id = ANY($2::uuid[])`, [req.usuario.campana_id, d.voluntarios_ids]);
    vol.rows.forEach((v) => { nombresVoluntarios[v.id] = v.nombre; });
  }

  const destinatarios = gente.map((p, i) => {
    const asignadoA = d.voluntarios_ids.length > 0 ? d.voluntarios_ids[i % d.voluntarios_ids.length] : null;
    // 🆕 Enlace de confirmación personalizado — reusa las pantallas
    // públicas que ya existen ("¿ya votaste?" y la nueva de eventos),
    // en vez de esperar una respuesta en el chat que nadie ve.
    const urlBase = process.env.FRONTEND_URL || 'https://vototech.com.mx';
    let enlace = '';
    if (d.enlace_confirmacion === 'voto') enlace = `\n\n${urlBase}/votar/${p.id}`;
    else if (d.enlace_confirmacion === 'evento' && d.agenda_id_confirmacion) enlace = `\n\n${urlBase}/evento/${d.agenda_id_confirmacion}/${p.id}`;
    return {
      id: p.id, nombre: p.nombre, telefono: p.telefono,
      // 🆕 Las imágenes se agregan como enlaces al final del mensaje
      // (uno por línea) — WhatsApp les muestra su vista previa sola.
      mensaje: rellenarVariables(d.mensaje_base, p) + (d.imagenes.length > 0 ? '\n\n' + d.imagenes.join('\n') : '') + enlace,
      estado: 'pendiente', enviado_en: null, enviado_por: null, numero_usado: null,
      asignado_a: asignadoA,
      asignado_a_nombre: asignadoA ? nombresVoluntarios[asignadoA] : null,
    };
  });

  // 🆕 Ahora es el ÚNICO modo — cada persona de tu equipo abre su
  // propio WhatsApp y toca cada enlace. Se quitó el envío automático
  // (era el riesgo real de que Meta suspendiera el número por mandar
  // a gente sin opt-in específico de WhatsApp).
  const envioRes = await query(
    `INSERT INTO marketing_envios (campana_id, titulo, modo, plantilla_id, mensaje_base, audiencia_tipo, audiencia_filtro, destinatarios, total, estado, creado_por)
     VALUES ($1,$2,'enlace',$3,$4,$5,$6,$7,$8,'completado',$9) RETURNING *`,
    [req.usuario.campana_id, d.titulo, d.plantilla_id || null, d.mensaje_base, d.audiencia_tipo, JSON.stringify(d.audiencia_filtro), JSON.stringify(destinatarios), destinatarios.length, req.usuario.sub]
  );
  res.status(201).json({ ok: true, data: envioRes.rows[0] });
});

router.patch('/envios/:id/marcar/:destinatarioId', async (req, res) => {
  const envioRes = await query('SELECT * FROM marketing_envios WHERE id=$1 AND campana_id=$2', [req.params.id, req.usuario.campana_id]);
  if (!envioRes.rows[0]) return res.status(404).json({ ok: false, error: 'No encontrado' });

  const envio = envioRes.rows[0];
  const lista = envio.destinatarios;
  const persona = lista.find((p) => p.id === req.params.destinatarioId);
  if (!persona) return res.status(404).json({ ok: false, error: 'Destinatario no encontrado en este envío' });

  persona.estado = 'enviado';
  persona.enviado_en = new Date().toISOString();
  persona.enviado_por = req.usuario.nombre;

  const enviados = lista.filter((p) => p.estado === 'enviado').length;
  const estadoGeneral = enviados === lista.length ? 'completado' : 'en_progreso';

  await query(`UPDATE marketing_envios SET destinatarios=$1, enviados=$2, estado=$3 WHERE id=$4`, [JSON.stringify(lista), enviados, estadoGeneral, envio.id]);
  res.json({ ok: true });
});

// ═══════════════════════════════════════════════════════════════
// 🆕 BIBLIOTECA DE CONTENIDO
// ═══════════════════════════════════════════════════════════════

router.get('/biblioteca', async (req, res) => {
  const resultado = await query('SELECT * FROM contenido_biblioteca WHERE campana_id=$1 ORDER BY creado_en DESC', [req.usuario.campana_id]);
  res.json({ ok: true, data: resultado.rows });
});

router.post('/biblioteca', upload.single('archivo'), async (req, res) => {
  const { tipo, titulo, texto, etiquetas } = req.body;
  if (!tipo || !titulo) return res.status(400).json({ ok: false, error: 'Falta el tipo o el título' });

  let url = null;
  if (req.file) {
    const supabase = clienteSupabase();
    if (!supabase) return res.status(500).json({ ok: false, error: 'Almacenamiento no configurado' });
    if (!TIPOS_BIBLIOTECA.includes(req.file.mimetype)) return res.status(400).json({ ok: false, error: 'Tipo de archivo no permitido. Usa foto, video, audio o PDF.' });
    const ruta = `${req.usuario.campana_id}/biblioteca/${nombreSeguro(req.file)}`;
    const { error } = await supabase.storage.from('blog-publico').upload(ruta, req.file.buffer, { contentType: req.file.mimetype });
    if (error) return res.status(500).json({ ok: false, error: 'No se pudo subir el archivo' });
    url = supabase.storage.from('blog-publico').getPublicUrl(ruta).data.publicUrl;
  }

  let etiquetasArr = [];
  try { etiquetasArr = etiquetas ? (typeof etiquetas === 'string' ? JSON.parse(etiquetas) : etiquetas) : []; } catch { etiquetasArr = []; }
  if (!Array.isArray(etiquetasArr)) etiquetasArr = [];
  etiquetasArr = etiquetasArr.slice(0, 20).map((e) => String(e).slice(0, 40));
  const resultado = await query(
    `INSERT INTO contenido_biblioteca (campana_id, tipo, titulo, url, texto, etiquetas, creado_por)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [req.usuario.campana_id, tipo, titulo, url, texto || null, etiquetasArr, req.usuario.sub]
  );
  res.status(201).json({ ok: true, data: resultado.rows[0] });
});

router.delete('/biblioteca/:id', async (req, res) => {
  await query('DELETE FROM contenido_biblioteca WHERE id=$1 AND campana_id=$2', [req.params.id, req.usuario.campana_id]);
  res.json({ ok: true });
});

// ═══════════════════════════════════════════════════════════════
// 🆕 GENERACIÓN DE CONTENIDO CON IA
// ═══════════════════════════════════════════════════════════════

const TIPO_CONTENIDO_IA = {
  discurso: { instruccion: 'Escribe un discurso de 3 minutos (aprox. 400 palabras) para leer en voz alta ante esta audiencia.' },
  argumentario: { instruccion: 'Escribe un argumentario: 5-8 puntos clave de mensaje, cada uno con 1-2 líneas de explicación, listos para que un vocero los use en entrevistas.' },
  pregunta_dificil: { instruccion: 'Genera las 5 preguntas más difíciles/incómodas que un periodista o adversario podría hacer sobre este tema, cada una con una respuesta sugerida honesta y firme (no evasiva).' },
  mensaje_dia: { instruccion: 'Escribe un mensaje corto (máximo 3 líneas) para compartir hoy en redes sociales y WhatsApp — directo, cercano, sin tecnicismos.' },
  storytelling: { instruccion: 'Escribe una historia breve (150-200 palabras) contada en primera persona por un ciudadano común, que ilustre este tema de forma emotiva y creíble — no debe sonar a propaganda.' },
};

const esquemaGenerarIA = z.object({
  tipo_contenido: z.enum(Object.keys(TIPO_CONTENIDO_IA)),
  tema: z.string().min(3).max(500),
  audiencia: z.string().max(200).optional(),
  tono: z.string().max(100).optional(),
});

router.post('/generar-contenido-ia', async (req, res) => {
  const estadoNombre = await nombreDelEstado(req.usuario.estado_id); // 🔧 antes decía siempre "Tlaxcala"
  const parseado = esquemaGenerarIA.safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  const d = parseado.data;
  const config = TIPO_CONTENIDO_IA[d.tipo_contenido];

  try {
    const respuesta = await anthropic.messages.create({
      model: 'claude-sonnet-5',
      max_tokens: 1200,
      messages: [{
        role: 'user',
        content: `Eres redactor de una campaña política municipal/estatal en México${estadoNombre ? ` (${estadoNombre})` : ''}. ${config.instruccion}

Tema: ${d.tema}
${d.audiencia ? `Audiencia: ${d.audiencia}` : ''}
${d.tono ? `Tono deseado: ${d.tono}` : ''}

Reglas importantes:
- Nunca inventes cifras, promesas de presupuesto específico, ni datos que no te haya dado el usuario — usa lenguaje genérico donde falte información concreta.
- No ataques a personas por nombre, mantente en el terreno de las ideas y propuestas.
- Escribe en español de México, natural, no acartonado.
- Esto es un BORRADOR para que el equipo de campaña lo revise y ajuste — no es la versión final.`,
      }],
    });
    const texto = respuesta.content[0]?.text || '';
    res.json({ ok: true, data: { contenido: texto } });
  } catch (e) {
    console.error('Error generando contenido con IA:', e);
    res.status(500).json({ ok: false, error: 'No se pudo generar el contenido. Intenta de nuevo.' });
  }
});

/**
 * 🆕 POST /api/marketing/generar-post-social
 * DEMO — genera 3 opciones de texto para acompañar una foto en
 * redes sociales. No publica nada solo (eso requeriría conectar la
 * cuenta oficial de cada red social, un proceso mucho más grande) —
 * el candidato revisa, elige, y comparte él mismo con el menú nativo
 * de su celular.
 */
router.post('/generar-post-social', async (req, res) => {
  const { tema, tono } = req.body;
  if (!tema || tema.trim().length < 3) return res.status(400).json({ ok: false, error: 'Cuéntanos brevemente de qué es la publicación' });

  try {
    const respuesta = await anthropic.messages.create({
      model: 'claude-sonnet-5',
      max_tokens: 800,
      messages: [{
        role: 'user',
        content: `Eres el equipo de redes sociales de una campaña política municipal/estatal en México. Te acaban de compartir una foto y este contexto: "${tema.trim()}".
${tono ? `Tono deseado: ${tono}` : ''}

Escribe EXACTAMENTE 3 opciones de texto para acompañar esa foto en redes sociales (tipo Facebook/Instagram) — cortas (máximo 3-4 líneas cada una), con 2-3 hashtags relevantes al final de cada una.

Reglas importantes:
- Nunca inventes cifras, nombres de lugares, ni promesas específicas que no te dieron — usa lenguaje genérico donde falte información concreta.
- No ataques a nadie por nombre.
- Español de México, natural y cercano, no acartonado.
- Responde SOLO con las 3 opciones, separadas por "---", sin numerarlas ni explicar nada más.`,
      }],
    });
    const texto = respuesta.content[0]?.text || '';
    const opciones = texto.split('---').map((t) => t.trim()).filter(Boolean);
    res.json({ ok: true, data: { opciones } });
  } catch (e) {
    console.error('Error generando post social:', e);
    res.status(500).json({ ok: false, error: 'No se pudo generar el texto. Intenta de nuevo.' });
  }
});

// ═══════════════════════════════════════════════════════════════
// 🆕 MONITOREO DE REDES SOCIALES — reporte manual de tus propios
// encargados de redes, no escucha automática. Sencillo a propósito:
// alguien ve algo (mención negativa, nota falsa, tendencia) y lo
// registra con evidencia, para que quede un historial consultable
// en vez de perderse en conversaciones sueltas de WhatsApp.
// ═══════════════════════════════════════════════════════════════

router.get('/monitoreo-redes', async (req, res) => {
  const filtroTipo = req.query.tipo ? 'AND tipo=$2' : '';
  const params = req.query.tipo ? [req.usuario.campana_id, req.query.tipo] : [req.usuario.campana_id];
  const resultado = await query(
    `SELECT mr.*, u.nombre as creado_por_nombre FROM monitoreo_redes mr
     LEFT JOIN usuarios u ON u.id = mr.creado_por
     WHERE mr.campana_id=$1 ${filtroTipo} ORDER BY mr.creado_en DESC LIMIT 200`,
    params
  );
  const resumen = await query(
    `SELECT tipo, COUNT(*) as total FROM monitoreo_redes WHERE campana_id=$1 GROUP BY tipo`,
    [req.usuario.campana_id]
  );
  res.json({ ok: true, data: resultado.rows, resumen: Object.fromEntries(resumen.rows.map((r) => [r.tipo, parseInt(r.total)])) });
});

const esquemaMonitoreo = z.object({
  tipo: z.enum(['mencion_negativa', 'nota_falsa', 'tendencia', 'mencion_positiva', 'otro']).default('otro'),
  plataforma: z.enum(['x', 'facebook', 'tiktok', 'instagram', 'whatsapp', 'otra']).default('otra'),
  descripcion: z.string().min(3).max(2000),
  url_post: z.string().max(500).optional(),
  urgencia: z.enum(['baja', 'media', 'alta']).default('media'),
});

// ═══════════════════════════════════════════════════════════════
// 🆕 PIEZAS DE DIFUSIÓN — el equipo de redes sube UNA pieza de
// contenido (texto + foto, la misma que genera "Redes Sociales" con
// IA) y le llega notificación push a TODOS los promotores: "sube
// esto a tus redes y mándalo a tu gente". Cada promotor decide
// cuándo y cómo lo hace desde su propia pantalla — el sistema nunca
// publica ni manda nada por su cuenta, solo avisa.
// ═══════════════════════════════════════════════════════════════

const esquemaPieza = z.object({
  texto: z.string().min(3).max(2000),
  imagen_url: z.string().max(500).optional(),
});

router.post('/piezas', async (req, res) => {
  const parseado = esquemaPieza.safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  const d = parseado.data;

  const resultado = await query(
    `INSERT INTO piezas_difusion (campana_id, texto, imagen_url, creado_por) VALUES ($1,$2,$3,$4) RETURNING *`,
    [req.usuario.campana_id, d.texto, d.imagen_url || null, req.usuario.sub]
  );

  const promotores = await query(
    `SELECT id FROM usuarios WHERE campana_id=$1 AND rol='promotor' AND activo != false`,
    [req.usuario.campana_id]
  );
  enviarPushMasivo(promotores.rows.map((p) => p.id), {
    titulo: '📣 Nuevo contenido para compartir',
    cuerpo: 'El equipo de redes subió algo nuevo — súbelo a tus redes y mándalo a tu gente por WhatsApp.',
    url: '/mi-avance',
  });

  res.status(201).json({ ok: true, data: resultado.rows[0], notificados: promotores.rows.length });
});

router.get('/piezas', async (req, res) => {
  const resultado = await query(
    `SELECT pd.*, u.nombre as creado_por_nombre FROM piezas_difusion pd
     LEFT JOIN usuarios u ON u.id = pd.creado_por
     WHERE pd.campana_id=$1 ORDER BY pd.creado_en DESC LIMIT 50`,
    [req.usuario.campana_id]
  );
  res.json({ ok: true, data: resultado.rows });
});

// La pieza más reciente — la usa "Mi Avance" para mostrar el banner
// de "tienes contenido nuevo". El promotor decide si ya la vio (se
// recuerda solo en su propio celular, no hace falta guardarlo en el
// servidor).
router.get('/piezas/ultima', async (req, res) => {
  const resultado = await query(
    `SELECT * FROM piezas_difusion WHERE campana_id=$1 ORDER BY creado_en DESC LIMIT 1`,
    [req.usuario.campana_id]
  );
  res.json({ ok: true, data: resultado.rows[0] || null });
});

router.post('/monitoreo-redes', upload.single('captura'), async (req, res) => {
  const parseado = esquemaMonitoreo.safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  const d = parseado.data;

  let capturaUrl = null;
  if (req.file && !TIPOS_IMAGEN.includes(req.file.mimetype)) {
    return res.status(400).json({ ok: false, error: 'La captura debe ser una imagen (JPG, PNG, WEBP o GIF)' });
  }
  if (req.file) {
    const supabase = clienteSupabase();
    if (supabase) {
      const ruta = `${req.usuario.campana_id}/monitoreo-redes/${nombreSeguro(req.file)}`;
      const { error } = await supabase.storage.from('documentos').upload(ruta, req.file.buffer, { contentType: req.file.mimetype });
      if (!error) capturaUrl = supabase.storage.from('documentos').getPublicUrl(ruta).data.publicUrl;
    }
  }

  const resultado = await query(
    `INSERT INTO monitoreo_redes (campana_id, tipo, plataforma, descripcion, url_post, captura_url, urgencia, creado_por)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [req.usuario.campana_id, d.tipo, d.plataforma, d.descripcion, d.url_post || null, capturaUrl, d.urgencia, req.usuario.sub]
  );
  res.status(201).json({ ok: true, data: resultado.rows[0] });
});

router.patch('/monitoreo-redes/:id/atender', async (req, res) => {
  const resultado = await query(
    `UPDATE monitoreo_redes SET estado='atendida' WHERE id=$1 AND campana_id=$2 RETURNING *`,
    [req.params.id, req.usuario.campana_id]
  );
  if (!resultado.rows[0]) return res.status(404).json({ ok: false, error: 'No encontrado' });
  res.json({ ok: true, data: resultado.rows[0] });
});

router.delete('/monitoreo-redes/:id', async (req, res) => {
  await query('DELETE FROM monitoreo_redes WHERE id=$1 AND campana_id=$2', [req.params.id, req.usuario.campana_id]);
  res.json({ ok: true });
});

export default router;
