import 'dotenv/config';
import 'express-async-errors';
import * as Sentry from '@sentry/node';
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import path from 'path';
import { fileURLToPath } from 'url';
import { setIo } from './io.js';
import { query } from './db/pool.js';
import { requiereAuth, requiereRol, verificarTokenSesion, estadoVivo } from './middleware/auth.js';
import { limpiarCacheAlcance } from './lib/alcance.js';
import { isIP } from 'node:net';
import { limiteIA, RUTAS_IA } from './lib/limiteIA.js';
import { asegurarEsquema } from './lib/asegurarEsquema.js';
import { enlacesTemporales, hacerPrivadas } from './lib/archivosPrivados.js';
import { ROLES_COORDINACION } from './lib/pertenencia.js';
import { requiereModulo, requiereModuloMarketing } from './middleware/permisos.js';
import { correrSeed, cargarHistorico2021 } from '../seed.js';

import authRoutes from './routes/auth.js';
import geoRoutes from './routes/geo.js';
import resultadosRoutes from './routes/resultados.js';
import promovidosRoutes from './routes/promovidos.js';
import controlPromovidosRoutes from './routes/control-promovidos.js';
import respaldosRoutes from './routes/respaldos.js';
import priorizacionRoutes from './routes/priorizacion.js';
import estructuraRoutes from './routes/estructura.js';
import reportesRoutes from './routes/reportes.js';
import centroDecisionesRoutes from './routes/centro-decisiones.js';
import agendaRoutes from './routes/agenda.js';
import codigosRoutes from './routes/codigos.js';
import diaEleccionRoutes from './routes/dia-eleccion.js';
import incidenciasRoutes from './routes/incidencias.js';
// 🆕 Bitácora Diaria (Etapa 1 del rediseño) — registro cronológico de
// la jornada, vive como pestaña dentro de "Movilización y Operación"
// en el frontend, junto a Incidencias.
import bitacoraRoutes from './routes/bitacora.js';
import finanzasRoutes from './routes/finanzas.js';
import iaRoutes from './routes/ia.js';
import whatsappRoutes from './routes/whatsapp.js';
import casasRoutes from './routes/casas.js';
import fotosRoutes from './routes/fotos.js';
import exportarRoutes from './routes/exportar.js';
import activosRoutes from './routes/activos.js';
import zonasRoutes from './routes/zonas.js';
import dashboardRoutes from './routes/dashboard.js';
import promovidosAnaliticaRoutes from './routes/promovidos-analitica.js';
import publicoRoutes from './routes/publico.js';
import marketingRoutes from './routes/marketing.js';
import encuestasRoutes from './routes/encuestas.js';
import juridicoRoutes from './routes/juridico.js';
import chatRoutes from './routes/chat.js';
import pushRoutes, { enviarPush } from './routes/push.js';
import { respaldarTodasLasCampanas } from './lib/respaldoAutomatico.js';
import { revisarAlertasSeguridad } from './lib/alertasSeguridad.js';
import inteligenciaRoutes from './routes/inteligencia.js';
import documentosRoutes from './routes/documentos.js';
import adminRoutes from './routes/admin.js';
import blogRoutes from './routes/blog.js';
import caminatasRoutes from './routes/caminatas.js';
import logisticaRoutes from './routes/logistica.js';
import callesRoutes from './routes/calles.js';
import seccionesRoutes from './routes/secciones.js';
import documentosPersonaRoutes from './routes/documentos-persona.js';
import auditoriaRoutes from './routes/auditoria.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 4000;

// 🆕 Sentry — captura errores reales de producción, con contexto
// (qué ruta, qué usuario, qué pasó) en vez de enterarte por un
// reporte tardío de un candidato. Si no hay SENTRY_DSN configurado
// (por ejemplo, en desarrollo local), simplemente no hace nada — no
// rompe el servidor por no tener la variable.
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || 'production',
    tracesSampleRate: 0.1, // 10% de las peticiones, para no gastar cuota de más
  });
  console.log('✅ Sentry activado');
} else {
  console.log('ℹ️ SENTRY_DSN no configurado — Sentry desactivado (normal en desarrollo local)');
}

// 🔒 CRÍTICO PARA RENDER — el servidor vive detrás del "proxy" de
// Render. Sin esta línea, Express veía TODAS las peticiones como si
// vinieran de la misma IP (la del proxy), así que los límites de
// intentos se compartían entre todos los usuarios del país: 10 intentos
// fallidos de login de cualquier persona bloqueaban el acceso a todo
// el mundo por 15 minutos. Con esto, cada persona cuenta por su propia IP.
app.set('trust proxy', 1);
// 🔒 IP REAL DE CADA PERSONA — entre el celular y este servidor hay más de
// un intermediario (Cloudflare y el proxy de Render), así que "1 salto"
// devolvía una IP interna 10.x compartida por todo el país. Cloudflare,
// que está delante de todo lo que publica Render, escribe la IP verdadera
// en cf-connecting-ip y reemplaza lo que el visitante intente mandar ahí.
// Solo se confía en ese dato dentro de Render (RENDER lo pone Render).
if (process.env.RENDER) {
  app.use((req, res, next) => {
    const ipReal = String(req.headers['cf-connecting-ip'] || '').trim();
    if (isIP(ipReal)) Object.defineProperty(req, 'ip', { value: ipReal, configurable: true });
    next();
  });
}

app.use(helmet());

// 🆕 VELOCIDAD — las respuestas se mandan comprimidas (un mapa o una
// lista larga viaja 4 a 5 veces más ligera). Clave con internet lento.
// No se comprime lo que ya viene comprimido (fotos, PDF) ni lo muy chico.
app.use(compression({ threshold: 1024 }));

function origenPermitido(origin) {
  return (
    origin.endsWith('.vototech.mx') ||
    origin.endsWith('.vototech.com.mx') ||
    origin === 'https://vototech.com.mx' ||
    // 🔒 Antes se aceptaba CUALQUIER sitio en vercel.app (cualquiera puede
    // publicar uno gratis). Ahora solo los de este proyecto: vototech-v2.
    /^https:\/\/vototech-v2(-[a-z0-9-]+)?\.vercel\.app$/.test(origin) ||
    origin === 'http://localhost:5173' ||
    !!process.env.DOMINIOS_PERMITIDOS?.split(',').includes(origin)
  );
}

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    // Un sitio no permitido simplemente no recibe permiso del navegador
    // (antes provocaba un error 500 en el servidor).
    callback(null, origenPermitido(origin));
  },
}));

app.use(express.json({ limit: '2mb' }));
app.use('/api', enlacesTemporales); // 🔒 archivos con enlace que caduca

const MENSAJE_LIMITE = { ok: false, error: 'Demasiadas peticiones, intenta de nuevo en unos minutos' };
const MENSAJE_INTENTOS = { ok: false, error: 'Demasiados intentos. Por seguridad, espera 15 minutos antes de volver a intentar.' };
const QUINCE_MIN = 15 * 60 * 1000;

/**
 * 🔒 Llave "por cuenta" — cuenta los intentos por campaña+correo, sin
 * importar desde cuántas IPs distintas lleguen. Esto es lo que frena a
 * alguien que cambia de IP para seguir adivinando una contraseña o un
 * código de recuperación.
 */
const llavePorCuenta = (req) =>
  `${String(req.body?.subdominio || '').toLowerCase().trim()}|${String(req.body?.email || '').toLowerCase().trim()}`;

// El Día de la Elección tiene su PROPIO límite (más alto, abajo) — antes
// también contaba contra este general, así que la noche de la elección
// las pantallas en vivo se congelaban con "demasiadas peticiones".
const limiteGeneral = rateLimit({ windowMs: QUINCE_MIN, max: 1500, message: MENSAJE_LIMITE, skip: (req) => req.path.startsWith('/dia-eleccion') });
app.use('/api/', limiteGeneral);

const limiteDiaEleccion = rateLimit({ windowMs: QUINCE_MIN, max: 3000, message: MENSAJE_LIMITE });
app.use('/api/dia-eleccion/', limiteDiaEleccion);

// Login — tres candados:
//  1) por IP (60): frena ataques masivos; es holgado porque en campo
//     muchos celulares de la misma compañía telefónica comparten IP.
//  2) por cuenta + IP (10): el candado fino para quien adivina desde un lugar.
//  3) por cuenta (50, solo intentos FALLIDOS): frena a quien rota IPs,
//     pero es lo bastante alto para que un tercero no pueda bloquearle
//     la cuenta al candidato con unos cuantos intentos a propósito.
app.use('/api/auth/login',
  rateLimit({ windowMs: QUINCE_MIN, max: 60, message: MENSAJE_INTENTOS }),
  rateLimit({ windowMs: QUINCE_MIN, max: 10, message: MENSAJE_INTENTOS, keyGenerator: (req) => `${llavePorCuenta(req)}|${req.ip}` }),
  rateLimit({ windowMs: QUINCE_MIN, max: 50, message: MENSAJE_INTENTOS, keyGenerator: llavePorCuenta, skipSuccessfulRequests: true }),
);

// Recuperar contraseña — antes NO tenía límite propio: se podían probar
// ~1,400 códigos cada 15 minutos. Ahora: 5 intentos por cuenta.
app.use('/api/auth/olvide-password',
  rateLimit({ windowMs: QUINCE_MIN, max: 10, message: MENSAJE_INTENTOS }),
  rateLimit({ windowMs: QUINCE_MIN, max: 3, message: MENSAJE_INTENTOS, keyGenerator: llavePorCuenta }),
);
app.use('/api/auth/verificar-codigo-recuperacion',
  rateLimit({ windowMs: QUINCE_MIN, max: 20, message: MENSAJE_INTENTOS }),
  rateLimit({ windowMs: QUINCE_MIN, max: 5, message: MENSAJE_INTENTOS, keyGenerator: llavePorCuenta }),
);

// Código de 2FA — 5 intentos por cada sesión de verificación (el
// token temporal de 5 min), más un tope por IP.
app.use('/api/auth/2fa/verificar-login',
  rateLimit({ windowMs: QUINCE_MIN, max: 20, message: MENSAJE_INTENTOS }),
  // 🔒 Se cuenta por PERSONA (no por token): antes, con la contraseña,
  // se podían sacar tokens nuevos y seguir probando códigos sin límite.
  rateLimit({ windowMs: QUINCE_MIN, max: 8, message: MENSAJE_INTENTOS, keyGenerator: (req) => {
    try {
      const cuerpo = String(req.body?.token_pre_auth || '').split('.')[1];
      const sub = JSON.parse(Buffer.from(cuerpo, 'base64url').toString()).sub;
      if (sub) return `2fa|${sub}`;
    } catch { /* token mal formado: se cuenta por texto */ }
    return String(req.body?.token_pre_auth || '').slice(-40);
  } }),
);

// Registro con código de invitación — evita que alguien pruebe códigos
// al azar. Tope holgado (60 por IP) porque en un mitin decenas de
// personas se registran con el MISMO código masivo desde la misma red.
app.use('/api/auth/registrar-con-codigo',
  rateLimit({ windowMs: QUINCE_MIN, max: 60, message: MENSAJE_INTENTOS }),
);
app.use('/api/auth/registrar-campana',
  rateLimit({ windowMs: QUINCE_MIN, max: 10, message: MENSAJE_INTENTOS }),
);

// 🔒 IA de pago: primero se revisa que el rol tenga el módulo que usa
// esa función, y luego el tope de uso (ver lib/limiteIA.js).
app.use('/api/ia/leer-credencial', requiereAuth, requiereModulo('promovidos'));
app.use('/api/ia/leer-acta', requiereAuth, requiereModulo('dia-eleccion'));
app.use('/api/ia/estado', requiereAuth, requiereRol('candidato', 'jefe_campana', 'coord_general'));
app.use(RUTAS_IA, requiereAuth, ...limiteIA);

app.use('/api/auth', authRoutes);
app.use('/api/geo', geoRoutes);
app.use('/api/resultados', resultadosRoutes);
app.use('/api/promovidos', requiereAuth, requiereModulo('promovidos'), promovidosRoutes);
app.use('/api/control-promovidos', requiereAuth, requiereModulo('promovidos'), controlPromovidosRoutes);
app.use('/api/respaldos', respaldosRoutes);
app.use('/api/priorizacion', requiereAuth, requiereModulo('priorizacion'), priorizacionRoutes);
// Cuando cambia el organigrama, territorios o regiones, se recalcula
// al instante qué le toca ver a cada coordinador (lib/alcance.js).
app.use('/api/estructura', (req, res, next) => {
  if (req.method !== 'GET') res.on('finish', limpiarCacheAlcance);
  next();
});
// 📱 Pantalla de inicio del promotor: su propio coordinador y la última
// pieza para compartir. No tiene acceso a esos módulos completos, solo a
// estos dos datos, y siempre dentro de su campaña.
app.get('/api/estructura/mi-coordinador', requiereAuth, async (req, res) => {
  const r = await query(
    `SELECT j.nombre, j.telefono, j.rol FROM usuarios u
     JOIN usuarios j ON j.id = u.parent_id AND j.campana_id = u.campana_id
     WHERE u.id=$1 AND u.campana_id=$2`, [req.usuario.sub, req.usuario.campana_id]);
  res.json({ ok: true, data: r.rows[0] || null });
});
app.get('/api/marketing/piezas/ultima', requiereAuth, async (req, res) => {
  const r = await query('SELECT * FROM piezas_difusion WHERE campana_id=$1 ORDER BY creado_en DESC LIMIT 1', [req.usuario.campana_id]);
  res.json({ ok: true, data: r.rows[0] || null });
});
app.use('/api/estructura', requiereAuth, requiereModulo('estructura'), estructuraRoutes);
app.use('/api/reportes', requiereAuth, requiereModulo('reportes'), reportesRoutes);
app.use('/api/centro-decisiones', requiereAuth, requiereModulo('centro-decisiones'), centroDecisionesRoutes);
app.use('/api/agenda', requiereAuth, requiereModulo('agenda'), agendaRoutes);
app.use('/api/codigos', requiereAuth, requiereModulo('estructura'), codigosRoutes);
app.use('/api/dia-eleccion', requiereAuth, requiereModulo('dia-eleccion'), diaEleccionRoutes);
app.use('/api/incidencias', requiereAuth, requiereModulo('incidencias'), incidenciasRoutes);
// 🆕 Bitácora Diaria — misma llave de acceso que Incidencias (ver
// nota en middleware/permisos.js): es la misma clase de herramienta
// de reporte rápido desde el campo.
app.use('/api/bitacora', requiereAuth, requiereModulo('bitacora'), bitacoraRoutes);
app.use('/api/finanzas', requiereAuth, requiereModulo('finanzas'), finanzasRoutes);
app.use('/api/ia', iaRoutes);
app.use('/api/whatsapp', whatsappRoutes);
app.use('/api/casas', casasRoutes);
app.use('/api/fotos', fotosRoutes);
app.use('/api/exportar', exportarRoutes);
app.use('/api/activos', requiereAuth, requiereModulo('activos'), activosRoutes);
app.use('/api/zonas', zonasRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/promovidos-analitica', requiereAuth, requiereModulo('promovidos'), promovidosAnaliticaRoutes);
app.use('/api/publico', publicoRoutes);
app.use('/api/marketing', requiereAuth, requiereModuloMarketing(), marketingRoutes);
app.use('/api/encuestas', requiereAuth, requiereModulo('promovidos'), encuestasRoutes);
app.use('/api/juridico', requiereAuth, requiereModulo('juridico'), juridicoRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/push', pushRoutes);
app.use('/api/inteligencia', inteligenciaRoutes);
app.use('/api/documentos', requiereAuth, requiereModulo('juridico'), documentosRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/blog', blogRoutes);
// 🆕 Caminatas — se protege sola por dentro (router.use(requiereAuth)
// al inicio del archivo), mismo patrón que /respaldos, /whatsapp, /ia.
app.use('/api/caminatas', caminatasRoutes);
// 🆕 Logística — vehículos, choferes, checklist de eventos. Llave
// propia ('logistica'), no reutiliza la de Agenda — así el acceso
// se puede afinar por separado si algún rol necesita una sin la otra.
app.use('/api/logistica', requiereAuth, requiereModulo('logistica'), logisticaRoutes);
// 🆕 Búsqueda local de calles — solo necesita estar autenticado
// (ya lo exige requiereAuth dentro de calles.js), cualquier rol puede
// usarla al capturar un promovido o registrar un activo.
app.use('/api/calles', callesRoutes);
app.use('/api/secciones', seccionesRoutes);
app.use('/api/documentos-persona', documentosPersonaRoutes);
app.use('/api/auditoria', auditoriaRoutes);

app.get('/api/salud', (req, res) => {
  res.json({ ok: true, servicio: 'VotoTech Backend', hora: new Date().toISOString() });
});

const ENCABEZADO_COMPARTIDO = `
<header>
  <nav>
    <a href="/" class="logo"><svg class="logo-mark" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#14123D"/><path d="M16 20 L32 44 L48 20" stroke="#00D4B8" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/><circle cx="32" cy="14" r="4" fill="#00D4B8"/></svg>VOTOTECH</a>
    <div class="navlinks">
      <a href="/#producto">Producto</a>
      <a href="/#comparativa">Comparativa</a>
      <a href="/#precios">Precios</a>
      <a href="/#faq">Preguntas</a>
      <a href="/blog">Blog</a>
      <a href="/#contacto">Contacto</a>
    </div>
    <div class="navcta">
      <a href="/#demo" class="btn btn-ghost">Ver demo</a>
      <a href="https://vototech-v2.vercel.app/" class="btn btn-primary">Ingresar al sistema →</a>
    </div>
  </nav>
</header>`;

const ESTILO_BLOG = `
  body{background:var(--paper,#F7F5F0);color:var(--ink,#14123D);font-family:'IBM Plex Sans',sans-serif;margin:0;}
  .blog-wrap{max-width:1180px;margin:0 auto;padding:130px 24px 80px;}
  .blog-titulo{font-family:'Space Grotesk',sans-serif;font-size:2.4rem;line-height:1.15;margin:0 0 8px;}
  .blog-sub{color:#6b6890;font-size:15px;margin-bottom:40px;}
  .blog-layout{display:grid;grid-template-columns:1fr 300px;gap:40px;align-items:start;}
  .blog-grid{display:grid;grid-template-columns:1fr 1fr;gap:20px;}
  @media (max-width:760px){.blog-layout{grid-template-columns:1fr;} .blog-grid{grid-template-columns:1fr;}}
  a.volver{color:#0d9488;text-decoration:none;font-size:14px;font-weight:600;}
  .tarjeta{border:1px solid #E3E0D5;background:#fff;border-radius:16px;overflow:hidden;display:flex;flex-direction:column;text-decoration:none;color:inherit;transition:border-color 0.2s, transform 0.2s;}
  .tarjeta:hover{border-color:#0d9488;transform:translateY(-2px);}
  .tarjeta-img-cont{position:relative;width:100%;height:160px;overflow:hidden;background:#EFEDF9;}
  .tarjeta-img{width:100%;height:160px;object-fit:cover;display:block;}
  .tarjeta-play{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:44px;height:44px;background:rgba(20,18,61,0.75);color:#fff;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:16px;padding-left:3px;}
  .tarjeta-cuerpo{padding:22px;display:flex;flex-direction:column;flex:1;}
  .tarjeta h2{font-family:'Space Grotesk',sans-serif;font-size:1.15rem;margin:0 0 8px;color:#14123D;line-height:1.3;}
  .tarjeta p{color:#565278;font-size:13.5px;line-height:1.5;margin:0 0 12px;flex:1;}
  .tag{display:inline-block;background:#EFEDF9;color:#0d9488;font-size:10.5px;font-weight:600;padding:4px 10px;border-radius:20px;margin:0 5px 5px 0;}
  .sidebar{position:sticky;top:110px;display:flex;flex-direction:column;gap:20px;}
  .side-caja{background:#fff;border:1px solid #E3E0D5;border-radius:16px;padding:20px;}
  .side-caja h3{font-family:'Space Grotesk',sans-serif;font-size:0.95rem;margin:0 0 14px;color:#14123D;}
  .side-post{display:block;text-decoration:none;color:#14123D;font-size:13px;font-weight:600;padding:9px 0;border-bottom:1px solid #EEEBE0;line-height:1.4;}
  .side-post:last-child{border-bottom:0;}
  .side-post:hover{color:#0d9488;}
  .side-contacto p{font-size:13px;color:#565278;margin:6px 0;}
  .side-contacto a{color:#0d9488;text-decoration:none;font-weight:600;}
  .side-cta{display:block;text-align:center;background:#0d9488;color:#fff;padding:12px;border-radius:10px;font-weight:700;text-decoration:none;font-size:13.5px;margin-top:6px;}
  .art-cont{max-width:720px;}
  .art-portada{width:100%;max-height:420px;object-fit:cover;border-radius:16px;margin:20px 0;}
  a.volver-art{color:#0d9488;text-decoration:none;font-size:14px;font-weight:600;}
  h1.art-h1{font-family:'Space Grotesk',sans-serif;font-size:2.1rem;line-height:1.2;margin:20px 0 10px;}
  .art-meta{color:#6b6890;font-size:13px;margin-bottom:24px;}
  .compartir{display:flex;gap:8px;margin:24px 0;flex-wrap:wrap;align-items:center;}
  .compartir-label{font-size:12px;color:#8583B0;font-weight:600;margin-right:2px;}
  .compartir a, .compartir button{display:flex;align-items:center;gap:6px;padding:8px 14px;border-radius:10px;font-size:12.5px;font-weight:700;text-decoration:none;border:1px solid #E3E0D5;background:#fff;color:#14123D;cursor:pointer;font-family:inherit;}
  .compartir a:hover, .compartir button:hover{border-color:#0d9488;}
  .art-contenido{font-size:16px;line-height:1.75;color:#2a2760;}
  .art-contenido p{margin:0 0 18px;}
  .art-contenido h2{font-family:'Space Grotesk',sans-serif;font-size:1.5rem;margin:32px 0 14px;color:#14123D;}
  .art-contenido h3{font-family:'Space Grotesk',sans-serif;font-size:1.2rem;margin:26px 0 12px;color:#14123D;}
  .art-contenido strong{color:#14123D;}
  .art-contenido a{color:#0d9488;text-decoration:underline;}
  .art-contenido img{max-width:100%;border-radius:12px;margin:20px 0;display:block;}
  .cta{background:#0d9488;color:#fff;padding:12px 22px;border-radius:10px;font-weight:700;text-decoration:none;display:inline-block;margin-top:30px;}
  iframe{width:100%;aspect-ratio:16/9;border-radius:12px;border:0;}
  .pdf-embed{display:block;background:#14123D;border-radius:12px;padding:30px;text-align:center;text-decoration:none;color:#00D4B8;font-weight:700;margin-bottom:20px;}
`;

function urlVideoEmbed(url) {
  if (!url) return null;
  const yt = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/))([\w-]{11})/);
  if (yt) return `https://www.youtube.com/embed/${yt[1]}`;
  const vimeo = url.match(/vimeo\.com\/(\d+)/);
  if (vimeo) return `https://player.vimeo.com/video/${vimeo[1]}`;
  return null;
}

function miniaturaVideo(url) {
  if (!url) return null;
  const yt = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/))([\w-]{11})/);
  if (yt) return `https://img.youtube.com/vi/${yt[1]}/hqdefault.jpg`;
  return null;
}

// 🔒 Blindaje del blog público: aunque solo el Super Admin escribe,
// si algún día se roba esa sesión, el atacante no podrá meter código
// en vototech.com.mx. Se escapan títulos/etiquetas y solo se aceptan
// enlaces http(s).
function escHTML(t) {
  return String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function limpiarPost(p) {
  const url = (u) => (u && /^https?:\/\//i.test(String(u).trim()) ? escHTML(String(u).trim()) : null);
  return {
    ...p,
    titulo_crudo: p.titulo,
    titulo: escHTML(p.titulo),
    meta_titulo: p.meta_titulo ? escHTML(p.meta_titulo) : null,
    resumen: p.resumen ? escHTML(p.resumen) : null,
    meta_descripcion: p.meta_descripcion ? escHTML(p.meta_descripcion) : null,
    slug: encodeURIComponent(String(p.slug || '')),
    etiquetas: (p.etiquetas || []).map(escHTML),
    imagen_portada: url(p.imagen_portada),
    url_archivo: url(p.url_archivo),
  };
}

function markdownAHtml(texto) {
  if (!texto) return '';
  let seguro = texto
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  // 🔒 También se escapan comillas (antes una comilla en el texto podía
  // "romper" la etiqueta y meter código) y los enlaces/imágenes solo
  // se aceptan si empiezan con http:// o https:// (nada de "javascript:").
  seguro = seguro.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const urlSegura = (u) => (/^https?:\/\//i.test(u.trim()) ? u.trim() : '#');
  seguro = seguro.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, u) => `<img src="${urlSegura(u)}" alt="${alt}" loading="lazy">`);
  seguro = seguro.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, txt, u) => `<a href="${urlSegura(u)}" target="_blank" rel="noopener nofollow">${txt}</a>`);
  seguro = seguro.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  seguro = seguro.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  seguro = seguro.replace(/^### (.+)$/gm, '<h3>$1</h3>');
  seguro = seguro.replace(/^## (.+)$/gm, '<h2>$1</h2>');

  const bloques = seguro.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  return bloques.map((b) => (/^<(h2|h3|img)/.test(b) ? b : `<p>${b.replace(/\n/g, '<br>')}</p>`)).join('\n');
}

function barraLateralHTML(recientes) {
  return `
    <aside class="sidebar">
      <div class="side-caja">
        <h3>📰 Publicaciones recientes</h3>
        ${recientes.map((r) => `<a class="side-post" href="/blog/${r.slug}">${r.titulo}</a>`).join('') || '<p style="font-size:12px;color:#8583B0;">Sin más publicaciones todavía.</p>'}
      </div>
      <div class="side-caja side-contacto">
        <h3>📞 Contáctanos</h3>
        <p>WhatsApp: <a href="https://wa.me/522461217072" target="_blank" rel="noopener">+52 246 121 7072</a></p>
        <p>¿Listo para ver el sistema completo?</p>
        <a class="side-cta" href="https://calendar.app.google/HbzMQYyXH4THQeAL6" target="_blank" rel="noopener">📅 Agenda tu cita →</a>
      </div>
    </aside>`;
}

// 🔒 El blog muestra videos de YouTube/Vimeo e imágenes guardadas en
// Supabase. La política de seguridad general (helmet) los bloqueaba;
// aquí se permiten SOLO para las páginas del blog.
const cspBlog = helmet.contentSecurityPolicy({
  directives: {
    ...helmet.contentSecurityPolicy.getDefaultDirectives(),
    'img-src': ["'self'", 'data:', 'https:'],
    'frame-src': ['https://www.youtube.com', 'https://www.youtube-nocookie.com', 'https://player.vimeo.com'],
  },
});
app.use('/blog', cspBlog);

app.get('/blog', async (req, res) => {
  const r = await query(`SELECT titulo, slug, tipo, resumen, imagen_portada, url_archivo, etiquetas, fecha_publicacion FROM blog_publicaciones WHERE publicado=true ORDER BY fecha_publicacion DESC LIMIT 100`);
  const tarjetas = r.rows.map(limpiarPost).map((p) => {
    const imagen = p.imagen_portada || (p.tipo === 'video' ? miniaturaVideo(p.url_archivo) : null);
    return `
    <a class="tarjeta" href="/blog/${p.slug}">
      ${imagen ? `<div class="tarjeta-img-cont"><img class="tarjeta-img" src="${imagen}" alt="${p.titulo}" loading="lazy">${p.tipo === 'video' ? '<span class="tarjeta-play">▶</span>' : ''}</div>` : ''}
      <div class="tarjeta-cuerpo">
        <h2>${p.tipo === 'pdf' ? '📎 ' : p.tipo === 'video' ? '🎬 ' : ''}${p.titulo}</h2>
        <p>${p.resumen || ''}</p>
        <div>${(p.etiquetas || []).map((t) => `<span class="tag">${t}</span>`).join('')}</div>
      </div>
    </a>`;
  }).join('\n');
  res.send(`<!DOCTYPE html><html lang="es-MX"><head><meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Blog — VotoTech | Recursos para campañas electorales en México</title>
    <meta name="description" content="Artículos, guías y recursos sobre organización de campañas electorales, estructura territorial, y gestión de campo en México.">
    <link rel="canonical" href="https://www.vototech.com.mx/blog">
    <meta name="robots" content="index, follow">
    <link rel="icon" type="image/svg+xml" href="/favicon.svg">
    <link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=IBM+Plex+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
    <link rel="stylesheet" href="/style.css">
    <style>${ESTILO_BLOG}</style></head><body>
    ${ENCABEZADO_COMPARTIDO}
    <div class="blog-wrap">
      <h1 class="blog-titulo">Blog de VotoTech</h1>
      <p class="blog-sub">Recursos para organizar campañas electorales en México</p>
      <div class="blog-layout">
        <div class="blog-grid">${tarjetas || '<p>Todavía no hay publicaciones.</p>'}</div>
        ${barraLateralHTML(r.rows.slice(0, 5))}
      </div>
    </div></body></html>`);
});

app.get('/sitemap.xml', async (req, res) => {
  const posts = await query(`SELECT slug, actualizado_en, creado_en FROM blog_publicaciones WHERE publicado=true ORDER BY fecha_publicacion DESC`);
  const paginasFijas = ['', 'blog', 'terminos.html', 'privacidad.html'];
  const urls = [
    ...paginasFijas.map((p) => `  <url><loc>https://www.vototech.com.mx/${p}</loc><changefreq>weekly</changefreq><priority>${p === '' ? '1.0' : '0.8'}</priority></url>`),
    ...posts.rows.map((p) => `  <url><loc>https://www.vototech.com.mx/blog/${p.slug}</loc><lastmod>${(p.actualizado_en || p.creado_en).toISOString().slice(0, 10)}</lastmod><changefreq>monthly</changefreq><priority>0.6</priority></url>`),
  ];
  res.set('Content-Type', 'application/xml');
  res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`);
});

app.get('/robots.txt', (req, res) => {
  res.set('Content-Type', 'text/plain');
  res.send(`User-agent: *\nAllow: /\nSitemap: https://www.vototech.com.mx/sitemap.xml`);
});

app.get('/blog/:slug', async (req, res) => {
  const r = await query('SELECT * FROM blog_publicaciones WHERE slug=$1 AND publicado=true', [req.params.slug]);
  if (!r.rows[0]) return res.status(404).send('<h1>No encontrado</h1><a href="/blog">← Volver al blog</a>');
  const p = limpiarPost(r.rows[0]);
  query('UPDATE blog_publicaciones SET vistas=vistas+1 WHERE id=$1', [p.id]).catch(() => {});
  const recientes = await query(`SELECT titulo, slug FROM blog_publicaciones WHERE publicado=true AND slug != $1 ORDER BY fecha_publicacion DESC LIMIT 5`, [r.rows[0].slug]);
  recientes.rows = recientes.rows.map(limpiarPost);

  let cuerpoMedia = '';
  if (p.tipo === 'video' && p.url_archivo) {
    const embed = urlVideoEmbed(p.url_archivo);
    cuerpoMedia = embed ? `<iframe src="${embed}" allowfullscreen></iframe>` : `<a class="pdf-embed" href="${p.url_archivo}" target="_blank">▶️ Ver video</a>`;
  } else if (p.tipo === 'pdf' && p.url_archivo) {
    cuerpoMedia = `<a class="pdf-embed" href="${p.url_archivo}" target="_blank">📎 Descargar / ver PDF</a>`;
  }

  const metaDesc = p.meta_descripcion || p.resumen || '';
  res.send(`<!DOCTYPE html><html lang="es-MX"><head><meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${p.meta_titulo || p.titulo} | Blog VotoTech</title>
    <meta name="description" content="${metaDesc}">
    <link rel="canonical" href="https://www.vototech.com.mx/blog/${p.slug}">
    <meta property="og:type" content="article">
    <meta property="og:title" content="${p.titulo}">
    <meta property="og:description" content="${metaDesc}">
    ${p.imagen_portada ? `<meta property="og:image" content="${p.imagen_portada}">` : ''}
    <meta name="robots" content="index, follow">
    <link rel="icon" type="image/svg+xml" href="/favicon.svg">
    <script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Article', headline: p.titulo_crudo, description: r.rows[0].meta_descripcion || r.rows[0].resumen || '', datePublished: p.fecha_publicacion }).replace(/</g, '\\u003c')}</script>
    <link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=IBM+Plex+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
    <link rel="stylesheet" href="/style.css">
    <style>${ESTILO_BLOG}</style></head><body>
    ${ENCABEZADO_COMPARTIDO}
    <div class="blog-wrap">
      <div class="blog-layout">
        <div class="art-cont">
          <a class="volver-art" href="/blog">← Blog VotoTech</a>
          <h1 class="art-h1">${p.titulo}</h1>
          <p class="art-meta">${new Date(p.fecha_publicacion).toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' })} · ${p.vistas} vistas</p>
          <div>${(p.etiquetas || []).map((t) => `<span class="tag">${t}</span>`).join('')}</div>
          ${p.imagen_portada ? `<img class="art-portada" src="${p.imagen_portada}" alt="${p.titulo}">` : ''}
          <div class="compartir">
            <span class="compartir-label">Compartir:</span>
            <a href="https://wa.me/?text=${encodeURIComponent(`${p.titulo_crudo} — https://www.vototech.com.mx/blog/${p.slug}`)}" target="_blank" rel="noopener">💬 WhatsApp</a>
            <a href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(`https://www.vototech.com.mx/blog/${p.slug}`)}" target="_blank" rel="noopener">📘 Facebook</a>
            <a href="https://twitter.com/intent/tweet?text=${encodeURIComponent(p.titulo_crudo)}&url=${encodeURIComponent(`https://www.vototech.com.mx/blog/${p.slug}`)}" target="_blank" rel="noopener">🐦 X</a>
            <button class="copiar-link" data-url="https://www.vototech.com.mx/blog/${p.slug}">🔗 Copiar link</button>
          </div>
          ${cuerpoMedia}
          <div class="art-contenido">${markdownAHtml(p.contenido)}</div>
          <div class="compartir">
            <span class="compartir-label">¿Te sirvió? Compártelo:</span>
            <a href="https://wa.me/?text=${encodeURIComponent(`${p.titulo_crudo} — https://www.vototech.com.mx/blog/${p.slug}`)}" target="_blank" rel="noopener">💬 WhatsApp</a>
            <a href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(`https://www.vototech.com.mx/blog/${p.slug}`)}" target="_blank" rel="noopener">📘 Facebook</a>
            <a href="https://twitter.com/intent/tweet?text=${encodeURIComponent(p.titulo_crudo)}&url=${encodeURIComponent(`https://www.vototech.com.mx/blog/${p.slug}`)}" target="_blank" rel="noopener">🐦 X</a>
          </div>
          <a class="cta" href="/#demo">Probar VotoTech →</a>
        </div>
        ${barraLateralHTML(recientes.rows)}
      </div>
    </div><script src="/blog.js" defer></script></body></html>`);
});

// Los artículos del blog enlazan a /videos.html: los videos viven en la portada.
app.get('/videos.html', (req, res) => res.redirect(301, '/#videos'));
app.use(express.static(path.join(__dirname, '../public-marketing')));

// 🆕 Sentry captura el error ANTES de que tu manejador normal responda
// al usuario — así queda registrado con contexto completo (ruta,
// método, mensaje) sin cambiar la respuesta que ya recibía el cliente.
if (process.env.SENTRY_DSN) {
  Sentry.setupExpressErrorHandler(app);
}

app.use((err, req, res, next) => {
  console.error('Error no manejado:', err);
  res.status(500).json({ ok: false, error: 'Error interno del servidor' });
});

process.on('unhandledRejection', (razon) => {
  console.error('⚠️ Promesa rechazada sin manejar (el servidor sigue corriendo):', razon);
});

const httpServer = createServer(app);

// 🔒 Antes: WebSockets aceptaban cualquier origen ('*') y verificaban
// con una clave de respaldo escrita en el código. Ahora usan el mismo
// filtro de origen y la misma verificación de sesión que el resto.
export const io = new Server(httpServer, {
  cors: {
    origin: (origin, callback) => callback(null, !origin || origenPermitido(origin)),
    credentials: true,
  },
});
setIo(io);

io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    const usuario = verificarTokenSesion(token);
    // 🔒 Misma revisión que en cada petición: persona activa, campaña
    // vigente, y rol ACTUAL (no el que traía el token).
    const estado = await estadoVivo(usuario.sub);
    if (!estado.vigente || estado.campana_id !== usuario.campana_id) return next(new Error('Token inválido'));
    socket.usuario = { ...usuario, rol: estado.rol, puesto: estado.puesto || null };
    next();
  } catch (e) {
    next(new Error('Token inválido'));
  }
});

const usuariosEnLinea = new Map();

io.on('connection', (socket) => {
  const { campana_id, sub, rol } = socket.usuario;
  const sala = `campana:${campana_id}`;
  socket.join(sala);
  // 🔒 Salas privadas: una por persona (mensajes directos) y una solo
  // para mandos (canal de coordinadores) — así los mensajes privados
  // ya no viajan al celular de toda la campaña.
  socket.join(`usuario:${sub}`);
  // 🔒 La conexión en vivo se corta cuando vence el token (antes seguía
  // recibiendo mensajes de la campaña indefinidamente). La app renueva
  // la sesión y se vuelve a conectar sola.
  const msHastaVencer = (socket.usuario.exp || 0) * 1000 - Date.now();
  const temporizador = setTimeout(() => socket.disconnect(true), Math.max(msHastaVencer, 1000));
  socket.on('disconnect', () => clearTimeout(temporizador));
  // Solo roles de coordinación y mando (antes entraban también
  // representantes de casilla y voluntarios).
  if (ROLES_COORDINACION.includes(rol)) socket.join(`campana:${campana_id}:coordinadores`);
  console.log(`🔌 ${socket.usuario.nombre} conectado a ${sala}`);

  if (!usuariosEnLinea.has(campana_id)) usuariosEnLinea.set(campana_id, new Set());
  usuariosEnLinea.get(campana_id).add(sub);
  io.to(sala).emit('usuarios_en_linea', [...usuariosEnLinea.get(campana_id)]);

  socket.on('disconnect', () => {
    console.log(`🔌 ${socket.usuario.nombre} desconectado`);
    const set = usuariosEnLinea.get(campana_id);
    if (set) {
      set.delete(sub);
      io.to(sala).emit('usuarios_en_linea', [...set]);
    }
  });
});

httpServer.listen(PORT, async () => {
  console.log(`✅ VotoTech Backend + WebSockets corriendo en http://localhost:${PORT}`);
  await asegurarEsquema();
  await hacerPrivadas();

  try {
    await query(`CREATE TABLE IF NOT EXISTS meta_seed (
      id SMALLINT PRIMARY KEY DEFAULT 1, completado_en TIMESTAMPTZ
    )`);
    const resultado = await query('SELECT completado_en FROM meta_seed WHERE id=1');
    const yaCompletado = resultado.rows[0]?.completado_en;

    if (!yaCompletado) {
      console.log('\n🌱 Carga de datos no completada todavía — cargando datos geográficos y electorales automáticamente...\n');
      await correrSeed();
    } else {
      console.log(`ℹ️  Datos ya cargados completamente el ${yaCompletado} — se omite la carga automática.`);
      await cargarHistorico2021();
    }
  } catch (e) {
    console.error('⚠️ No se pudo verificar/cargar datos automáticamente:', e.message);
  }

  const revisarVencimientos = async () => {
    try {
      const campanas = await query(
        `SELECT id, nombre_candidato, fecha_vencimiento FROM campanas
         WHERE es_demo=false AND fecha_vencimiento IS NOT NULL
           AND fecha_vencimiento BETWEEN now() AND now() + interval '7 days'`
      );
      for (const c of campanas.rows) {
        const dias = Math.ceil((new Date(c.fecha_vencimiento) - new Date()) / 86400000);
        const responsables = await query(
          `SELECT id FROM usuarios WHERE campana_id=$1 AND rol IN ('candidato','jefe_campana')`,
          [c.id]
        );
        for (const r of responsables.rows) {
          await enviarPush(r.id, {
            titulo: '💳 Suscripción por vencer',
            cuerpo: `Tu suscripción de VotoTech vence en ${dias} día(s). Contacta a soporte para renovar.`,
            url: '/dashboard',
          });
        }
      }
    } catch (e) {
      console.error('⚠️ Error revisando vencimientos:', e.message);
    }
  };
  revisarVencimientos();
  setInterval(revisarVencimientos, 24 * 60 * 60 * 1000);

  // 🔒 Alertas de seguridad: cada 5 minutos revisa las bitácoras y avisa si algo es raro.
  setTimeout(() => {
    revisarAlertasSeguridad();
    setInterval(revisarAlertasSeguridad, 5 * 60 * 1000);
  }, 2 * 60 * 1000);

  setTimeout(() => {
    respaldarTodasLasCampanas();
    setInterval(respaldarTodasLasCampanas, 24 * 60 * 60 * 1000);
  }, 5 * 60 * 1000);
});
