import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { Resend } from 'resend';
import { z } from 'zod';
import { esquemaContrasena, problemaDeContrasena } from '../lib/contrasenas.js';
import PDFDocument from 'pdfkit';
import speakeasy from 'speakeasy';
import QRCode from 'qrcode';
import { query } from '../db/pool.js';
import { asegurarColumnasEstrategia } from '../lib/numeroParaGanar.js';
import { leerPrivacidadCredencial, guardarPrivacidadCredencial } from '../lib/privacidadCredencial.js';
import { resumenPurga, purgarCiudadanos } from '../lib/bajaDatos.js';
import {
  generarToken, requiereAuth, requiereRol, generarRefreshToken, validarYRotarRefreshToken, revocarRefreshToken,
  firmarTokenTemporal, verificarTokenTemporal, estadoVivo, olvidarEstadoUsuario, revocarSesionesDe } from '../middleware/auth.js';
import { puedeAsignarRol } from '../lib/jerarquiaRoles.js';
import { exigirTurnstile } from '../lib/turnstile.js';
import { VERSION_CONTRATO, HUELLA_TEXTO_CONTRATO, escribirContrato } from '../lib/contratoTexto.js';

// 🔒 Hash falso para comparar cuando el usuario NO existe — así el
// login tarda lo mismo exista o no la cuenta, y no se puede adivinar
// qué correos están registrados midiendo el tiempo de respuesta.
const HASH_FALSO = bcrypt.hashSync('usuario-inexistente-vototech', 12);

const router = Router();

// 🔒 Acciones que piden la contraseña estando dentro (cambiarla, quitar
// la verificación en 2 pasos): máximo 5 intentos por persona cada 15
// min. Así, alguien con una sesión robada no puede adivinar la
// contraseña probando miles de veces.
const limiteSensiblePorPersona = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => `sensible|${req.usuario?.sub || req.ip}`,
  message: { ok: false, error: 'Demasiados intentos. Espera 15 minutos.' },
});

/**
 * 🔒 BITÁCORA DE ACCESOS — antes la tabla registro_accesos existía pero
 * nadie escribía en ella: no había forma de saber quién entró, desde
 * dónde, ni cuántos intentos fallidos hubo. Ahora queda registro de
 * cada entrada, cada intento fallido y cada cambio de contraseña.
 * No detiene nada si falla (solo es registro).
 */
function registrarAcceso(campanaId, usuarioId, evento, req) {
  if (!campanaId) return;
  query(
    'INSERT INTO registro_accesos (campana_id, usuario_id, ip, pagina, user_agent, creado_en) VALUES ($1,$2,$3,$4,$5, now())',
    [campanaId, usuarioId || null, (req.ip || '').slice(0, 45), evento, String(req.headers['user-agent'] || '').slice(0, 300)]
  ).catch(() => {});
}

// ── VALIDACIÓN DE ENTRADA (zod) ──────────────────────────────
// Nunca confiar en lo que manda el cliente sin validar forma y tipo.
const esquemaRegistroCampana = z.object({
  nombre_candidato: z.string().min(3).max(200),
  email: z.string().email(),
  password: esquemaContrasena,
  partido: z.string().min(2, 'Debes seleccionar tu partido').max(50),
  // 🆕 Partidos que van en coalición o candidatura común con el principal.
  coalicion: z.array(z.string().regex(/^[a-z_]{2,20}$/, 'Partido inválido')).max(12).optional(),
  tipo_eleccion: z.enum(['ayuntamiento', 'dip_local', 'dip_federal', 'gobernador', 'pres_comunidad', 'senador', 'judicial']),
  estado_id: z.number().int(),
  subdominio: z.string().regex(/^[a-z0-9-]{3,63}$/, 'Solo minúsculas, números y guiones'),
  territorio_tipo: z.enum(['municipio', 'seccion', 'distrito_local', 'distrito_federal', 'estatal']).optional(),
  territorio_id: z.number().int().optional(),
  fecha_eleccion: z.string().optional(),
  codigo_acceso: z.string().min(3, 'Se requiere un código de acceso válido'),
  acepta_terminos: z.literal(true, { errorMap: () => ({ message: 'Debes aceptar los Términos y Condiciones y el Aviso de Privacidad para continuar' }) }),
  // 🆕 Firma electrónica del Contrato de Prestación de Servicios —
  // el nombre se escribe a mano como acto de firma, no se autocompleta.
  nombre_firma: z.string().min(3).max(200),
});

/**
 * POST /api/auth/registrar-campana
 * Crea una nueva campaña + su primer usuario (candidato/jefe de campaña).
 * Este es el punto de entrada para que un candidato nuevo se dé de alta
 * con su propio subdominio.
 */
router.post('/registrar-campana', exigirTurnstile, async (req, res) => {
  const parseado = esquemaRegistroCampana.safeParse(req.body);
  if (!parseado.success) {
    return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  }
  const datos = parseado.data;

  try {
    // ── VALIDAR CÓDIGO DE ACCESO ────────────────────────────
    // Sin un código válido y sin usar todavía, no se puede registrar
    // ninguna campaña — esto es lo que evita que cualquiera en
    // internet cree cuentas sin que el dueño de la plataforma lo sepa.
    const codigoRow = await query(
      'SELECT * FROM codigos_acceso_campana WHERE codigo=$1 AND usado=false',
      [datos.codigo_acceso]
    );
    if (codigoRow.rows.length === 0) {
      return res.status(403).json({ ok: false, error: 'Código de acceso inválido o ya utilizado. Contacta a VotoTech para obtener uno.' });
    }

    // ¿El subdominio ya existe?
    const existente = await query('SELECT id FROM campanas WHERE subdominio = $1', [datos.subdominio]);
    if (existente.rows.length > 0) {
      return res.status(409).json({ ok: false, error: 'Ese subdominio ya está en uso, elige otro' });
    }

    // Crear la campaña — nace en estado "pendiente", activa=false,
    // hasta que el dueño de la plataforma la apruebe manualmente.
    // La aceptación de términos queda registrada con fecha/hora exacta,
    // como respaldo — ya se validó arriba que venga en true, aquí
    // solo se deja la constancia.
    const campana = await query(
      `INSERT INTO campanas (nombre_candidato, partido, tipo_eleccion, estado_id, subdominio, territorio_tipo, territorio_id, fecha_eleccion, activa, estado_aprobacion, terminos_aceptados_en, terminos_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, 'pendiente', now(), 'v2') RETURNING id, subdominio`,
      [datos.nombre_candidato, datos.partido || null, datos.tipo_eleccion, datos.estado_id, datos.subdominio,
       datos.territorio_tipo || null, datos.territorio_id || null, datos.fecha_eleccion || null]
    );
    const campanaId = campana.rows[0].id;

    // 🆕 Coalición capturada en el registro (se puede cambiar después en Configuración).
    const aliados = [...new Set(datos.coalicion || [])].filter((p) => p !== datos.partido && p !== 'independiente');
    if (aliados.length > 0) {
      await asegurarColumnasEstrategia();
      await query('UPDATE campanas SET coalicion=$1::text[] WHERE id=$2', [aliados, campanaId]);
    }

    // 🆕 Firma electrónica simple del Contrato de Prestación de
    // Servicios — captura nombre, IP, navegador, y genera un folio +
    // huella (hash) únicos como evidencia. Conforme al Código de
    // Comercio (Art. 89-114), esta firma tiene validez para este
    // contrato en particular — no es la e.firma del SAT ni la
    // sustituye.
    const folio = `VT-${new Date().getFullYear()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress || 'desconocida';
    const userAgent = req.headers['user-agent'] || 'desconocido';
    const hashFirma = crypto.createHash('sha256')
      .update(`${datos.nombre_firma}|${campanaId}|${VERSION_CONTRATO}|${HUELLA_TEXTO_CONTRATO}|${new Date().toISOString()}|${ip}`)
      .digest('hex');
    await query(
      `INSERT INTO firmas_electronicas (campana_id, tipo_documento, version_documento, nombre_firmante, ip, user_agent, hash_firma, folio)
       VALUES ($1,'contrato_prestacion_servicios',$7,$2,$3,$4,$5,$6)`,
      [campanaId, datos.nombre_firma, ip, userAgent, hashFirma, folio, VERSION_CONTRATO]
    );

    // Marcar el código como usado, ligado a esta campaña
    await query(
      'UPDATE codigos_acceso_campana SET usado=true, usado_por_campana_id=$1, usado_en=now() WHERE id=$2',
      [campanaId, codigoRow.rows[0].id]
    );

    // Crear el primer usuario (candidato) con contraseña segura (bcrypt, nunca texto plano)
    const passwordHash = await bcrypt.hash(datos.password, 12);
    const usuario = await query(
      `INSERT INTO usuarios (campana_id, nombre, email, password_hash, rol)
       VALUES ($1, $2, $3, $4, 'candidato') RETURNING id, nombre, rol`,
      [campanaId, datos.nombre_candidato, datos.email, passwordHash]
    );

    // NO se da token de acceso todavía — la campaña queda pendiente
    // de aprobación manual. La persona tendrá que intentar iniciar
    // sesión después, y el sistema le dirá si ya fue aprobada.
    res.status(201).json({
      ok: true,
      pendiente: true,
      campana: { id: campanaId, subdominio: datos.subdominio },
      folio_firma: folio,
      mensaje: 'Tu registro fue recibido correctamente. Un administrador de VotoTech revisará tu solicitud — te avisaremos cuando puedas entrar al sistema.',
    });
  } catch (e) {
    console.error('Error registrando campaña:', e);
    res.status(500).json({ ok: false, error: 'Error interno al crear la campaña' });
  }
});

/**
 * POST /api/auth/login
 * Inicio de sesión normal por email + contraseña, DENTRO de una campaña
 * específica (identificada por subdominio, que el frontend ya sabe por
 * la URL desde la que se está accediendo).
 */
const esquemaLogin = z.object({
  subdominio: z.string(),
  email: z.string().email(),
  password: z.string(),
});

router.post('/login', async (req, res) => {
  const parseado = esquemaLogin.safeParse(req.body);
  if (!parseado.success) {
    return res.status(400).json({ ok: false, error: 'Datos de login inválidos' });
  }
  const { subdominio, email, password } = parseado.data;

  try {
    const resultado = await query(
      `SELECT u.id, u.nombre, u.email, u.password_hash, u.rol, u.activo, u.puesto,
              u.dos_factores_activo, u.dos_factores_secreto,
              c.id as campana_id, c.activa as campana_activa, c.estado_aprobacion,
              c.fecha_vencimiento, c.es_demo, c.estado_id
       FROM usuarios u
       JOIN campanas c ON c.id = u.campana_id
       WHERE c.subdominio = $1 AND u.email = $2`,
      [subdominio, email]
    );

    // 🔒 Primero se valida la contraseña, y SOLO si es correcta se
    // revelan los avisos de "cuenta desactivada / en revisión /
    // suscripción vencida". Antes esos avisos salían sin contraseña,
    // lo que permitía confirmar qué correos existen en cada campaña.
    const usuario = resultado.rows[0];
    const passwordOk = await bcrypt.compare(password, usuario?.password_hash || HASH_FALSO);
    if (!usuario || !passwordOk) {
      if (usuario) registrarAcceso(usuario.campana_id, usuario.id, 'login_fallido', req);
      return res.status(401).json({ ok: false, error: 'Usuario o contraseña incorrectos' });
    }

    if (!usuario.activo) {
      return res.status(403).json({ ok: false, error: 'Tu cuenta está desactivada. Contacta al Jefe de Campaña.' });
    }

    // La campaña completa puede estar pendiente de aprobación o
    // rechazada por el dueño de la plataforma — sin importar que
    // el usuario/contraseña sean correctos, no se deja entrar.
    if (usuario.estado_aprobacion === 'pendiente') {
      return res.status(403).json({ ok: false, error: '⏳ Tu campaña todavía está en revisión. Te avisaremos por correo cuando puedas entrar.' });
    }
    if (usuario.estado_aprobacion === 'rechazada' || !usuario.campana_activa) {
      return res.status(403).json({ ok: false, error: 'Esta campaña no está activa. Contacta a VotoTech para más información.' });
    }

    // La demo nunca vence (para presentaciones); las campañas reales sí,
    // si no han renovado su mensualidad.
    if (!usuario.es_demo && usuario.fecha_vencimiento && new Date(usuario.fecha_vencimiento) < new Date()) {
      return res.status(403).json({ ok: false, error: '💳 Tu suscripción venció. Contacta a VotoTech para renovar tu servicio.' });
    }

    // Si tiene 2FA activo, la contraseña correcta NO es suficiente
    // todavía — se detiene aquí y se pide el código de la app
    // autenticadora en un segundo paso, con un token temporal de
    // solo 5 minutos que únicamente sirve para ese propósito.
    // 🔒 Se firma con la clave de tokens TEMPORALES: ya no sirve como
    // sesión, aunque alguien intente usarlo en otra ruta.
    registrarAcceso(usuario.campana_id, usuario.id, usuario.dos_factores_activo ? 'login_paso1_ok' : 'login_ok', req);
    if (!usuario.dos_factores_activo) avisarEntradaNueva(usuario, req);
    if (usuario.dos_factores_activo) {
      const tokenPreAuth = firmarTokenTemporal(usuario.id, 'pre_2fa', '5m');
      return res.json({ ok: true, requiere_2fa: true, token_pre_auth: tokenPreAuth });
    }

    await query('UPDATE usuarios SET ultimo_acceso = now() WHERE id = $1', [usuario.id]);

    const token = generarToken(usuario);
    const refreshToken = await generarRefreshToken(usuario.id);
    res.json({
      ok: true,
      token,
      refresh_token: refreshToken,
      usuario: { id: usuario.id, nombre: usuario.nombre, rol: usuario.rol },
    });
  } catch (e) {
    console.error('Error en login:', e);
    res.status(500).json({ ok: false, error: 'Error interno al iniciar sesión' });
  }
});

/**
 * POST /api/auth/registrar-con-codigo
 * Un promotor se registra usando un código de invitación — sin que
 * el Jefe de Campaña tenga que crear su cuenta manualmente uno por uno.
 */
const esquemaRegistroPromotor = z.object({
  codigo: z.string(),
  // 🔒 Sin "<" ni ">" — el nombre se muestra en el mapa y otras
  // pantallas; antes se podía esconder código ahí para robar sesiones.
  nombre: z.string().min(3).max(200).regex(/^[^<>]*$/, 'El nombre no puede contener los caracteres < o >'),
  email: z.string().email(),
  password: esquemaContrasena,
  telefono: z.string().optional(),
});

/**
 * POST /api/auth/2fa/verificar-login
 * Segundo paso del login cuando 2FA está activo — toma el token
 * temporal de 5 minutos del primer paso + el código de 6 dígitos de
 * la app autenticadora, y si coincide, ahí sí entrega los tokens
 * reales de sesión.
 */
router.post('/2fa/verificar-login', async (req, res) => {
  const { token_pre_auth, codigo } = req.body;
  if (!token_pre_auth || !codigo) return res.status(400).json({ ok: false, error: 'Faltan datos' });

  let payload;
  try {
    payload = verificarTokenTemporal(token_pre_auth, 'pre_2fa');
  } catch (e) {
    return res.status(401).json({ ok: false, error: 'Sesión de verificación expirada, inicia sesión de nuevo' });
  }

  const resultado = await query(
    `SELECT u.*, c.estado_id FROM usuarios u JOIN campanas c ON c.id=u.campana_id WHERE u.id=$1`,
    [payload.sub]
  );
  const usuario = resultado.rows[0];
  if (!usuario || !usuario.dos_factores_activo) return res.status(401).json({ ok: false, error: 'No válido' });
  // 🔒 Se vuelve a confirmar que la cuenta y la campaña sigan vigentes
  // (pudieron desactivarse en los 5 minutos del segundo paso).
  const vigencia = await estadoVivo(usuario.id);
  if (!vigencia.vigente) return res.status(403).json({ ok: false, error: 'Tu cuenta o tu campaña no están activas. Contacta al Jefe de Campaña.' });

  const codigoValido = speakeasy.totp.verify({ secret: usuario.dos_factores_secreto, encoding: 'base32', token: codigo, window: 1 });
  if (!codigoValido) {
    registrarAcceso(usuario.campana_id, usuario.id, 'login_2fa_fallido', req);
    return res.status(401).json({ ok: false, error: 'Código incorrecto. Revisa tu app autenticadora.' });
  }
  registrarAcceso(usuario.campana_id, usuario.id, 'login_2fa_ok', req);
  avisarEntradaNueva(usuario, req);

  await query('UPDATE usuarios SET ultimo_acceso = now() WHERE id = $1', [usuario.id]);
  const token = generarToken(usuario);
  const refreshToken = await generarRefreshToken(usuario.id);
  res.json({ ok: true, token, refresh_token: refreshToken, usuario: { id: usuario.id, nombre: usuario.nombre, rol: usuario.rol } });
});

/**
 * 🆕 POST /api/auth/cambiar-password
 * Cambiar la contraseña estando dentro. Pide la ACTUAL (si alguien toma
 * tu celular con la sesión abierta, no puede cambiarla) y cierra todas
 * tus demás sesiones. Devuelve una sesión nueva para este aparato.
 */
router.post('/cambiar-password', requiereAuth, limiteSensiblePorPersona, async (req, res) => {
  const { password_actual, nueva_password } = req.body;
  const demo = await query('SELECT es_demo FROM campanas WHERE id=$1', [req.usuario.campana_id]);
  if (demo.rows[0]?.es_demo) return res.status(403).json({ ok: false, error: 'En la cuenta demo no se puede cambiar la contraseña.' });
  const problema = problemaDeContrasena(nueva_password);
  if (problema) return res.status(400).json({ ok: false, error: problema });
  const actualRes = await query('SELECT password_hash FROM usuarios WHERE id=$1 AND campana_id=$2', [req.usuario.sub, req.usuario.campana_id]);
  const correcta = await bcrypt.compare(String(password_actual || ''), actualRes.rows[0]?.password_hash || HASH_FALSO);
  if (!correcta) {
    registrarAcceso(req.usuario.campana_id, req.usuario.sub, 'cambio_password_fallido', req);
    return res.status(400).json({ ok: false, error: 'Tu contraseña actual no es correcta' });
  }
  if (await bcrypt.compare(nueva_password, actualRes.rows[0].password_hash)) {
    return res.status(400).json({ ok: false, error: 'La contraseña nueva debe ser diferente a la actual' });
  }
  const hash = await bcrypt.hash(nueva_password, 12);
  await query('UPDATE usuarios SET password_hash=$1 WHERE id=$2', [hash, req.usuario.sub]);
  await revocarSesionesDe(req.usuario.sub);
  registrarAcceso(req.usuario.campana_id, req.usuario.sub, 'password_cambiada', req);
  const completo = await query(
    'SELECT u.*, c.estado_id FROM usuarios u JOIN campanas c ON c.id=u.campana_id WHERE u.id=$1',
    [req.usuario.sub]
  );
  const token = generarToken(completo.rows[0]);
  const refreshToken = await generarRefreshToken(req.usuario.sub);
  res.json({ ok: true, token, refresh_token: refreshToken });
});

/**
 * POST /api/auth/2fa/generar-secreto
 * Primer paso para ACTIVAR 2FA — genera un secreto nuevo y un código
 * QR para escanear con Google Authenticator, Authy, etc. Todavía no
 * se activa: eso pasa hasta que la persona confirme con un código
 * real en /2fa/activar (así no se puede quedar bloqueada por un
 * error al escanear el QR).
 */
/**
 * GET /api/auth/2fa/estado
 * Dice si la persona ya tiene la verificación en dos pasos activa. Lo usa el
 * aviso que se muestra al mando (candidato, jefe, coordinador general) para
 * recordarles activarla. No devuelve ningún secreto.
 */
router.get('/2fa/estado', requiereAuth, async (req, res) => {
  const r = await query(
    `SELECT u.dos_factores_activo, COALESCE(c.es_demo,false) AS es_demo
     FROM usuarios u JOIN campanas c ON c.id=u.campana_id WHERE u.id=$1`, [req.usuario.sub]
  );
  const f = r.rows[0] || {};
  res.json({ ok: true, activo: !!f.dos_factores_activo, disponible: !f.es_demo });
});

router.post('/2fa/generar-secreto', requiereAuth, async (req, res) => {
  // 🔒 La cuenta demo es compartida (su contraseña es pública): si alguien
  // le activara la verificación en dos pasos, nadie más podría entrar.
  const demo = await query('SELECT es_demo FROM campanas WHERE id=$1', [req.usuario.campana_id]);
  if (demo.rows[0]?.es_demo) return res.status(403).json({ ok: false, error: 'La verificación en dos pasos no está disponible en la cuenta demo.' });
  const usuarioRes = await query('SELECT email, dos_factores_activo FROM usuarios WHERE id=$1', [req.usuario.sub]);
  // 🔒 Si ya está activa, NO se puede reemplazar el secreto desde aquí:
  // alguien con una sesión robada podría quedarse con tu segundo paso.
  // Para cambiar de celular: primero desactívala (pide tu contraseña).
  if (usuarioRes.rows[0]?.dos_factores_activo) {
    return res.status(409).json({ ok: false, error: 'Ya tienes activa la verificación en dos pasos. Para cambiar de celular, primero desactívala con tu contraseña.' });
  }
  const secreto = speakeasy.generateSecret({ length: 20, name: `VotoTech (${usuarioRes.rows[0].email})`, issuer: 'VotoTech' });
  const qrDataUrl = await QRCode.toDataURL(secreto.otpauth_url);

  // Se guarda como "pendiente" en una columna temporal — no se activa
  // hasta confirmar con un código real.
  await query('UPDATE usuarios SET dos_factores_secreto=$1 WHERE id=$2', [secreto.base32, req.usuario.sub]);

  res.json({ ok: true, data: { qr: qrDataUrl, secreto_manual: secreto.base32 } });
});

/**
 * POST /api/auth/2fa/activar
 * Confirma el código generado por la app autenticadora y, si es
 * correcto, ACTIVA 2FA de verdad.
 */
router.post('/2fa/activar', requiereAuth, async (req, res) => {
  const demo = await query('SELECT es_demo FROM campanas WHERE id=$1', [req.usuario.campana_id]);
  if (demo.rows[0]?.es_demo) return res.status(403).json({ ok: false, error: 'La verificación en dos pasos no está disponible en la cuenta demo.' });
  const { codigo } = req.body;
  const usuarioRes = await query('SELECT dos_factores_secreto FROM usuarios WHERE id=$1', [req.usuario.sub]);
  const secreto = usuarioRes.rows[0]?.dos_factores_secreto;
  if (!secreto) return res.status(400).json({ ok: false, error: 'Primero genera el código QR' });

  const valido = speakeasy.totp.verify({ secret: secreto, encoding: 'base32', token: codigo, window: 1 });
  if (!valido) return res.status(400).json({ ok: false, error: 'Código incorrecto. Verifica la hora de tu celular y vuelve a intentar.' });

  await query('UPDATE usuarios SET dos_factores_activo=true WHERE id=$1', [req.usuario.sub]);
  res.json({ ok: true, mensaje: '✅ Verificación en dos pasos activada' });
});

/**
 * POST /api/auth/2fa/desactivar
 * Requiere la contraseña actual — no basta con estar dentro de la
 * sesión, porque si alguien roba una sesión activa no debe poder
 * quitar la segunda capa de seguridad tan fácilmente.
 */
router.post('/2fa/desactivar', requiereAuth, limiteSensiblePorPersona, async (req, res) => {
  const { password } = req.body;
  const usuarioRes = await query('SELECT password_hash FROM usuarios WHERE id=$1', [req.usuario.sub]);
  const passwordOk = await bcrypt.compare(password || '', usuarioRes.rows[0].password_hash);
  if (!passwordOk) return res.status(401).json({ ok: false, error: 'Contraseña incorrecta' });

  await query('UPDATE usuarios SET dos_factores_activo=false, dos_factores_secreto=NULL WHERE id=$1', [req.usuario.sub]);
  res.json({ ok: true, mensaje: 'Verificación en dos pasos desactivada' });
});

/**
 * 🆕 Envía un correo usando Resend — reemplaza el envío por WhatsApp
 * (que dependía de Twilio y de que la persona tuviera teléfono
 * registrado). El correo siempre existe, así que esto simplifica el
 * flujo además de quitar la dependencia de Twilio para esto.
 */
const resend = new Resend(process.env.RESEND_API_KEY);

// 🔒 Protección contra correos falsos (phishing): todos los correos del
// sistema llevan este aviso, y el nombre de la persona se "limpia" para
// que nadie pueda meter enlaces o código dentro del correo poniendo
// algo raro en su nombre.
function escaparCorreo(t) {
  return String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
const PIE_ANTIFRAUDE = `
  <div style="border-top: 1px solid #e2e8f0; margin-top: 20px; padding-top: 12px; color: #94a3b8; font-size: 11px; line-height: 1.5;">
    🔒 <b>Cómo saber que este correo es real:</b> VotoTech solo escribe desde una dirección que termina en <b>@vototech.com.mx</b>.
    Nunca te pediremos tu contraseña ni este código por teléfono, WhatsApp o correo, y nunca te mandaremos archivos para descargar.
    Si algo no cuadra, no hagas clic: entra tú mismo escribiendo <b>vototech.com.mx</b> en tu navegador.
  </div>`;

/**
 * 🆕 AVISO DE ENTRADA DESDE UN APARATO NUEVO — si alguien entra a tu
 * cuenta desde una red y un aparato que nunca habías usado, te llega un
 * correo. Si no fuiste tú, sabes de inmediato que debes cambiar tu
 * contraseña. No se manda en la primera entrada ni en la cuenta demo.
 */
async function avisarEntradaNueva(usuario, req) {
  try {
    if (!process.env.RESEND_API_KEY || !usuario?.email || usuario.es_demo) return;
    const ip = (req.ip || '').slice(0, 45);
    const aparato = String(req.headers['user-agent'] || '').slice(0, 300);
    const previas = await query(
      `SELECT COUNT(*) FILTER (WHERE ip = $2 OR user_agent = $3) as conocidas, COUNT(*) as total
       FROM registro_accesos
       WHERE usuario_id=$1 AND pagina IN ('login_ok', 'login_2fa_ok') AND creado_en < now() - interval '5 seconds'
         AND creado_en > now() - interval '180 days'`,
      [usuario.id, ip, aparato]
    );
    const { conocidas, total } = previas.rows[0] || {};
    if (!parseInt(total) || parseInt(conocidas) > 0) return;
    const cuando = new Date().toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'long', timeStyle: 'short' });
    await resend.emails.send({
      from: process.env.RESEND_FROM || 'VotoTech <onboarding@resend.dev>',
      to: usuario.email,
      subject: '🔐 Entraron a tu cuenta de VotoTech desde un aparato nuevo',
      html: `
        <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto; padding: 24px;">
          <h2 style="color: #1e3a5f;">🗳️ VotoTech</h2>
          <p>Hola ${escaparCorreo(usuario.nombre)},</p>
          <p>Alguien entró a tu cuenta desde un aparato o una red que no habías usado antes:</p>
          <ul style="color: #334155; font-size: 14px;">
            <li><b>Cuándo:</b> ${escaparCorreo(cuando)}</li>
            <li><b>Red (IP):</b> ${escaparCorreo(ip)}</li>
          </ul>
          <p><b>¿Fuiste tú?</b> No tienes que hacer nada.</p>
          <p><b>¿No fuiste tú?</b> Entra a VotoTech y cambia tu contraseña de inmediato (Dashboard → 🔑 Cambiar mi contraseña), y avisa a tu Jefe de Campaña.</p>
          ${PIE_ANTIFRAUDE}
        </div>`,
    });
  } catch (e) {
    console.error('Aviso de entrada nueva (no crítico):', e.message);
  }
}

async function enviarCorreoRecuperacion(email, nombre, codigo) {
  if (!process.env.RESEND_API_KEY) throw new Error('RESEND_NO_CONFIGURADO');
  await resend.emails.send({
    from: process.env.RESEND_FROM || 'VotoTech <onboarding@resend.dev>',
    to: email,
    subject: '🗳️ Tu código para recuperar tu contraseña — VotoTech',
    html: `
      <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto; padding: 24px;">
        <h2 style="color: #1e3a5f;">🗳️ VotoTech</h2>
        <p>Hola ${escaparCorreo(nombre)},</p>
        <p>Tu código para recuperar tu contraseña es:</p>
        <div style="background: #f1f5f9; border-radius: 12px; padding: 20px; text-align: center; margin: 20px 0;">
          <span style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #1e3a5f;">${codigo}</span>
        </div>
        <p style="color: #64748b; font-size: 13px;">Válido por 10 minutos. Si tú no pediste esto, ignora este correo — tu contraseña no cambiará.</p>
        ${PIE_ANTIFRAUDE}
      </div>
    `,
  });
}

/**
 * POST /api/auth/olvide-password
 * Paso 1: pide el código de 6 dígitos, lo manda por CORREO a la
 * cuenta ya registrada de la persona.
 */
router.post('/olvide-password', async (req, res) => {
  const { subdominio, email } = req.body;
  if (!subdominio || !email) return res.status(400).json({ ok: false, error: 'Faltan datos' });

  const resultado = await query(
    `SELECT u.id, u.email, u.nombre FROM usuarios u JOIN campanas c ON c.id=u.campana_id
     WHERE c.subdominio=$1 AND u.email=$2 AND u.activo != false`,
    [subdominio, email]
  );
  const usuario = resultado.rows[0];

  // Mismo mensaje exista o no la cuenta — no se le da a nadie pistas
  // de qué correos sí están registrados en el sistema.
  const mensajeGenerico = { ok: true, mensaje: 'Si el correo existe, te llegará un código en un momento — revisa también spam.' };
  if (!usuario) return res.json(mensajeGenerico);

  // 🔒 Código de 6 dígitos con azar criptográfico (antes Math.random,
  // que es predecible). Y solo UN código vigente a la vez: al pedir uno
  // nuevo, los anteriores se anulan — antes cada solicitud agregaba
  // otro código válido, lo que multiplicaba las probabilidades de
  // adivinar uno.
  const codigo = String(crypto.randomInt(100000, 1000000));
  if (process.env.MOSTRAR_CODIGO_EN_LOG === 'true') console.log('🔑 CÓDIGO DE PRUEBA (solo con MOSTRAR_CODIGO_EN_LOG=true):', codigo);
  const codigoHash = crypto.createHash('sha256').update(codigo).digest('hex');
  await query('UPDATE codigos_recuperacion SET usado=true WHERE usuario_id=$1 AND usado=false', [usuario.id]);
  await query(
    `INSERT INTO codigos_recuperacion (usuario_id, codigo_hash, expira_en) VALUES ($1,$2, now() + interval '10 minutes')`,
    [usuario.id, codigoHash]
  );

  try {
    await enviarCorreoRecuperacion(usuario.email, usuario.nombre, codigo);
  } catch (e) {
    if (e.message === 'RESEND_NO_CONFIGURADO') {
      console.error('⚠️ Recuperación de contraseña sin configurar: falta RESEND_API_KEY en el servidor');
    } else {
      console.error('Error enviando correo de recuperación:', e.message);
    }
    // No se le dice a la persona que falló el envío — mismo mensaje
    // genérico, para no filtrar si el correo existe o no.
  }

  res.json(mensajeGenerico);
});

/**
 * POST /api/auth/verificar-codigo-recuperacion
 * Paso 2: valida el código de 6 dígitos y, si es correcto, entrega
 * un token temporal (10 min) que solo sirve para cambiar la
 * contraseña — no para iniciar sesión directamente.
 */
router.post('/verificar-codigo-recuperacion', async (req, res) => {
  const { subdominio, email, codigo } = req.body;
  if (!subdominio || !email || !codigo) return res.status(400).json({ ok: false, error: 'Faltan datos' });

  const usuarioRes = await query(
    `SELECT u.id FROM usuarios u JOIN campanas c ON c.id=u.campana_id WHERE c.subdominio=$1 AND u.email=$2`,
    [subdominio, email]
  );
  if (!usuarioRes.rows[0]) return res.status(400).json({ ok: false, error: 'Código incorrecto o expirado' });

  const codigoHash = crypto.createHash('sha256').update(codigo).digest('hex');
  const codigoRes = await query(
    `SELECT id FROM codigos_recuperacion WHERE usuario_id=$1 AND codigo_hash=$2 AND usado=false AND expira_en > now()
     ORDER BY creado_en DESC LIMIT 1`,
    [usuarioRes.rows[0].id, codigoHash]
  );
  if (!codigoRes.rows[0]) return res.status(400).json({ ok: false, error: 'Código incorrecto o expirado' });

  await query('UPDATE codigos_recuperacion SET usado=true WHERE id=$1', [codigoRes.rows[0].id]);

  // 🔒 Token temporal firmado con la clave de temporales — solo sirve
  // para cambiar la contraseña, nunca como sesión.
  const tokenReset = firmarTokenTemporal(usuarioRes.rows[0].id, 'reset_password', '10m');
  res.json({ ok: true, token_reset: tokenReset });
});

/**
 * POST /api/auth/restablecer-password
 * Paso 3: cambia la contraseña de verdad, con el token temporal del
 * paso 2 — y revoca TODAS las sesiones activas de esa persona (si
 * alguien más tenía acceso con la contraseña vieja, se cierra solo).
 */
router.post('/restablecer-password', async (req, res) => {
  const { token_reset, nueva_password } = req.body;
  if (!token_reset || !nueva_password || nueva_password.length < 8) {
    return res.status(400).json({ ok: false, error: 'La contraseña nueva debe tener al menos 8 caracteres' });
  }
  const problemaPassword = problemaDeContrasena(nueva_password);
  if (problemaPassword) return res.status(400).json({ ok: false, error: problemaPassword });

  let payload;
  try {
    payload = verificarTokenTemporal(token_reset, 'reset_password');
  } catch (e) {
    return res.status(401).json({ ok: false, error: 'Sesión de recuperación expirada, empieza de nuevo' });
  }

  // 🔒 Mismo nivel de cifrado (12) que en el resto del sistema — antes aquí era 10.
  const hash = await bcrypt.hash(nueva_password, 12);
  await query('UPDATE usuarios SET password_hash=$1 WHERE id=$2', [hash, payload.sub]);
  // Cerrar todas las sesiones activas — la contraseña vieja ya no
  // debe servir para nada, en ningún dispositivo.
  await query('UPDATE refresh_tokens SET revocado_en=now() WHERE usuario_id=$1 AND revocado_en IS NULL', [payload.sub]);
  olvidarEstadoUsuario(payload.sub);
  const quien = await query('SELECT campana_id FROM usuarios WHERE id=$1', [payload.sub]);
  registrarAcceso(quien.rows[0]?.campana_id, payload.sub, 'password_cambiada', req);

  res.json({ ok: true, mensaje: 'Contraseña actualizada. Ya puedes iniciar sesión con tu contraseña nueva.' });
});

router.post('/registrar-con-codigo', async (req, res) => {
  const parseado = esquemaRegistroPromotor.safeParse(req.body);
  if (!parseado.success) {
    return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  }
  const datos = parseado.data;

  try {
    const codigoRow = await query(
      `SELECT * FROM codigos_invitacion
       WHERE codigo = $1 AND activo = true
         AND (expira_en IS NULL OR expira_en > now())
         AND usos_actuales < usos_maximos`,
      [datos.codigo]
    );

    if (codigoRow.rows.length === 0) {
      return res.status(400).json({ ok: false, error: 'Código de invitación inválido, expirado o ya usado' });
    }
    const invitacion = codigoRow.rows[0];

    // 🔒 Se revisa que quien creó el código TENGA HOY un rango mayor al
    // que regala — esto invalida cualquier código de "subir de rango"
    // que alguien haya generado antes de este arreglo.
    const creador = await query('SELECT rol, puesto, activo FROM usuarios WHERE id=$1 AND campana_id=$2', [invitacion.creado_por, invitacion.campana_id]);
    if (!creador.rows[0] || creador.rows[0].activo === false || !puedeAsignarRol(creador.rows[0], invitacion.rol_asignado)) {
      return res.status(400).json({ ok: false, error: 'Este código de invitación ya no es válido. Pide uno nuevo a tu coordinador.' });
    }

    // 🔒 Un correo = una cuenta por campaña. Antes alguien podía
    // registrarse con el correo del candidato y confundir su acceso.
    const correoExistente = await query('SELECT 1 FROM usuarios WHERE campana_id=$1 AND lower(email)=lower($2)', [invitacion.campana_id, datos.email]);
    if (correoExistente.rows[0]) {
      return res.status(409).json({ ok: false, error: 'Ese correo ya tiene una cuenta en esta campaña. Si olvidaste tu contraseña, usa "¿Olvidaste tu contraseña?".' });
    }

    // 🔒 Se "aparta" el uso del código de forma atómica ANTES de crear
    // la cuenta — antes, dos registros al mismo tiempo podían usar un
    // código de un solo uso dos veces.
    const apartado = await query(
      `UPDATE codigos_invitacion SET usos_actuales = usos_actuales + 1
       WHERE id = $1 AND usos_actuales < usos_maximos RETURNING id`,
      [invitacion.id]
    );
    if (!apartado.rows[0]) {
      return res.status(400).json({ ok: false, error: 'Código de invitación inválido, expirado o ya usado' });
    }

    const passwordHash = await bcrypt.hash(datos.password, 12);
    let nuevoUsuario;
    try {
      nuevoUsuario = await query(
        `INSERT INTO usuarios (campana_id, nombre, email, telefono, password_hash, rol, parent_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, nombre, rol`,
        [invitacion.campana_id, datos.nombre, datos.email, datos.telefono || null,
         passwordHash, invitacion.rol_asignado, invitacion.creado_por]
      );
    } catch (e) {
      // Si falló crear la cuenta, se devuelve el uso del código.
      await query('UPDATE codigos_invitacion SET usos_actuales = usos_actuales - 1 WHERE id = $1', [invitacion.id]).catch(() => {});
      throw e;
    }

    const campanaDatos = await query('SELECT estado_id FROM campanas WHERE id=$1', [invitacion.campana_id]);

    const token = generarToken({
      id: nuevoUsuario.rows[0].id,
      campana_id: invitacion.campana_id,
      rol: invitacion.rol_asignado,
      nombre: datos.nombre,
      estado_id: campanaDatos.rows[0]?.estado_id,
    });

    const refreshToken = await generarRefreshToken(nuevoUsuario.rows[0].id);
    res.status(201).json({
      ok: true, token, refresh_token: refreshToken,
      // CRÍTICO: sin esto, el frontend no tiene el id real de la
      // persona — cualquier función que dependa de saber quién eres
      // (el chat armando conversaciones directas, por ejemplo) se
      // rompe silenciosamente. Este bug exacto causaba "canal
      // inválido" al platicar con un promotor recién registrado así.
      usuario: { id: nuevoUsuario.rows[0].id, nombre: datos.nombre, rol: invitacion.rol_asignado },
      mensaje: '¡Bienvenido al equipo! Tu cuenta fue creada.',
    });
  } catch (e) {
    console.error('Error registrando con código:', e);
    res.status(500).json({ ok: false, error: 'Error interno' });
  }
});

/**
 * GET /api/auth/mi-campana
 * El territorio y tipo de elección REALES de la campaña del usuario
 * logueado — antes el mapa traía un municipio fijo en el código sin
 * importar la campaña de quién entrara, esto lo corrige.
 *
 * 🆕 NUEVO — ahora también manda "territorio_nombre": el nombre REAL
 * y legible del territorio (ej. "Tlaxcala", "Distrito Local 5"), no
 * solo el número/clave que ya traía "territorio_id". Esto es lo que
 * necesita la franja superior (AppShell.jsx) para mostrar "Campaña
 * Electoral de Tlaxcala" junto al logo de VotoTech, en vez de tener
 * que adivinar o mostrar solo un número sin contexto.
 */
router.get('/mi-campana', requiereAuth, async (req, res) => {
  await asegurarColumnasEstrategia();
  const resultado = await query(
    `SELECT nombre_candidato, partido, tipo_eleccion, territorio_tipo, territorio_id, fecha_eleccion, fecha_vencimiento, es_demo, estado_id,
            meta_votos, coalicion, coalicion_rival, participacion_esperada, colchon_pct
     FROM campanas WHERE id=$1`,
    [req.usuario.campana_id]
  );
  if (!resultado.rows[0]) return res.status(404).json({ ok: false, error: 'Campaña no encontrada' });
  const campana = resultado.rows[0];

  let territorioNombre = null;
  if (campana.territorio_tipo === 'municipio' && campana.territorio_id) {
    const m = await query('SELECT nombre FROM municipios WHERE estado_id=$1 AND clave_ine=$2', [campana.estado_id, campana.territorio_id]);
    territorioNombre = m.rows[0]?.nombre || null;
  } else if (campana.territorio_tipo === 'distrito_local' && campana.territorio_id) {
    territorioNombre = `Distrito Local ${campana.territorio_id}`;
  } else if (campana.territorio_tipo === 'distrito_federal' && campana.territorio_id) {
    territorioNombre = `Distrito Federal ${campana.territorio_id}`;
  }

  res.json({ ok: true, data: { ...campana, territorio_nombre: territorioNombre } });
});

/**
 * 🆕 PATCH /api/auth/mi-campana
 * NUEVO — antes NO existía ninguna forma de cambiar la meta de votos
 * ni la fecha de elección desde la app; había que pedir que alguien
 * lo cambiara directo en la base de datos. Ahora el propio candidato
 * o jefe de campaña lo puede hacer desde Administración →
 * Configuración (ver ConfiguracionCampana.jsx), sin depender de
 * soporte técnico.
 *
 * Solo 'candidato' y 'jefe_campana' pueden tocar esto — es
 * configuración de toda la campaña, no algo que un coordinador o
 * promotor deba poder cambiar.
 */
const esquemaActualizarCampana = z.object({
  // La meta de votos alimenta directamente el medidor "Avance hacia
  // la meta electoral" del Dashboard y el cálculo de ritmo diario
  // necesario en Priorización.
  meta_votos: z.number({ invalid_type_error: 'La meta de votos debe ser un número' }).int().positive().max(50000000).optional(),
  fecha_eleccion: z.string().optional(),
  // 🆕 Estrategia (número para ganar):
  // coalicion — partidos que postulan al candidato además del principal.
  coalicion: z.array(z.string().regex(/^[a-z_]{2,20}$/, 'Partido inválido')).max(12).optional(),
  // coalicion_rival — partidos que postulan al rival principal (vacío = el más votado de fuera).
  coalicion_rival: z.array(z.string().regex(/^[a-z_]{2,20}$/, 'Partido inválido')).max(12).optional(),
  // participacion_esperada — % de la lista nominal que se espera que vote (null = igual que la referencia).
  participacion_esperada: z.number().min(5, 'La participación esperada debe estar entre 5 y 95').max(95, 'La participación esperada debe estar entre 5 y 95').nullable().optional(),
  // colchon_pct — ventaja de seguridad sobre el rival.
  colchon_pct: z.number().min(0).max(50, 'El colchón no puede pasar de 50%').nullable().optional(),
});

router.patch('/mi-campana', requiereAuth, requiereRol('candidato', 'jefe_campana'), async (req, res) => {
  const parseado = esquemaActualizarCampana.safeParse(req.body);
  if (!parseado.success) {
    return res.status(400).json({ ok: false, error: parseado.error.errors[0].message });
  }
  const datos = parseado.data;
  if (Object.keys(datos).length === 0) {
    return res.status(400).json({ ok: false, error: 'No se mandó ningún dato para actualizar' });
  }

  const columnas = [];
  const valores = [];
  let i = 1;
  if (datos.meta_votos !== undefined) { columnas.push(`meta_votos=$${i++}`); valores.push(datos.meta_votos); }
  if (datos.fecha_eleccion !== undefined) { columnas.push(`fecha_eleccion=$${i++}`); valores.push(datos.fecha_eleccion || null); }
  if (datos.coalicion !== undefined) { columnas.push(`coalicion=$${i++}::text[]`); valores.push([...new Set(datos.coalicion)]); }
  if (datos.coalicion_rival !== undefined) { columnas.push(`coalicion_rival=$${i++}::text[]`); valores.push([...new Set(datos.coalicion_rival)]); }
  if (datos.participacion_esperada !== undefined) { columnas.push(`participacion_esperada=$${i++}`); valores.push(datos.participacion_esperada); }
  if (datos.colchon_pct !== undefined) { columnas.push(`colchon_pct=$${i++}`); valores.push(datos.colchon_pct); }
  valores.push(req.usuario.campana_id);
  await asegurarColumnasEstrategia();

  const resultado = await query(
    `UPDATE campanas SET ${columnas.join(', ')} WHERE id=$${i} RETURNING meta_votos, fecha_eleccion, coalicion, coalicion_rival, participacion_esperada, colchon_pct`,
    valores
  );
  res.json({ ok: true, data: resultado.rows[0], mensaje: '✅ Configuración de la campaña actualizada' });
});

/**
 * 🆕 GET /api/auth/privacidad-credencial
 * Dice si la campaña tiene encendidas las dos funciones que tocan la
 * credencial para votar. Lo puede leer cualquier usuario de la campaña
 * (la pantalla de Promovidos lo usa para mostrar u ocultar el botón).
 */
router.get('/privacidad-credencial', requiereAuth, async (req, res) => {
  res.json({ ok: true, data: await leerPrivacidadCredencial(req.usuario.campana_id) });
});

/**
 * 🆕 PATCH /api/auth/privacidad-credencial
 * Enciende o apaga esas funciones. Solo candidato o jefe de campaña.
 * Para ENCENDER cualquiera hay que mandar acepto_responsabilidad=true:
 * la campaña reconoce que es la responsable de esos datos.
 */
const esquemaPrivacidadCredencial = z.object({
  foto_credencial_afiliacion: z.boolean().optional(),
  lectura_credencial_ia: z.boolean().optional(),
  acepto_responsabilidad: z.boolean().optional(),
});
router.patch('/privacidad-credencial', requiereAuth, requiereRol('candidato', 'jefe_campana'), async (req, res) => {
  const parseado = esquemaPrivacidadCredencial.safeParse(req.body);
  if (!parseado.success) return res.status(400).json({ ok: false, error: 'Datos inválidos' });
  const d = parseado.data;
  const enciendeAlgo = d.foto_credencial_afiliacion === true || d.lectura_credencial_ia === true;
  if (enciendeAlgo && d.acepto_responsabilidad !== true) {
    return res.status(400).json({ ok: false, error: 'Para encender esta función debes aceptar que tu campaña es la responsable de esos datos.' });
  }
  try {
    const data = await guardarPrivacidadCredencial(req.usuario.campana_id, req.usuario.sub, d);
    registrarAcceso(req.usuario.campana_id, req.usuario.sub, 'cambio_privacidad_credencial', req);
    res.json({ ok: true, data, mensaje: '✅ Privacidad de credencial actualizada' });
  } catch (e) {
    console.error('Error guardando privacidad de credencial:', e);
    res.status(500).json({ ok: false, error: 'No se pudo guardar el cambio. Intenta de nuevo.' });
  }
});

/**
 * 🆕 GET /api/auth/purga-ciudadanos
 * Cuántos ciudadanos y fotos se borrarían. Solo el candidato.
 */
router.get('/purga-ciudadanos', requiereAuth, requiereRol('candidato'), async (req, res) => {
  try {
    res.json({ ok: true, data: await resumenPurga(req.usuario.campana_id) });
  } catch (e) {
    console.error('Error en resumen de purga:', e);
    res.status(500).json({ ok: false, error: 'No se pudo calcular el resumen' });
  }
});

/**
 * 🆕 POST /api/auth/purga-ciudadanos
 * Borra a TODOS los ciudadanos de la campaña (al terminar la elección).
 * No se puede deshacer. Solo el candidato, con su contraseña y
 * escribiendo la palabra BORRAR.
 */
const limitePurga = rateLimit({ windowMs: 60 * 60 * 1000, max: 5, standardHeaders: true, legacyHeaders: false,
  message: { ok: false, error: 'Demasiados intentos. Espera una hora e intenta de nuevo.' } });
router.post('/purga-ciudadanos', requiereAuth, requiereRol('candidato'), limitePurga, async (req, res) => {
  const { password, confirmacion } = req.body || {};
  if (String(confirmacion || '').trim().toUpperCase() !== 'BORRAR') {
    return res.status(400).json({ ok: false, error: 'Para confirmar, escribe la palabra BORRAR.' });
  }
  try {
    const actualRes = await query('SELECT password_hash FROM usuarios WHERE id=$1 AND campana_id=$2', [req.usuario.sub, req.usuario.campana_id]);
    const correcta = await bcrypt.compare(String(password || ''), actualRes.rows[0]?.password_hash || HASH_FALSO);
    if (!correcta) {
      registrarAcceso(req.usuario.campana_id, req.usuario.sub, 'purga_password_fallida', req);
      return res.status(403).json({ ok: false, error: 'La contraseña no es correcta. No se borró nada.' });
    }
    const data = await purgarCiudadanos({ campanaId: req.usuario.campana_id, usuario: req.usuario, ip: req.ip });
    registrarAcceso(req.usuario.campana_id, req.usuario.sub, 'purga_ciudadanos', req);
    res.json({
      ok: true, data,
      mensaje: data.fotos_con_error > 0
        ? `Se borraron ${data.ciudadanos_borrados} ciudadanos, pero ${data.fotos_con_error} fotos de credencial no se pudieron borrar. Avisa a soporte.`
        : `✅ Se borraron ${data.ciudadanos_borrados} ciudadanos y ${data.fotos_borradas} fotos de credencial.`,
    });
  } catch (e) {
    console.error('Error en purga de ciudadanos:', e);
    res.status(500).json({ ok: false, error: 'No se pudo completar el borrado. Intenta de nuevo; lo que ya se borró no regresa.' });
  }
});

/**
 * POST /api/auth/refrescar
 * Cambia un refresh token vigente por un token de acceso NUEVO
 * (30 min) + un refresh token NUEVO (rotación) — así la sesión se
 * mantiene viva sin que la persona tenga que volver a poner su
 * contraseña cada 30 minutos, pero cada token de acceso individual
 * dura poco si alguien lo llegara a robar.
 */
router.post('/refrescar', async (req, res) => {
  const { refresh_token } = req.body;
  if (!refresh_token) return res.status(400).json({ ok: false, error: 'Falta el refresh token' });

  const resultado = await validarYRotarRefreshToken(refresh_token);
  if (!resultado) {
    return res.status(401).json({ ok: false, error: 'Sesión expirada o inválida, inicia sesión de nuevo' });
  }

  const nuevoToken = generarToken(resultado.usuario);
  res.json({ ok: true, token: nuevoToken, refresh_token: resultado.refresh_token });
});

/**
 * POST /api/auth/cerrar-sesion
 * Revoca el refresh token actual — a partir de aquí ya no se puede
 * usar para renovar, aunque todavía no haya expirado por sí solo.
 */
router.post('/cerrar-sesion', async (req, res) => {
  const { refresh_token } = req.body;
  if (refresh_token) await revocarRefreshToken(refresh_token);
  res.json({ ok: true });
});

const TIPO_ELECCION_LABEL = {
  ayuntamiento: 'Presidente Municipal', pres_comunidad: 'Presidente de Comunidad',
  dip_local: 'Diputado Local', dip_federal: 'Diputado Federal', gobernador: 'Gobernador', senador: 'Senador', judicial: 'Cargo judicial',
};

/**
 * GET /api/auth/mi-contrato-pdf
 * Genera el Contrato de Prestación de Servicios personalizado con
 * los datos reales de la campaña — mismo texto base que el borrador
 * revisado (Cláusulas Primera a Décima Primera), con los datos del
 * candidato y la fecha de aceptación ya insertados donde antes había
 * llaves {{...}}.
 *
 * AVISO: esto es un borrador generado automáticamente, no un
 * documento legal validado por un abogado — se le recuerda al
 * usuario en la propia pantalla, no solo aquí.
 */
router.get('/mi-contrato-pdf', requiereAuth, async (req, res) => {
  const campanaRes = await query(
    'SELECT nombre_candidato, tipo_eleccion, fecha_eleccion, terminos_aceptados_en FROM campanas WHERE id=$1',
    [req.usuario.campana_id]
  );
  const c = campanaRes.rows[0];
  if (!c) return res.status(404).json({ ok: false, error: 'Campaña no encontrada' });

  const firmaRes = await query(
    `SELECT * FROM firmas_electronicas WHERE campana_id=$1 AND tipo_documento='contrato_prestacion_servicios' ORDER BY creado_en DESC LIMIT 1`,
    [req.usuario.campana_id]
  );
  const firma = firmaRes.rows[0];

  const doc = new PDFDocument({ margin: 55 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename=contrato_vototech.pdf');
  doc.pipe(res);

  // 🆕 Quien firmó la versión vigente recibe el contrato vigente completo.
  // Quien firmó una versión anterior sigue recibiendo el texto que firmó
  // (el código de abajo), porque ese es el contrato que aceptó.
  if (firma?.version_documento === VERSION_CONTRATO) {
    escribirContrato(doc, { campana: c, firma, etiquetaCargo: TIPO_ELECCION_LABEL[c.tipo_eleccion] || c.tipo_eleccion });
    doc.end();
    return;
  }

  const titulo = (t) => { doc.moveDown(0.8); doc.fontSize(11).fillColor('#1e1b4b').font('Helvetica-Bold').text(t); doc.moveDown(0.2); doc.fontSize(9.5).fillColor('#334155').font('Helvetica'); };
  const parrafo = (t) => { doc.text(t, { align: 'justify' }); doc.moveDown(0.4); };
  const bullet = (t) => { doc.text(`•  ${t}`, { align: 'justify', indent: 10 }); doc.moveDown(0.2); };

  doc.fontSize(16).fillColor('#1e1b4b').font('Helvetica-Bold').text('CONTRATO DE PRESTACIÓN DE SERVICIOS', { align: 'center' });
  doc.fontSize(11).fillColor('#64748b').font('Helvetica').text('PLATAFORMA TECNOLÓGICA VOTOTECH', { align: 'center' });
  doc.moveDown(1);

  doc.fontSize(9.5).fillColor('#334155');
  parrafo(`Contrato de prestación de servicios que celebran, por una parte VotoTech (en adelante "EL PRESTADOR"), y por la otra ${c.nombre_candidato}, en su calidad de candidato a ${TIPO_ELECCION_LABEL[c.tipo_eleccion] || c.tipo_eleccion} (en adelante "EL CLIENTE"), al tenor de las siguientes declaraciones y cláusulas:`);

  titulo('DECLARACIONES');
  parrafo('I. EL PRESTADOR declara ser una plataforma tecnológica de gestión de campañas electorales, con capacidad técnica para prestar el servicio objeto de este contrato.');
  parrafo(`II. EL CLIENTE declara ser candidato o representante legalmente facultado de la campaña "${c.nombre_candidato}", para el proceso de ${TIPO_ELECCION_LABEL[c.tipo_eleccion] || c.tipo_eleccion}${c.fecha_eleccion ? `, con fecha de jornada electoral ${new Date(c.fecha_eleccion).toLocaleDateString('es-MX')}` : ''}, y contar con capacidad legal para obligarse en los términos de este contrato.`);
  parrafo('III. Ambas partes declaran conocer y sujetarse a la Ley General de Instituciones y Procedimientos Electorales, la legislación electoral local aplicable, y la Ley Federal de Protección de Datos Personales en Posesión de los Particulares.');
  parrafo('IV. EL CLIENTE declara contar con los medios electrónicos necesarios para suscribir este contrato mediante firma electrónica, y acepta expresamente su uso conforme a la Cláusula Décima Segunda.');

  titulo('CLÁUSULAS');
  titulo('PRIMERA. OBJETO.');
  parrafo('EL PRESTADOR otorga a EL CLIENTE una licencia de uso, no exclusiva e intransferible, de la plataforma VotoTech, conforme al plan contratado, para su uso exclusivo en la operación interna de la campaña señalada en las Declaraciones.');

  titulo('SEGUNDA. VIGENCIA Y RENOVACIÓN.');
  parrafo('El presente contrato tendrá vigencia conforme al plan y periodo de suscripción contratado por EL CLIENTE. Al vencimiento, se renovará automáticamente por periodos iguales, salvo que EL CLIENTE notifique por escrito su intención de no renovar con al menos 15 días naturales de anticipación. EL PRESTADOR podrá ajustar la contraprestación para periodos de renovación, avisando con la misma anticipación.');

  titulo('TERCERA. CONTRAPRESTACIÓN Y MORA.');
  parrafo('EL CLIENTE se obliga a cubrir la contraprestación correspondiente al plan contratado. La falta de pago oportuno faculta a EL PRESTADOR a suspender el acceso al servicio sin responsabilidad alguna, sin liberar a EL CLIENTE de su obligación de pago. Los pagos no cubiertos a tiempo generarán un interés moratorio del 2% mensual sobre el saldo insoluto.');

  titulo('CUARTA. OBLIGACIONES DE EL CLIENTE.');
  parrafo('EL CLIENTE se obliga expresamente a:');
  bullet('Utilizar la plataforma exclusivamente para fines lícitos de organización interna de campaña, conforme a la legislación electoral aplicable.');
  bullet('No importar, cargar ni distribuir el padrón electoral oficial del INE dentro de la plataforma.');
  bullet('No utilizar la plataforma para actos de compra o coacción del voto, ni para verificar o inferir por quién votó cualquier persona.');
  bullet('Contar con su propio Aviso de Privacidad frente a los ciudadanos cuyos datos capture, y obtener el consentimiento correspondiente conforme a la LFPDPPP.');
  bullet('Cumplir con sus propias obligaciones de fiscalización, registro de gastos, y reporte ante el INE/OPLE.');
  bullet('Ser el único responsable del uso que su equipo de campaña dé a la plataforma.');
  bullet('No realizar ingeniería inversa, copiar ni utilizar la metodología o funcionalidades de la plataforma para desarrollar un producto competidor.');
  bullet('No divulgar a terceros ajenos a su campaña las credenciales de acceso ni la documentación técnica de la plataforma.');

  titulo('QUINTA. INDEMNIZACIÓN.');
  parrafo('EL CLIENTE se obliga a sacar en paz y a salvo a EL PRESTADOR, y a indemnizarlo por cualquier daño, sanción o reclamación de terceros que se origine del uso que EL CLIENTE o su equipo den a la plataforma en contravención a este contrato o a la ley.');

  doc.addPage();
  doc.fontSize(9.5).fillColor('#334155');
  titulo('SEXTA. LIMITACIÓN DE RESPONSABILIDAD.');
  parrafo('EL PRESTADOR no será responsable, en ningún caso, por:');
  bullet('El uso indebido, ilícito o contrario a la legislación electoral que EL CLIENTE o su equipo den a la plataforma.');
  bullet('Interrupciones del servicio derivadas de fallas de proveedores de infraestructura tecnológica ajenos a EL PRESTADOR.');
  bullet('Decisiones estratégicas o de campaña tomadas con base en la información, reportes o proyecciones estadísticas generadas por la plataforma, las cuales constituyen estimaciones y no garantías de resultado.');
  bullet('Pérdida, alteración o divulgación de información derivada de negligencia de EL CLIENTE en el resguardo de sus credenciales de acceso.');
  bullet('Sanciones, multas o procedimientos derivados de infracciones a la legislación electoral cometidas por EL CLIENTE en el uso de la plataforma.');
  bullet('Daños indirectos, incidentales, especiales, punitivos o consecuentes de cualquier naturaleza.');
  parrafo('La responsabilidad total y máxima de EL PRESTADOR no excederá el monto efectivamente pagado por EL CLIENTE durante los tres meses previos al hecho que la origine.');

  titulo('SÉPTIMA. CAPACIDAD TÉCNICA Y DISPONIBILIDAD.');
  parrafo('EL PRESTADOR hará su mejor esfuerzo técnico para mantener el servicio disponible, sin garantizar disponibilidad ininterrumpida. EL CLIENTE reconoce que la plataforma opera bajo límites técnicos razonables de uso concurrente conforme al plan contratado.');

  titulo('OCTAVA. PROTECCIÓN DE DATOS Y CONFIDENCIALIDAD.');
  parrafo('EL PRESTADOR actuará como Encargado del tratamiento de los datos personales que EL CLIENTE capture en la plataforma, conforme a la LFPDPPP, siendo EL CLIENTE el Responsable de dichos datos frente a los titulares. EL CLIENTE se obliga a no realizar manifestaciones públicas denigrantes o difamatorias respecto de EL PRESTADOR o la plataforma.');

  titulo('NOVENA. PROPIEDAD DE LA INFORMACIÓN Y MEJORAS.');
  parrafo('EL CLIENTE conserva la propiedad de los datos que captura en la plataforma. EL PRESTADOR conserva la propiedad del software, código, diseño y marca VotoTech. Cualquier sugerencia de EL CLIENTE podrá incorporarse libremente a la plataforma, sin regalía ni compensación.');

  titulo('DÉCIMA. CASO FORTUITO O FUERZA MAYOR.');
  parrafo('Ninguna de las partes será responsable por incumplimientos derivados de caso fortuito o fuerza mayor.');

  titulo('DÉCIMA PRIMERA. TERMINACIÓN.');
  parrafo('EL PRESTADOR podrá dar por terminado este contrato de forma inmediata en caso de incumplimiento de EL CLIENTE, o por falta de pago. En caso de terminación anticipada por causa imputable a EL CLIENTE, o cancelación voluntaria antes de concluir el periodo contratado, no procederá devolución alguna.');

  titulo('DÉCIMA SEGUNDA. FIRMA ELECTRÓNICA.');
  parrafo('Las partes reconocen que este contrato se suscribe mediante firma electrónica simple, conforme a los artículos 89 a 114 del Código de Comercio, con la misma validez que la firma autógrafa para este contrato en particular. Esta firma no sustituye la e.firma del SAT ni ningún instrumento que la ley exija de forma específica para otros actos.');

  titulo('DÉCIMA TERCERA. JURISDICCIÓN.');
  parrafo('Para la interpretación y cumplimiento de este contrato, las partes se someten a las leyes federales de los Estados Unidos Mexicanos, renunciando a cualquier otro fuero que pudiera corresponderles.');

  // 🆕 Evidencia real de la firma electrónica — antes solo se mostraba
  // la fecha de aceptación de términos; ahora se muestra la evidencia
  // completa (folio, huella, IP) que respalda la firma de este
  // contrato en particular.
  doc.moveDown(1);
  doc.rect(doc.x, doc.y, 485, firma ? 100 : 40).fillAndStroke('#f0fdf4', '#86efac');
  doc.fillColor('#14532d').font('Helvetica-Bold').fontSize(10).text('  EVIDENCIA DE FIRMA ELECTRÓNICA', doc.x + 8, doc.y - (firma ? 96 : 36));
  if (firma) {
    doc.font('Helvetica').fontSize(8.5).fillColor('#166534');
    doc.text(`  Firmado por: ${firma.nombre_firmante}`, doc.x + 8);
    doc.text(`  Fecha y hora: ${new Date(firma.creado_en).toLocaleString('es-MX')}`, doc.x + 8);
    doc.text(`  Folio: ${firma.folio}`, doc.x + 8);
    doc.text(`  Huella digital (SHA-256): ${firma.hash_firma}`, doc.x + 8, doc.y, { width: 470 });
    doc.text(`  Dirección IP registrada: ${firma.ip}`, doc.x + 8);
  } else {
    doc.font('Helvetica').fontSize(8.5).fillColor('#166534').text('  No se encontró un registro de firma electrónica para esta campaña.', doc.x + 8);
  }
  doc.moveDown(2);
  doc.fontSize(8).fillColor('#94a3b8').font('Helvetica').text('Este documento es un borrador generado automáticamente y no sustituye la revisión de un abogado. Para uso formal, se recomienda validación legal previa.', { align: 'center' });

  doc.end();
});

export default router;
