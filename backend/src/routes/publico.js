import { aligerarGeometria } from '../lib/mapaPublico.js';
import { Router } from 'express';
import multer from 'multer';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { createClient } from '@supabase/supabase-js';
import { query } from '../db/pool.js';
import { getIo } from '../io.js';
import { subirPrivado } from '../lib/almacenamientoPrivado.js';
import { leerPrivacidadCredencial } from '../lib/privacidadCredencial.js';
import { quitarDeListaNoRegistrar } from '../lib/bajaDatos.js';
import { asegurarColumnasControl, enlaceVigente, primerNombre } from '../lib/confiabilidadPromotores.js';
import {
  calcularPlanes, compararEstadoVsMunicipios, familiaDePrecio, cotizacionVigente, fechaVigencia, telefonoMexicano,
  TIPOS_ELECCION, NOMBRE_TIPO, VIGENCIA_DIAS, CARACTERISTICAS,
} from '../lib/cotizacion.js';
import { generarPdfCotizacion } from '../lib/cotizacionPdf.js';
import { enviarCorreoCotizacion } from '../lib/correoCotizacion.js';
import { asegurarTablaCotizaciones } from '../lib/cotizacionDb.js';
import { exigirTurnstile } from '../lib/turnstile.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
const clienteSupabase = () => {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return null;
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
};
// 🆕 Límite propio para afiliación — es un formulario PÚBLICO que
// además acepta fotos de identificación, así que necesita un control
// más estricto que el límite general de la plataforma (300/15min).
// 8 intentos por hora por IP es suficiente para uso legítimo (nadie
// se afilia 8 veces en una hora) y frena el abuso automatizado.
const limiteAfiliacion = rateLimit({ windowMs: 60 * 60 * 1000, max: 8, standardHeaders: true, legacyHeaders: false });
// 🔒 Límites propios para lo público (antes solo aplicaba el general de
// 1,500 por IP, así que alguien podía llenar una encuesta miles de veces).
const limiteRespuestasPublicas = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false, message: { ok: false, error: 'Demasiadas respuestas desde tu conexión. Intenta más tarde.' } });
const limiteContacto = rateLimit({ windowMs: 60 * 60 * 1000, max: 5, standardHeaders: true, legacyHeaders: false, message: { ok: false, error: 'Ya recibimos tu solicitud. Te contactaremos pronto.' } });

/**
 * GET /api/publico/confirmar-voto/:id
 * Público — SIN autenticación, para que un promovido confirme desde
 * un enlace de WhatsApp que YA VOTÓ, sin necesitar cuenta ni
 * contraseña. Solo confirma ASISTENCIA (dato público, visible en la
 * fila de la casilla) — nunca pregunta ni registra por quién votó,
 * eso es secreto por ley y esta plataforma nunca lo pide.
 */
router.get('/confirmar-voto/:id', async (req, res) => {
  const resultado = await query('SELECT id, nombre, ya_voto FROM promovidos WHERE id=$1', [req.params.id]);
  if (!resultado.rows[0]) return res.status(404).json({ ok: false, error: 'Enlace inválido' });
  res.json({ ok: true, data: resultado.rows[0] });
});

router.post('/confirmar-voto/:id', limiteRespuestasPublicas, async (req, res) => {
  // 🔒 Solo se puede marcar "ya voté" el día de la elección (±1 día por
  // husos horarios) — antes cualquiera con el enlace reenviado podía
  // marcarlo en cualquier momento y ensuciar la lista de movilización.
  const ventana = await query(
    `SELECT c.fecha_eleccion FROM promovidos p JOIN campanas c ON c.id = p.campana_id WHERE p.id=$1`,
    [req.params.id]
  );
  if (!ventana.rows[0]) return res.status(404).json({ ok: false, error: 'Enlace inválido' });
  const fechaEleccion = ventana.rows[0].fecha_eleccion ? new Date(ventana.rows[0].fecha_eleccion) : null;
  if (fechaEleccion && Math.abs(Date.now() - fechaEleccion.getTime()) > 36 * 60 * 60 * 1000) {
    return res.status(403).json({ ok: false, error: 'Este enlace solo funciona el día de la elección.' });
  }
  const resultado = await query(
    `UPDATE promovidos SET ya_voto = true, hora_voto = now() WHERE id=$1 RETURNING id, nombre, campana_id`,
    [req.params.id]
  );
  if (!resultado.rows[0]) return res.status(404).json({ ok: false, error: 'Enlace inválido' });

  getIo().to(`campana:${resultado.rows[0].campana_id}`).emit('voto_confirmado', { id: resultado.rows[0].id });
  res.json({ ok: true, mensaje: `¡Gracias ${resultado.rows[0].nombre}! Quedó registrado.` });
});

/**
 * 🛡️ GET/POST /api/publico/confirmar-registro/:token
 * Público, sin cuenta. La persona que fue registrada como promovido
 * confirma desde su WhatsApp que SÍ la registraron (o que NO). Es el
 * candado más fuerte contra registros inventados. Solo se muestra su
 * primer nombre y el del promotor; nunca se pregunta por quién votará.
 */
const TOKEN_REGISTRO = /^[0-9a-f]{48}$/;

router.get('/confirmar-registro/:token', limiteRespuestasPublicas, async (req, res) => {
  if (!TOKEN_REGISTRO.test(req.params.token)) return res.status(404).json({ ok: false, error: 'Enlace inválido' });
  await asegurarColumnasControl();
  const r = await query(
    `SELECT p.nombre, p.verificacion_estado, p.verificacion_enviada_en, u.nombre AS promotor, c.nombre_candidato
     FROM promovidos p JOIN usuarios u ON u.id = p.registrado_por JOIN campanas c ON c.id = p.campana_id
     WHERE p.verificacion_token = $1`,
    [req.params.token]
  );
  const f = r.rows[0];
  if (!f) return res.status(404).json({ ok: false, error: 'Enlace inválido' });
  if (!enlaceVigente(f.verificacion_enviada_en)) return res.status(410).json({ ok: false, error: 'Este enlace ya venció' });
  res.json({ ok: true, data: {
    nombre: primerNombre(f.nombre), promotor: primerNombre(f.promotor), candidato: f.nombre_candidato,
    respuesta: ['confirmado', 'negado'].includes(f.verificacion_estado) ? f.verificacion_estado : null,
  } });
});

router.post('/confirmar-registro/:token', limiteRespuestasPublicas, async (req, res) => {
  if (!TOKEN_REGISTRO.test(req.params.token)) return res.status(404).json({ ok: false, error: 'Enlace inválido' });
  const respuesta = req.body?.respuesta;
  if (!['si', 'no'].includes(respuesta)) return res.status(400).json({ ok: false, error: 'Falta tu respuesta' });
  await asegurarColumnasControl();
  const r = await query(
    'SELECT id, campana_id, verificacion_enviada_en FROM promovidos WHERE verificacion_token = $1',
    [req.params.token]
  );
  const f = r.rows[0];
  if (!f) return res.status(404).json({ ok: false, error: 'Enlace inválido' });
  if (!enlaceVigente(f.verificacion_enviada_en)) return res.status(410).json({ ok: false, error: 'Este enlace ya venció' });
  await query(
    `UPDATE promovidos SET verificacion_estado=$1, verificacion_resuelta_en=now(), verificacion_canal='enlace' WHERE id=$2`,
    [respuesta === 'si' ? 'confirmado' : 'negado', f.id]
  );
  getIo().to(`campana:${f.campana_id}`).emit('verificacion_registro', { id: f.id, respuesta });
  res.json({ ok: true, respuesta });
});

/**
 * 🆕 GET/POST /api/publico/confirmar-evento/:agendaId/:promovidoId
 * Mismo patrón que confirmar-voto — público, sin cuenta — pero para
 * que un promovido confirme si va o no a un evento (mitin, reunión),
 * en vez de que nadie sepa de verdad quién va a llegar hasta que ya
 * es tarde para organizarse.
 */
router.get('/confirmar-evento/:agendaId/:promovidoId', async (req, res) => {
  const evento = await query('SELECT id, titulo, fecha_inicio, lugar FROM agenda WHERE id=$1', [req.params.agendaId]);
  if (!evento.rows[0]) return res.status(404).json({ ok: false, error: 'Enlace inválido' });
  const promovido = await query('SELECT id, nombre FROM promovidos WHERE id=$1', [req.params.promovidoId]);
  if (!promovido.rows[0]) return res.status(404).json({ ok: false, error: 'Enlace inválido' });
  const confirmacion = await query('SELECT va FROM agenda_confirmaciones WHERE agenda_id=$1 AND promovido_id=$2', [req.params.agendaId, req.params.promovidoId]);
  res.json({ ok: true, data: { evento: evento.rows[0], nombre: promovido.rows[0].nombre, va: confirmacion.rows[0]?.va ?? null } });
});

router.post('/confirmar-evento/:agendaId/:promovidoId', limiteRespuestasPublicas, async (req, res) => {
  const { va } = req.body;
  if (typeof va !== 'boolean') return res.status(400).json({ ok: false, error: 'Falta indicar si va o no' });
  const evento = await query('SELECT id, campana_id, titulo FROM agenda WHERE id=$1', [req.params.agendaId]);
  if (!evento.rows[0]) return res.status(404).json({ ok: false, error: 'Enlace inválido' });
  // 🔒 La persona debe ser de la MISMA campaña que el evento.
  const mismaCampana = await query('SELECT 1 FROM promovidos WHERE id=$1 AND campana_id=$2', [req.params.promovidoId, evento.rows[0].campana_id]);
  if (!mismaCampana.rows[0]) return res.status(404).json({ ok: false, error: 'Enlace inválido' });
  await query(
    `INSERT INTO agenda_confirmaciones (agenda_id, promovido_id, va) VALUES ($1,$2,$3)
     ON CONFLICT (agenda_id, promovido_id) DO UPDATE SET va=$3, confirmado_en=now()`,
    [req.params.agendaId, req.params.promovidoId, va]
  );
  const promovido = await query('SELECT nombre FROM promovidos WHERE id=$1', [req.params.promovidoId]);
  getIo().to(`campana:${evento.rows[0].campana_id}`).emit('confirmacion_evento', { agenda_id: req.params.agendaId, promovido_id: req.params.promovidoId, va });
  res.json({ ok: true, mensaje: va ? `¡Gracias ${promovido.rows[0]?.nombre}! Te esperamos.` : 'Gracias por avisarnos.' });
});

/**
 * GET /api/publico/encuesta/:id
 * Público — para que alguien conteste una encuesta desde un enlace
 * de WhatsApp, sin necesitar cuenta.
 */
router.get('/encuesta/:id', async (req, res) => {
  const encuesta = await query('SELECT id, titulo, descripcion, activa FROM encuestas WHERE id=$1', [req.params.id]);
  if (!encuesta.rows[0]) return res.status(404).json({ ok: false, error: 'Encuesta no encontrada' });
  if (!encuesta.rows[0].activa) return res.status(403).json({ ok: false, error: 'Esta encuesta ya no está activa' });
  const preguntas = await query('SELECT id, tipo, texto, opciones FROM encuesta_preguntas WHERE encuesta_id=$1 ORDER BY orden', [req.params.id]);
  res.json({ ok: true, data: { ...encuesta.rows[0], preguntas: preguntas.rows } });
});

router.post('/encuesta/:id/responder', limiteRespuestasPublicas, async (req, res) => {
  const { respuestas, lat, lng } = req.body;
  if (!respuestas || typeof respuestas !== 'object' || Array.isArray(respuestas)) return res.status(400).json({ ok: false, error: 'Respuestas inválidas' });
  // 🔒 Una encuesta real cabe de sobra en 10,000 caracteres (antes se aceptaban hasta 2 MB por respuesta).
  if (JSON.stringify(respuestas).length > 10000 || Object.keys(respuestas).length > 100) {
    return res.status(413).json({ ok: false, error: 'Respuesta demasiado grande' });
  }
  const encuesta = await query('SELECT id, activa FROM encuestas WHERE id=$1', [req.params.id]);
  if (!encuesta.rows[0]) return res.status(404).json({ ok: false, error: 'Encuesta no encontrada' });
  if (!encuesta.rows[0].activa) return res.status(403).json({ ok: false, error: 'Esta encuesta ya no está activa' });

  await query(
    `INSERT INTO encuesta_respuestas (encuesta_id, respuestas, origen, lat, lng) VALUES ($1,$2,'enlace',$3,$4)`,
    [req.params.id, JSON.stringify(respuestas), lat || null, lng || null]
  );
  res.status(201).json({ ok: true, mensaje: '¡Gracias por responder!' });
});

// ═══════════════════════════════════════════════════════════════
// 🆕 AFILIACIÓN PÚBLICA — cualquier ciudadano se registra él mismo
// como simpatizante desde un enlace (WhatsApp, redes, QR), sin
// necesitar que un promotor lo capture a mano. Entra directo al CRM
// de Promovidos, marcado como "auto-registrado".
//
// El candidato/campaña es el RESPONSABLE de estos datos frente al
// titular (igual que ya establece tu Aviso de Privacidad) — VotoTech
// solo los procesa como Encargado. El consentimiento se pide
// explícito y por separado para la credencial, al ser un dato de
// identificación más sensible que nombre/teléfono.
// ═══════════════════════════════════════════════════════════════

/**
 * GET /api/publico/campana/:subdominio
 * Datos mínimos para mostrar en el formulario público — nunca
 * información interna, solo lo necesario para que la persona sepa a
 * quién se está afiliando.
 */
router.get('/campana/:subdominio', async (req, res) => {
  const resultado = await query(
    `SELECT id, nombre_candidato, partido, activa FROM campanas WHERE subdominio=$1`,
    [req.params.subdominio]
  );
  if (!resultado.rows[0]) return res.status(404).json({ ok: false, error: 'Enlace inválido' });
  if (!resultado.rows[0].activa) return res.status(403).json({ ok: false, error: 'Esta campaña ya no está activa' });
  // 🆕 El formulario solo ofrece subir la credencial si la campaña lo encendió (apagado por defecto).
  const privacidad = await leerPrivacidadCredencial(resultado.rows[0].id);
  res.json({ ok: true, data: { id: resultado.rows[0].id, nombre_candidato: resultado.rows[0].nombre_candidato, partido: resultado.rows[0].partido, permite_foto_credencial: privacidad.foto_credencial_afiliacion } });
});

/**
 * POST /api/publico/afiliar/:subdominio
 * Registro público de afiliación — con foto de credencial opcional
 * (frente y reverso), consentimiento explícito, y verificación de
 * duplicados por teléfono dentro de la misma campaña.
 */
router.post('/afiliar/:subdominio', limiteAfiliacion, exigirTurnstile, upload.fields([{ name: 'credencial_frente', maxCount: 1 }, { name: 'credencial_reverso', maxCount: 1 }]), async (req, res) => {
  const { nombre, telefono, calle, lat, lng, consentimiento, consentimiento_credencial } = req.body;

  if (!nombre || nombre.trim().length < 3) return res.status(400).json({ ok: false, error: 'Falta el nombre completo' });
  // 🔒 Límites de tamaño y sin "<" ">" (el nombre se muestra en pantallas del equipo).
  if (nombre.length > 200 || /[<>]/.test(nombre) || String(calle || '').length > 255 || String(telefono).length > 20) {
    return res.status(400).json({ ok: false, error: 'Revisa los datos: hay un campo demasiado largo o con caracteres no permitidos.' });
  }
  if (!telefono || telefono.replace(/\D/g, '').length < 10) return res.status(400).json({ ok: false, error: 'Falta un teléfono válido a 10 dígitos' });
  if (consentimiento !== 'true' && consentimiento !== true) {
    return res.status(400).json({ ok: false, error: 'Es necesario aceptar el aviso de privacidad para continuar' });
  }

  const campanaRes = await query('SELECT id, activa, estado_id FROM campanas WHERE subdominio=$1', [req.params.subdominio]);
  if (!campanaRes.rows[0]) return res.status(404).json({ ok: false, error: 'Enlace inválido' });
  if (!campanaRes.rows[0].activa) return res.status(403).json({ ok: false, error: 'Esta campaña ya no está activa' });
  const campanaId = campanaRes.rows[0].id;
  const estadoId = campanaRes.rows[0].estado_id;

  // Evitar que el mismo teléfono se registre 2 veces en esta misma campaña
  const telefonoLimpio = telefono.replace(/\D/g, '');
  const existente = await query(
    `SELECT id FROM promovidos WHERE campana_id=$1 AND telefono=$2`,
    [campanaId, telefonoLimpio]
  );
  if (existente.rows[0]) {
    return res.status(409).json({ ok: false, error: 'Este teléfono ya está registrado en esta campaña — si crees que es un error, contacta directamente a la campaña.' });
  }

  // Resolver sección por coordenadas, si se mandaron — usando la
  // misma técnica de "ray casting" que ya usa el sistema en otros
  // lados, pero contra la geometría real de la BASE DE DATOS (no un
  // archivo fijo de un solo estado), para que esto funcione con
  // cualquier estado que ya tenga su cartografía cargada.
  let seccionId = null;
  if (lat && lng) {
    const latNum = parseFloat(lat), lngNum = parseFloat(lng);
    const seccionesConGeo = await query(
      `SELECT id, geometria FROM secciones WHERE estado_id=$1 AND geometria IS NOT NULL`,
      [estadoId]
    );
    const puntoEnPoligono = (geometry) => {
      const anillos = geometry.type === 'Polygon' ? [geometry.coordinates[0]]
        : geometry.type === 'MultiPolygon' ? geometry.coordinates.map((p) => p[0]) : [];
      for (const anillo of anillos) {
        let dentro = false;
        for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
          const [xi, yi] = anillo[i]; const [xj, yj] = anillo[j];
          const interseca = (yi > latNum) !== (yj > latNum) && lngNum < ((xj - xi) * (latNum - yi)) / (yj - yi) + xi;
          if (interseca) dentro = !dentro;
        }
        if (dentro) return true;
      }
      return false;
    };
    const encontrada = seccionesConGeo.rows.find((s) => puntoEnPoligono(s.geometria));
    seccionId = encontrada?.id || null;
  }

  // Fotos de credencial — SOLO si la persona dio su consentimiento
  // explícito para esto específicamente (aparte del consentimiento
  // general).
  // 🔒 Ahora SÍ van a la carpeta privada (antes el comentario decía
  // "privado" pero el código las subía a una carpeta PÚBLICA con enlace
  // permanente). Solo se aceptan imágenes.
  let credencialFrenteUrl = null, credencialReversoUrl = null;
  // 🆕 Además del consentimiento de la persona, la campaña debe tener
  // encendida esta función (apagada por defecto). Si está apagada, las
  // fotos que lleguen se descartan: no se guardan en ningún lado.
  const privacidadCredencial = await leerPrivacidadCredencial(campanaId);
  const consintioCredencial = privacidadCredencial.foto_credencial_afiliacion
    && (consentimiento_credencial === 'true' || consentimiento_credencial === true);
  const esImagen = (a) => ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'].includes(a?.mimetype);
  if (consintioCredencial) {
    const frente = req.files?.credencial_frente?.[0];
    const reverso = req.files?.credencial_reverso?.[0];
    if (frente && esImagen(frente)) {
      credencialFrenteUrl = await subirPrivado(`${campanaId}/afiliaciones/${crypto.randomBytes(8).toString('hex')}-frente`, frente.buffer, frente.mimetype);
    }
    if (reverso && esImagen(reverso)) {
      credencialReversoUrl = await subirPrivado(`${campanaId}/afiliaciones/${crypto.randomBytes(8).toString('hex')}-reverso`, reverso.buffer, reverso.mimetype);
    }
  }

  const resultado = await query(
    `INSERT INTO promovidos
      (campana_id, nombre, telefono, calle, lat, lng, seccion_id, comprometido, clasificacion, consentimiento,
       auto_registrado, consentimiento_credencial, credencial_frente_url, credencial_reverso_url)
     VALUES ($1,$2,$3,$4,$5,$6,$7,true,'base',true,true,$8,$9,$10)
     RETURNING id`,
    [campanaId, nombre.trim(), telefonoLimpio, calle || null, lat || null, lng || null, seccionId,
     consintioCredencial, credencialFrenteUrl, credencialReversoUrl]
  );

  // 🆕 Si esta persona había pedido antes que se borraran sus datos y
  // ahora ella misma se registra de nuevo, sale de la lista de no registrar.
  await quitarDeListaNoRegistrar(campanaId, telefonoLimpio);

  getIo().to(`campana:${campanaId}`).emit('nuevo_afiliado', { id: resultado.rows[0].id, nombre: nombre.trim() });
  res.status(201).json({ ok: true, mensaje: `¡Gracias ${nombre.trim()}! Tu registro fue recibido correctamente.` });
});

// ═══════════════════════════════════════════════════════════════
// 🆕 COTIZADOR PÚBLICO — calcula un precio estimado sin que Vlado
// tenga que investigar el tope de gasto manualmente cada vez. Usa
// la misma lógica de siempre: tamaño real del territorio → rango de
// precio. Es un ESTIMADO, no un precio final — por eso siempre es
// un rango, nunca un número exacto.
// ═══════════════════════════════════════════════════════════════

// ── Los precios viven en lib/cotizacion.js (una sola fuente para cotizador, PDF y correo) ──

const limiteTerritorio = rateLimit({ windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: { ok: false, error: 'Demasiadas consultas. Espera un momento.' } });
const limiteCotizarCalculo = rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: { ok: false, error: 'Demasiadas cotizaciones. Intenta en unos minutos.' } });
const limiteCotizacionNueva = rateLimit({ windowMs: 60 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false, message: { ok: false, error: 'Ya generamos varias cotizaciones desde tu conexión. Escríbenos por WhatsApp.' } });
const limiteCotizacionLeer = rateLimit({ windowMs: 15 * 60 * 1000, max: 40, standardHeaders: true, legacyHeaders: false, message: { ok: false, error: 'Demasiadas consultas.' } });

const enteroEn = (v, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : null; };

/** GET /api/publico/territorio/estados — los 32 estados, con cuántos municipios ya tienen electores cargados. */
router.get('/territorio/estados', limiteTerritorio, async (req, res) => {
  const r = await query(
    `SELECT e.id, e.nombre,
            COALESCE(SUM(s.lista_nominal),0)::int AS lista_nominal,
            COUNT(DISTINCT s.municipio_id) FILTER (WHERE s.lista_nominal > 0)::int AS municipios_con_dato
     FROM estados e LEFT JOIN secciones s ON s.estado_id = e.id
     GROUP BY e.id, e.nombre ORDER BY e.nombre`
  );
  res.json({ ok: true, data: r.rows });
});

/** GET /api/publico/territorio/municipios?estado_id= — municipios con su lista nominal (suma de sus secciones). */
router.get('/territorio/municipios', limiteTerritorio, async (req, res) => {
  const estadoId = enteroEn(req.query.estado_id, 1, 99);
  if (!estadoId) return res.status(400).json({ ok: false, error: 'Elige un estado.' });
  const r = await query(
    `SELECT m.id, m.nombre, COALESCE(SUM(s.lista_nominal),0)::int AS lista_nominal, COUNT(s.id)::int AS secciones
     FROM municipios m LEFT JOIN secciones s ON s.municipio_id = m.id
     WHERE m.estado_id = $1 GROUP BY m.id, m.nombre ORDER BY m.nombre`,
    [estadoId]
  );
  res.json({ ok: true, data: r.rows });
});

/**
 * GET /api/publico/territorio/mapa?municipio_id=
 * Mapa de un municipio para la página pública: forma de cada sección (cartografía
 * del INE, pública) y su lista nominal (total por sección, dato público agregado).
 * NO incluye personas, domicilios ni nada del padrón electoral.
 */
router.get('/territorio/mapa', limiteTerritorio, async (req, res) => {
  try {
  const municipioId = enteroEn(req.query.municipio_id, 1, 99999999);
  if (!municipioId) return res.status(400).json({ ok: false, error: 'Elige un municipio.' });
  const m = await query(
    `SELECT m.id, m.nombre, e.nombre AS estado FROM municipios m JOIN estados e ON e.id = m.estado_id WHERE m.id = $1`,
    [municipioId]
  );
  if (!m.rows[0]) return res.status(404).json({ ok: false, error: 'No encontramos ese municipio.' });
  const r = await query(
    `SELECT numero, COALESCE(lista_nominal,0)::int AS ln, distrito_local AS dl, distrito_federal AS df, geometria
     FROM secciones WHERE municipio_id = $1 ORDER BY numero LIMIT 800`,
    [municipioId]
  );
  const secciones = r.rows.map((f) => {
    let g = f.geometria;
    if (typeof g === 'string') { try { g = JSON.parse(g); } catch { g = null; } }
    return { numero: f.numero, ln: f.ln, dl: f.dl, df: f.df, g: aligerarGeometria(g) };
  });
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ ok: true, data: {
    municipio: m.rows[0],
    lista_nominal: secciones.reduce((a, x) => a + x.ln, 0),
    secciones_sin_mapa: secciones.filter((x) => !x.g).length,
    secciones,
  } });
  } catch (e) {
    console.error('Error en mapa público:', e.message);
    res.status(500).json({ ok: false, error: 'No pudimos cargar el mapa. Intenta de nuevo.' });
  }
});

/** GET /api/publico/territorio/distritos?estado_id=&tipo=federal|local */
router.get('/territorio/distritos', limiteTerritorio, async (req, res) => {
  const estadoId = enteroEn(req.query.estado_id, 1, 99);
  if (!estadoId) return res.status(400).json({ ok: false, error: 'Elige un estado.' });
  const col = req.query.tipo === 'local' ? 'distrito_local' : 'distrito_federal';
  const r = await query(
    `SELECT ${col} AS numero, COALESCE(SUM(lista_nominal),0)::int AS lista_nominal, COUNT(*)::int AS secciones
     FROM secciones WHERE estado_id = $1 AND ${col} IS NOT NULL GROUP BY ${col} ORDER BY ${col}`,
    [estadoId]
  );
  res.json({ ok: true, data: r.rows });
});

/**
 * Convierte lo que eligió la persona (estado, municipio, distrito) en electores reales de la base.
 * Si la base no tiene el dato, se usa lo que ella escribió. Nunca se inventan electores.
 */
async function resolverTerritorio(b) {
  const tipo = b.tipo_eleccion;
  const familia = familiaDePrecio(tipo);
  const estadoId = enteroEn(b.estado_id, 1, 99);
  const manual = Math.min(Math.max(parseInt(b.electores_aproximados) || 0, 0), 5000000);
  const sal = { electores: 0, fuente: 'ninguna', territorio_nombre: null, estado_id: estadoId, estado_nombre: null, municipio_id: null, comparativo: null };

  if (estadoId) {
    const e = await query('SELECT nombre FROM estados WHERE id=$1', [estadoId]);
    sal.estado_nombre = e.rows[0]?.nombre || null;
  }
  if (familia === 'municipal') {
    const municipioId = enteroEn(b.municipio_id, 1, 99999999);
    if (municipioId && estadoId) {
      const r = await query(
        `SELECT m.nombre, COALESCE(SUM(s.lista_nominal),0)::int AS ln
         FROM municipios m LEFT JOIN secciones s ON s.municipio_id = m.id
         WHERE m.id=$1 AND m.estado_id=$2 GROUP BY m.nombre`, [municipioId, estadoId]);
      if (r.rows[0]) {
        sal.municipio_id = municipioId;
        sal.territorio_nombre = `${r.rows[0].nombre}, ${sal.estado_nombre || ''}`.replace(/, $/, '');
        if (r.rows[0].ln > 0) { sal.electores = r.rows[0].ln; sal.fuente = 'base_de_datos'; return sal; }
      }
    }
    if (manual > 0) { sal.electores = manual; sal.fuente = 'manual'; }
    sal.territorio_nombre = sal.territorio_nombre || sal.estado_nombre;
    return sal;
  }
  if (familia === 'distrital' && estadoId) {
    const dn = enteroEn(b.distrito, 1, 99);
    const local = b.distrito_tipo === 'local' || tipo === 'dip_local';
    if (dn) {
      const col = local ? 'distrito_local' : 'distrito_federal';
      const r = await query(`SELECT COALESCE(SUM(lista_nominal),0)::int AS ln FROM secciones WHERE estado_id=$1 AND ${col}=$2`, [estadoId, dn]);
      sal.territorio_nombre = `Distrito ${local ? 'local' : 'federal'} ${dn}, ${sal.estado_nombre || ''}`.replace(/, $/, '');
      if (r.rows[0]?.ln > 0) { sal.electores = r.rows[0].ln; sal.fuente = 'base_de_datos'; }
    } else sal.territorio_nombre = sal.estado_nombre;
    return sal;
  }
  if (familia === 'estatal' && estadoId) {
    const r = await query(
      `SELECT m.nombre, COALESCE(SUM(s.lista_nominal),0)::int AS lista_nominal
       FROM municipios m LEFT JOIN secciones s ON s.municipio_id = m.id WHERE m.estado_id=$1 GROUP BY m.id, m.nombre`, [estadoId]);
    const total = r.rows.reduce((a, x) => a + x.lista_nominal, 0);
    sal.territorio_nombre = sal.estado_nombre;
    if (total > 0) { sal.electores = total; sal.fuente = 'base_de_datos'; }
    if (r.rows.length) sal.comparativo = compararEstadoVsMunicipios(r.rows);
    return sal;
  }
  sal.territorio_nombre = sal.estado_nombre;
  return sal;
}

async function cotizarDesde(b) {
  if (!TIPOS_ELECCION.includes(b.tipo_eleccion)) return { error: 'Elige el cargo de tu campaña.' };
  const t = await resolverTerritorio(b);
  const planes = calcularPlanes({ tipo: b.tipo_eleccion, electores: t.electores, cargoJudicial: b.cargo_judicial });
  return { t, planes };
}

/** POST /api/publico/cotizar — calcula el estimado (no guarda nada). */
router.post('/cotizar', limiteCotizarCalculo, async (req, res) => {
  const r = await cotizarDesde(req.body || {});
  if (r.error) return res.status(400).json({ ok: false, error: r.error });
  const { t, planes } = r;
  res.json({
    ok: true,
    data: {
      basico: planes.basico, premium: planes.premium, nota: planes.nota, periodo: 'mensual',
      falta_electores: planes.basico == null,
      electores: t.electores, fuente: t.fuente, territorio: t.territorio_nombre, comparativo: t.comparativo,
    },
  });
});

const urlFrontend = () => (process.env.FRONTEND_URL || 'https://vototech-v2.vercel.app').replace(/\/+$/, '');
const urlApiPublica = () => (process.env.PUBLIC_API_URL || 'https://vototech-backend.onrender.com').replace(/\/+$/, '');

/** Avisa a la automatización (n8n, Make, Zapier…) si hay una liga configurada. Nunca bloquea ni rompe la cotización. */
async function avisarAutomatizacion(carga) {
  const url = process.env.COTIZACION_WEBHOOK_URL;
  if (!url) return false;
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(carga), signal: AbortSignal.timeout(5000) });
    return r.ok;
  } catch { return false; }
}

/**
 * POST /api/publico/cotizacion
 * Genera la cotización, la guarda con una liga propia y un PDF, registra al prospecto
 * y (si hay correo y Resend) le manda la liga. También avisa a la automatización.
 */
router.post('/cotizacion', limiteCotizacionNueva, exigirTurnstile, async (req, res) => {
  const b = req.body || {};
  const nombre = String(b.nombre || '').trim();
  const telefono = telefonoMexicano(b.telefono);
  const email = String(b.email || '').trim();
  if (nombre.length < 2 || nombre.length > 120) return res.status(400).json({ ok: false, error: 'Escribe tu nombre.' });
  if (!telefono) return res.status(400).json({ ok: false, error: 'Escribe tu WhatsApp a 10 dígitos.' });
  if (email && (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return res.status(400).json({ ok: false, error: 'Revisa tu correo.' });
  const plan = b.plan === 'premium' ? 'premium' : 'basico';

  const r = await cotizarDesde(b);
  if (r.error) return res.status(400).json({ ok: false, error: r.error });
  const { t, planes } = r;
  if (planes.basico == null) return res.status(400).json({ ok: false, error: 'Falta el número de electores de tu municipio.' });

  await asegurarTablaCotizaciones();
  // Registro como prospecto (mismo lugar donde ya ve los prospectos el administrador).
  let leadId = null;
  try {
    const lead = await query(
      `INSERT INTO leads_comerciales (nombre, telefono, email, tipo_eleccion, estado_id, poblacion_aproximada, cargo_judicial, precio_min, precio_max)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [nombre, telefono, email || null, b.tipo_eleccion, t.estado_id, t.electores || null, b.cargo_judicial || null, planes.basico, planes.premium]
    );
    leadId = lead.rows[0]?.id ?? null;
  } catch { /* la cotización no se detiene si falla el registro del prospecto */ }

  const token = crypto.randomBytes(24).toString('hex');
  const ins = await query(
    `INSERT INTO cotizaciones_publicas
       (token, lead_id, nombre, telefono, email, tipo_eleccion, estado_id, estado_nombre, municipio_id, territorio_nombre,
        electores, fuente, cargo_judicial, plan, basico, premium, comparativo)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
    [token, leadId, nombre, telefono, email || null, b.tipo_eleccion, t.estado_id, t.estado_nombre, t.municipio_id, t.territorio_nombre,
     t.electores || null, t.fuente, b.cargo_judicial || null, plan, planes.basico, planes.premium, t.comparativo ? JSON.stringify(t.comparativo) : null]
  );

  const urlPagina = `${urlFrontend()}/cotizacion/${token}`;
  const urlPdf = `${urlApiPublica()}/api/publico/cotizacion/${token}/pdf`;

  let correo = { enviado: false };
  if (email) {
    correo = await enviarCorreoCotizacion({ para: email, nombre, urlPagina, urlPdf, basico: planes.basico, premium: planes.premium, territorio: t.territorio_nombre || 'tu territorio' });
    if (correo.enviado) await query('UPDATE cotizaciones_publicas SET correo_enviado=true WHERE id=$1', [ins.rows[0].id]);
  }
  const automatizacion = await avisarAutomatizacion({
    evento: 'cotizacion_generada', id: ins.rows[0].id, token, url_pagina: urlPagina, url_pdf: urlPdf,
    nombre, telefono, email: email || null, tipo_eleccion: b.tipo_eleccion, territorio: t.territorio_nombre,
    electores: t.electores || null, plan, basico: planes.basico, premium: planes.premium,
  });

  const mensaje = `Hola, soy ${nombre}. Esta es mi cotización de VotoTech: ${urlPagina}`;
  res.status(201).json({
    ok: true,
    data: {
      token, url_pagina: urlPagina, url_pdf: urlPdf,
      correo_enviado: correo.enviado, automatizacion_avisada: automatizacion,
      whatsapp_url: `https://wa.me/?text=${encodeURIComponent(mensaje)}`,
    },
  });
});

const TOKEN_COTIZACION = /^[0-9a-f]{48}$/;

/** GET /api/publico/cotizacion/:token — datos de la cotización (sin teléfono ni correo). */
router.get('/cotizacion/:token', limiteCotizacionLeer, async (req, res) => {
  if (!TOKEN_COTIZACION.test(req.params.token)) return res.status(404).json({ ok: false, error: 'No encontramos esta cotización.' });
  await asegurarTablaCotizaciones();
  const r = await query('SELECT * FROM cotizaciones_publicas WHERE token=$1', [req.params.token]);
  const c = r.rows[0];
  if (!c) return res.status(404).json({ ok: false, error: 'No encontramos esta cotización.' });
  await query('UPDATE cotizaciones_publicas SET vista_en = COALESCE(vista_en, now()) WHERE id=$1', [c.id]);
  res.json({
    ok: true,
    data: {
      id: c.id, nombre: c.nombre, tipo_eleccion: c.tipo_eleccion, tipo_nombre: NOMBRE_TIPO[c.tipo_eleccion] || c.tipo_eleccion,
      territorio: c.territorio_nombre, electores: c.electores, fuente: c.fuente, plan: c.plan,
      basico: c.basico, premium: c.premium, comparativo: c.comparativo,
      creado_en: c.creado_en, vence_en: fechaVigencia(c.creado_en), vigente: cotizacionVigente(c.creado_en), vigencia_dias: VIGENCIA_DIAS,
      caracteristicas: CARACTERISTICAS, url_pdf: `${urlApiPublica()}/api/publico/cotizacion/${c.token}/pdf`,
    },
  });
});

/** GET /api/publico/cotizacion/:token/pdf — el PDF listo para descargar. */
router.get('/cotizacion/:token/pdf', limiteCotizacionLeer, async (req, res) => {
  if (!TOKEN_COTIZACION.test(req.params.token)) return res.status(404).json({ ok: false, error: 'No encontramos esta cotización.' });
  await asegurarTablaCotizaciones();
  const r = await query('SELECT * FROM cotizaciones_publicas WHERE token=$1', [req.params.token]);
  const c = r.rows[0];
  if (!c) return res.status(404).json({ ok: false, error: 'No encontramos esta cotización.' });
  await query('UPDATE cotizaciones_publicas SET descargas_pdf = descargas_pdf + 1 WHERE id=$1', [c.id]);
  const pdf = await generarPdfCotizacion(
    { ...c, url_pagina: `${urlFrontend()}/cotizacion/${c.token}` },
    { whatsapp: process.env.COTIZACION_WHATSAPP || '+52 246 121 7072', web: 'vototech.com.mx' }
  );
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="cotizacion-vototech-${String(c.id).padStart(5, '0')}.pdf"`);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.send(pdf);
});

/**
 * 🆕 POST /api/publico/solicitar-contacto
 * El prospecto ya vio su rango de precio y quiere que le contacten
 * — se guarda como lead, para que Vlado lo revise cuando pueda, sin
 * tener que estar pendiente de un chat en vivo.
 */
router.post('/solicitar-contacto', limiteContacto, async (req, res) => {
  const { nombre, telefono, email, tipo_eleccion, estado_id, electores_aproximados, cargo_judicial, basico, premium } = req.body;
  if (!nombre || !telefono) return res.status(400).json({ ok: false, error: 'Falta nombre y teléfono' });
  // 🔒 Tamaños razonables — evita que alguien llene la lista de prospectos con basura enorme.
  if (String(nombre).length > 200 || String(telefono).length > 20 || String(email || '').length > 200 || String(tipo_eleccion || '').length > 40) {
    return res.status(400).json({ ok: false, error: 'Revisa los datos: hay un campo demasiado largo.' });
  }
  await query(
    // 🆕 Se reusan las mismas columnas precio_min/precio_max — ahora
    // significan "básico" y "premium" en vez de un rango de un solo
    // precio, para no necesitar una migración de tabla.
    `INSERT INTO leads_comerciales (nombre, telefono, email, tipo_eleccion, estado_id, poblacion_aproximada, cargo_judicial, precio_min, precio_max)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [nombre, telefono, email || null, tipo_eleccion, estado_id || null, electores_aproximados || null, cargo_judicial || null, basico || null, premium || null]
  );
  res.status(201).json({ ok: true, mensaje: '¡Gracias! Te contactaremos pronto.' });
});

export default router;
