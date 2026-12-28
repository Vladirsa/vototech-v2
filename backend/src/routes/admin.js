import { Router } from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { Readable } from 'stream';
import crypto from 'crypto';
import PDFDocument from 'pdfkit';
import { asegurarTablaCotizaciones } from '../lib/cotizacionDb.js';
import { query } from '../db/pool.js';
import { requiereSuperAdmin } from '../middleware/superAdmin.js';
import { generarToken } from '../middleware/auth.js';
import { crearDemo } from '../../seed-demo.js';
import { repararListaNominal, cargarResultadosHistoricosGenerico } from '../../seed.js';
import { importarCallesInegi } from '../../import-calles-inegi.js';
import { asegurarTablaCasillasIne, filasDeTabla, validarContraEstado, guardarListado, resumenListado, iniciarGeocodificacion, estadoDelProceso } from '../lib/casillasIne.js';
import { leerPaqueteIne, guardarEleccion, nombreTipo } from '../lib/resultadosIneZip.js';
import { listarRespaldos, generarLinkDescarga, ejecutarRestauracion } from '../lib/respaldoAutomatico.js';

// 40 MB: alcanza para archivos NACIONALES (las 32 entidades en un solo CSV).
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 40 * 1024 * 1024 } });

/**
 * 🆕 Mapa sección → id. Si el CSV trae la columna "entidad" (archivo
 * nacional), se reparte cada fila a su estado y se ignora el estado
 * elegido en pantalla; si no, todo va al estado elegido.
 */
async function mapaDeSecciones(estadoId, nacional) {
  const r = nacional
    ? await query('SELECT id, estado_id, numero FROM secciones')
    : await query('SELECT id, estado_id, numero FROM secciones WHERE estado_id=$1', [estadoId]);
  return new Map(r.rows.map((x) => [`${x.estado_id}|${x.numero}`, x.id]));
}

const router = Router();
router.use(requiereSuperAdmin); // TODO en este archivo requiere la clave secreta

/**
 * POST /api/admin/codigos-acceso
 * Genera un código de acceso — sin uno de estos, nadie puede
 * siquiera empezar a registrar una campaña nueva.
 */
router.post('/codigos-acceso', async (req, res) => {
  const codigo = 'ACC-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const resultado = await query(
    'INSERT INTO codigos_acceso_campana (codigo, nota) VALUES ($1,$2) RETURNING *',
    [codigo, req.body.nota || null]
  );
  res.status(201).json({ ok: true, data: resultado.rows[0] });
});

router.get('/codigos-acceso', async (req, res) => {
  const resultado = await query('SELECT * FROM codigos_acceso_campana ORDER BY creado_en DESC');
  res.json({ ok: true, data: resultado.rows });
});

router.get('/campanas', async (req, res) => {
  const resultado = await query(
    `SELECT c.*, COUNT(u.id) as total_usuarios, MAX(u.ultimo_acceso) as ultimo_acceso,
            (SELECT telefono FROM usuarios WHERE campana_id=c.id AND rol='candidato' LIMIT 1) as telefono_candidato
     FROM campanas c LEFT JOIN usuarios u ON u.campana_id = c.id
     GROUP BY c.id ORDER BY c.creado_en DESC`
  );
  res.json({ ok: true, data: resultado.rows });
});

/**
 * 🆕 CORREGIDO — ahora acepta tarifa_mensual y plan al momento de dar
 * de alta la campaña. Es aquí, en el alta, donde tú decides el monto
 * real con el que se va a trabajar (no viene de una tabla fija).
 */
router.patch('/campanas/:id/aprobar', async (req, res) => {
  const { tarifa_mensual, plan } = req.body;
  const resultado = await query(
    `UPDATE campanas SET estado_aprobacion='aprobada', activa=true,
       fecha_activacion=now(), fecha_vencimiento=now() + interval '1 month',
       tarifa_mensual = COALESCE($2, tarifa_mensual), plan = COALESCE($3, plan)
     WHERE id=$1 RETURNING *`,
    [req.params.id, tarifa_mensual || null, plan || null]
  );
  if (resultado.rows[0]) {
    await query(`INSERT INTO admin_bitacora (campana_id, nombre_campana, accion, detalle) VALUES ($1,$2,'aprobada','1 mes de gracia otorgado')`,
      [req.params.id, resultado.rows[0].nombre_candidato]);
  }
  res.json({ ok: true, data: resultado.rows[0] });
});

// 🆕 Datos fijos de EL PRESTADOR — se usan en cada contrato generado,
// nunca se le pide a la persona que los escriba a mano.
const PRESTADOR = {
  nombre: 'Roberto Vladimir Rivera Sánchez',
  rfc: 'RISR830214R64',
  domicilio: 'Apizaco, Tlaxcala',
};

/**
 * 🆕 GET /api/admin/campanas/:id/contrato-pdf
 * Genera el contrato de prestación de servicios YA LLENADO con los
 * datos reales de la campaña — nombre del candidato, tipo de
 * elección, fecha de elección, plan y tarifa mensual (los que TÚ
 * capturaste al dar de alta con /aprobar).
 *
 * Lista de verificación previa a firma (skill legal:signature-request)
 * — si falta algún dato indispensable, se detiene con un error claro
 * en vez de generar un contrato con huecos.
 */
router.get('/campanas/:id/contrato-pdf', async (req, res) => {
  const campanaRes = await query('SELECT * FROM campanas WHERE id=$1', [req.params.id]);
  const c = campanaRes.rows[0];
  if (!c) return res.status(404).json({ ok: false, error: 'Campaña no encontrada' });

  const faltantes = [];
  if (!c.nombre_candidato) faltantes.push('nombre del candidato');
  if (!c.tipo_eleccion) faltantes.push('tipo de elección');
  if (!c.tarifa_mensual) faltantes.push('tarifa mensual (captúrala al aprobar la campaña)');
  if (!c.plan) faltantes.push('plan contratado (captúralo al aprobar la campaña)');
  if (faltantes.length > 0) {
    return res.status(400).json({ ok: false, error: `Faltan datos antes de generar el contrato: ${faltantes.join(', ')}.` });
  }

  const doc = new PDFDocument({ margin: 50, size: 'letter', bufferPages: true });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=contrato_${c.nombre_candidato.replace(/\s+/g, '_')}.pdf`);
  doc.pipe(res);

  const clausula = (num, titulo) => { doc.moveDown(0.8); doc.fontSize(11).font('Helvetica-Bold').fillColor('#1e1b4b').text(`${num}. ${titulo}`); doc.moveDown(0.3); doc.font('Helvetica').fontSize(9.5).fillColor('#1e293b'); };

  doc.fontSize(16).font('Helvetica-Bold').fillColor('#1e1b4b').text('VotoTech', { align: 'center' });
  doc.fontSize(13).text('CONTRATO DE PRESTACIÓN DE SERVICIOS', { align: 'center' });
  doc.fontSize(9).font('Helvetica').fillColor('#64748b').text('PLATAFORMA TECNOLÓGICA VOTOTECH', { align: 'center' });
  doc.moveDown(1);

  doc.fontSize(9.5).fillColor('#1e293b').text(
    `Contrato de prestación de servicios que celebran, por una parte ${PRESTADOR.nombre}, RFC ${PRESTADOR.rfc}, con domicilio en ${PRESTADOR.domicilio} (en adelante "EL PRESTADOR"), y por la otra ${c.nombre_candidato}, en su calidad de candidato(a) a ${c.tipo_eleccion} (en adelante "EL CLIENTE"), al tenor de las siguientes declaraciones y cláusulas:`
  );

  doc.moveDown(0.8);
  doc.fontSize(11).font('Helvetica-Bold').text('DECLARACIONES');
  doc.fontSize(9.5).font('Helvetica');
  doc.text(`I. EL PRESTADOR declara ser una plataforma tecnológica de gestión de campañas electorales, con capacidad técnica para prestar el servicio objeto de este contrato.`);
  doc.moveDown(0.3);
  doc.text(`II. EL CLIENTE declara ser candidato o representante legalmente facultado de la campaña "${c.nombre_candidato}", para el proceso de ${c.tipo_eleccion}${c.fecha_eleccion ? ` con fecha de jornada electoral ${new Date(c.fecha_eleccion).toLocaleDateString('es-MX')}` : ''}, y contar con capacidad legal para obligarse en los términos de este contrato.`);
  doc.moveDown(0.3);
  doc.text(`III. Ambas partes declaran conocer y sujetarse a la Ley General de Instituciones y Procedimientos Electorales, la legislación electoral local aplicable, y la Ley Federal de Protección de Datos Personales en Posesión de los Particulares.`);

  doc.moveDown(0.8);
  doc.fontSize(11).font('Helvetica-Bold').text('CLÁUSULAS');

  clausula('PRIMERA', 'OBJETO.');
  doc.text(`EL PRESTADOR otorga a EL CLIENTE una licencia de uso, no exclusiva e intransferible, de la plataforma VotoTech, plan ${c.plan}, para su uso exclusivo en la operación interna de la campaña señalada en las Declaraciones.`);

  clausula('SEGUNDA', 'VIGENCIA Y MODALIDAD DE SUSCRIPCIÓN.');
  doc.text('El presente contrato opera bajo un modelo de suscripción MENSUAL. La vigencia se renueva automáticamente cada mes salvo cancelación expresa de cualquiera de las partes. EL CLIENTE puede cancelar su suscripción en cualquier momento, sin penalización sobre los meses ya pagados.');

  clausula('TERCERA', 'CONTRAPRESTACIÓN.');
  doc.text(`EL CLIENTE se obliga a cubrir una contraprestación mensual de $${parseFloat(c.tarifa_mensual).toLocaleString('es-MX')} MXN + IVA, correspondiente al plan ${c.plan}. La falta de pago oportuno faculta a EL PRESTADOR a suspender el acceso al servicio sin responsabilidad alguna, hasta que se regularice el pago.`);

  clausula('CUARTA', 'OBLIGACIONES DE EL CLIENTE.');
  ['Utilizar la plataforma exclusivamente para fines lícitos de organización interna de campaña.', 'No importar, cargar ni distribuir el padrón electoral oficial del INE.', 'No utilizar la plataforma para actos de compra o coacción del voto.', 'Contar con su propio Aviso de Privacidad frente a los ciudadanos cuyos datos capture.', 'Cumplir con sus propias obligaciones de fiscalización ante el INE/OPLE.', 'Ser el único responsable del uso que su equipo dé a la plataforma.'].forEach((t) => doc.text(`•  ${t}`));

  clausula('QUINTA', 'LIMITACIÓN DE RESPONSABILIDAD.');
  doc.text('EL PRESTADOR no será responsable por el uso indebido de EL CLIENTE, interrupciones de proveedores externos, ni por decisiones de campaña tomadas con base en la información o sugerencias del Centro de Decisiones — la decisión final siempre corresponde a EL CLIENTE. La responsabilidad máxima de EL PRESTADOR no excederá el monto pagado por EL CLIENTE en los últimos tres meses.');

  clausula('SEXTA', 'PROTECCIÓN DE DATOS Y CONFIDENCIALIDAD.');
  doc.text('EL PRESTADOR actuará como Encargado del tratamiento de los datos personales que EL CLIENTE capture, siendo EL CLIENTE el Responsable de dichos datos frente a los titulares.');

  clausula('SÉPTIMA', 'TERMINACIÓN.');
  doc.text('Este contrato podrá darse por terminado por cualquiera de las partes con aviso previo de al menos 15 días naturales, o de forma inmediata por EL PRESTADOR en caso de incumplimiento grave de EL CLIENTE.');

  clausula('OCTAVA', 'JURISDICCIÓN.');
  doc.text(`Para la interpretación y cumplimiento de este contrato, las partes se someten a las leyes federales de los Estados Unidos Mexicanos y a los tribunales competentes de Tlaxcala, Tlaxcala.`);

  doc.moveDown(1.5);
  doc.fontSize(9.5).text('Leído que fue el presente contrato y enteradas las partes de su contenido y alcance legal, lo firman de conformidad.', { align: 'center' });
  doc.moveDown(2);
  doc.text('_______________________________', { align: 'center' });
  doc.font('Helvetica-Bold').text(`EL PRESTADOR — ${PRESTADOR.nombre}`, { align: 'center' });
  doc.moveDown(1.5);
  doc.font('Helvetica').text('_______________________________', { align: 'center' });
  doc.font('Helvetica-Bold').text(`EL CLIENTE — ${c.nombre_candidato}`, { align: 'center' });
  doc.font('Helvetica').fontSize(8).fillColor('#64748b').text(`Fecha de generación: ${new Date().toLocaleDateString('es-MX')}`, { align: 'center' });

  doc.end();
});

router.patch('/campanas/:id/rechazar', async (req, res) => {
  const resultado = await query(
    `UPDATE campanas SET estado_aprobacion='rechazada', activa=false WHERE id=$1 RETURNING *`,
    [req.params.id]
  );
  if (resultado.rows[0]) {
    await query(`INSERT INTO admin_bitacora (campana_id, nombre_campana, accion) VALUES ($1,$2,'rechazada')`,
      [req.params.id, resultado.rows[0].nombre_candidato]);
  }
  res.json({ ok: true, data: resultado.rows[0] });
});

router.get('/municipios', async (req, res) => {
  // 🆕 Ahora acepta ?estado_id= — antes solo mostraba los de Tlaxcala
  // sin importar qué se pidiera.
  const estadoId = req.query.estado_id ? parseInt(req.query.estado_id) : 29;
  const resultado = await query(
    `SELECT clave_ine, nombre FROM municipios WHERE estado_id=$1 ORDER BY nombre`,
    [estadoId]
  );
  res.json({ ok: true, data: resultado.rows });
});

/**
 * 🆕 GET /api/admin/estados
 * Los 32 estados de México, ya cargados de fábrica en la tabla
 * "estados" — para llenar el selector de "¿en cuál estado hago esto?"
 * en las herramientas de carga de datos.
 */
router.get('/estados', async (req, res) => {
  const resultado = await query('SELECT id, nombre FROM estados WHERE activo=true ORDER BY id');
  res.json({ ok: true, data: resultado.rows });
});

router.post('/crear-demo', async (req, res) => {
  try {
    const { tipoEleccion, municipioClaveIne, nombreMunicipio, distritoNumero, estadoId } = req.body;
    const credenciales = await crearDemo({
      tipoEleccion: tipoEleccion || undefined,
      municipioClaveIne: municipioClaveIne ? parseInt(municipioClaveIne) : undefined,
      nombreMunicipio: nombreMunicipio || undefined,
      distritoNumero: distritoNumero ? parseInt(distritoNumero) : undefined,
      // 🆕 Antes SIEMPRE creaba la demo en Tlaxcala — ahora acepta
      // cualquier estado que ya tenga su cartografía cargada.
      estadoId: estadoId ? parseInt(estadoId) : undefined,
    });
    res.json({ ok: true, data: credenciales, mensaje: 'Cuenta demo creada correctamente' });
  } catch (e) {
    console.error('Error creando demo:', e);
    res.status(500).json({ ok: false, error: 'No se pudo crear la demo: ' + e.message });
  }
});

router.post('/campanas/:id/continuar', async (req, res) => {
  const usuario = await query(
    `SELECT u.*, c.subdominio, c.estado_id FROM usuarios u
     JOIN campanas c ON c.id = u.campana_id
     WHERE u.campana_id = $1 AND u.rol = 'candidato'
     ORDER BY u.creado_en LIMIT 1`,
    [req.params.id]
  );
  if (!usuario.rows[0]) return res.status(404).json({ ok: false, error: 'Esta campaña no tiene un usuario candidato' });

  const token = generarToken(usuario.rows[0]);
  res.json({ ok: true, data: { token, subdominio: usuario.rows[0].subdominio, nombre: usuario.rows[0].nombre } });
});

router.delete('/codigos-acceso/:id', async (req, res) => {
  await query('DELETE FROM codigos_acceso_campana WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

router.patch('/campanas/:id/renovar', async (req, res) => {
  const meses = parseInt(req.body.meses) || 1;
  if (meses < 1 || meses > 24) return res.status(400).json({ ok: false, error: 'Meses inválido' });

  const resultado = await query(
    `UPDATE campanas SET
       fecha_vencimiento = GREATEST(COALESCE(fecha_vencimiento, now()), now()) + ($1 || ' months')::interval,
       activa = true
     WHERE id=$2 RETURNING *`,
    [meses, req.params.id]
  );
  if (!resultado.rows[0]) return res.status(404).json({ ok: false, error: 'No encontrada' });
  await query(`INSERT INTO admin_bitacora (campana_id, nombre_campana, accion, detalle) VALUES ($1,$2,'renovada',$3)`,
    [req.params.id, resultado.rows[0].nombre_candidato, `+${meses} mes(es)`]);
  res.json({ ok: true, data: resultado.rows[0] });
});

router.patch('/campanas/:id/pausar', async (req, res) => {
  const resultado = await query(`UPDATE campanas SET activa=false WHERE id=$1 RETURNING *`, [req.params.id]);
  if (!resultado.rows[0]) return res.status(404).json({ ok: false, error: 'No encontrada' });
  await query(`INSERT INTO admin_bitacora (campana_id, nombre_campana, accion, detalle) VALUES ($1,$2,'pausada',$3)`,
    [req.params.id, resultado.rows[0].nombre_candidato, req.body.motivo || null]);
  res.json({ ok: true, data: resultado.rows[0] });
});

router.patch('/campanas/:id/reactivar', async (req, res) => {
  const resultado = await query(`UPDATE campanas SET activa=true WHERE id=$1 RETURNING *`, [req.params.id]);
  if (!resultado.rows[0]) return res.status(404).json({ ok: false, error: 'No encontrada' });
  await query(`INSERT INTO admin_bitacora (campana_id, nombre_campana, accion, detalle) VALUES ($1,$2,'reactivada',NULL)`,
    [req.params.id, resultado.rows[0].nombre_candidato]);
  res.json({ ok: true, data: resultado.rows[0] });
});

router.delete('/campanas/:id', async (req, res) => {
  try {
    const resultado = await query('DELETE FROM campanas WHERE id=$1 RETURNING nombre_candidato', [req.params.id]);
    if (!resultado.rows[0]) return res.status(404).json({ ok: false, error: 'No encontrada' });
    // El id queda en la bitácora: 30 días después se borran sus archivos y respaldos.
    await query(`INSERT INTO admin_bitacora (nombre_campana, accion, detalle) VALUES ($1,'borrada',$2)`, [resultado.rows[0].nombre_candidato, `id:${req.params.id}`]);
    res.json({ ok: true, mensaje: `Campaña de ${resultado.rows[0].nombre_candidato} eliminada. Sus archivos y respaldos se borran solos en 30 días.` });
  } catch (e) {
    console.error('Error borrando campaña:', e);
    res.status(500).json({ ok: false, error: 'No se pudo borrar la campaña. Puede tener datos relacionados que lo impiden.' });
  }
});

router.get('/bitacora', async (req, res) => {
  const resultado = await query('SELECT * FROM admin_bitacora ORDER BY creado_en DESC LIMIT 100');
  res.json({ ok: true, data: resultado.rows });
});

router.post('/reparar-lista-nominal', async (req, res) => {
  try {
    const actualizadas = await repararListaNominal();
    res.json({ ok: true, actualizadas, mensaje: `${actualizadas} secciones actualizadas con su lista nominal real` });
  } catch (e) {
    console.error('Error reparando lista nominal:', e);
    res.status(500).json({ ok: false, error: 'No se pudo reparar: ' + e.message });
  }
});

/**
 * 🆕 POST /api/admin/cargar-resultados-historicos
 * Carga los resultados históricos de CUALQUIER tipo de elección y
 * año — pensado para 2027 y adelante. Solo necesitas subir el
 * archivo con el formato correcto a backend/datos-origen/ antes de
 * tocar el botón.
 */
router.post('/cargar-resultados-historicos', async (req, res) => {
  const { tipoEleccion, anio } = req.body;
  if (!tipoEleccion || !anio) return res.status(400).json({ ok: false, error: 'Falta tipoEleccion o anio' });
  try {
    const resultado = await cargarResultadosHistoricosGenerico(tipoEleccion, anio);
    res.json({ ok: true, ...resultado, mensaje: `✅ ${resultado.filas} filas cargadas desde ${resultado.archivo}` });
  } catch (e) {
    console.error('Error cargando resultados históricos:', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * 🆕 GET /api/admin/resumen-datos/:estadoId
 * Cuántas secciones, afiliados, y qué cobertura de resultados
 * históricos ya tienes cargada — para la pantalla de "Carga de Datos
 * por Estado" (así se ve de un vistazo qué falta, sin tener que ir a
 * revisar la base directamente).
 */
router.get('/resumen-datos/:estadoId', async (req, res) => {
  const estadoId = parseInt(req.params.estadoId);
  const secciones = await query(`SELECT COUNT(*) as total FROM secciones WHERE estado_id=$1`, [estadoId]);
  const afiliados = await query(
    `SELECT COUNT(*) as total FROM usuarios u JOIN campanas c ON c.id=u.campana_id WHERE c.estado_id=$1 AND u.rol='voluntario'`,
    [estadoId]
  ).catch(() => ({ rows: [{ total: 0 }] }));
  const porTipo = await query(
    `SELECT rh.tipo_eleccion, rh.anio, COUNT(DISTINCT rh.seccion_id) as secciones_con_dato
     FROM resultados_historicos rh
     JOIN secciones s ON s.id = rh.seccion_id
     WHERE s.estado_id=$1
     GROUP BY rh.tipo_eleccion, rh.anio
     ORDER BY rh.anio DESC, rh.tipo_eleccion`,
    [estadoId]
  );
  res.json({
    ok: true,
    data: {
      total_secciones: parseInt(secciones.rows[0].total),
      total_afiliados: parseInt(afiliados.rows[0]?.total || 0),
      resultados_por_tipo: porTipo.rows.map((r) => ({ ...r, secciones_con_dato: parseInt(r.secciones_con_dato) })),
    },
  });
});

/**
 * 🆕 POST /api/admin/subir-resultados-historicos
 * Sube un CSV con resultados electorales por sección (columnas:
 * seccion,partido,votos — lista_nominal opcional) y los carga a
 * resultados_historicos. Pensado para 2027: en vez de subir un
 * archivo JS al repositorio, se sube el CSV directo desde esta
 * pantalla, sin tocar GitHub ni código.
 */
router.post('/subir-resultados-historicos', upload.single('archivo'), async (req, res) => {
  const { estado_id, tipo_eleccion, anio } = req.body;
  if (!req.file) return res.status(400).json({ ok: false, error: 'No se recibió ningún archivo' });
  if (!estado_id || !tipo_eleccion || !anio) return res.status(400).json({ ok: false, error: 'Falta estado_id, tipo_eleccion o anio' });

  const texto = req.file.buffer.toString('utf-8');
  const lineas = texto.split(/\r?\n/).filter((l) => l.trim());
  const encabezado = lineas[0].toLowerCase().split(',').map((c) => c.trim());
  const idxSeccion = encabezado.indexOf('seccion');
  const idxPartido = encabezado.indexOf('partido');
  const idxVotos = encabezado.indexOf('votos');
  const idxListaNominal = encabezado.indexOf('lista_nominal');
  const idxEntidad = encabezado.indexOf('entidad');

  if (idxSeccion === -1 || idxPartido === -1 || idxVotos === -1) {
    return res.status(400).json({ ok: false, error: 'El CSV debe tener las columnas: seccion,partido,votos (lista_nominal es opcional)' });
  }

  // 🆕 CARGA EN BLOQUES — antes se hacían 2 consultas por cada fila: un
  // archivo del Estado de México (50 mil filas) tardaba más de una hora y
  // la página se quedaba "subiendo" sin terminar. Ahora: 1 consulta para
  // traer todas las secciones del estado, y se guardan de mil en mil
  // filas. El mismo archivo tarda segundos.
  const mapaSecciones = await mapaDeSecciones(estado_id, idxEntidad !== -1);
  const filas = []; const listas = new Map();
  let errores = 0;
  for (const linea of lineas.slice(1)) {
    const cols = linea.split(',').map((c) => c.trim());
    const numeroSeccion = parseInt(cols[idxSeccion]);
    const partido = cols[idxPartido]?.toLowerCase().slice(0, 20);
    const votos = parseInt(cols[idxVotos]);
    const ent = idxEntidad !== -1 ? parseInt(cols[idxEntidad]) : estado_id;
    const seccionId = mapaSecciones.get(`${ent}|${numeroSeccion}`);
    if (isNaN(numeroSeccion) || !partido || isNaN(votos) || !seccionId) { errores++; continue; }
    filas.push([seccionId, partido, votos]);
    if (idxListaNominal !== -1 && cols[idxListaNominal]) {
      const ln = parseInt(cols[idxListaNominal]);
      if (!isNaN(ln)) listas.set(seccionId, ln);
    }
  }

  // Si el archivo repite sección+partido, se suma (no truena el bloque).
  const unicas = new Map();
  for (const [sid, partido, votos] of filas) {
    const k = `${sid}|${partido}`;
    unicas.set(k, [sid, partido, (unicas.get(k)?.[2] || 0) + votos]);
  }
  const lista = [...unicas.values()];
  let cargadas = 0;
  for (let k = 0; k < lista.length; k += 1000) {
    const bloque = lista.slice(k, k + 1000);
    await query(
      `INSERT INTO resultados_historicos (seccion_id, tipo_eleccion, anio, partido, votos)
       SELECT s, $1::varchar, $2::smallint, p, v FROM unnest($3::int[], $4::text[], $5::int[]) AS t(s, p, v)
       ON CONFLICT (seccion_id, tipo_eleccion, anio, partido) DO UPDATE SET votos=EXCLUDED.votos`,
      [tipo_eleccion, parseInt(anio), bloque.map((x) => x[0]), bloque.map((x) => x[1]), bloque.map((x) => x[2])]
    );
    cargadas += bloque.length;
  }
  const ids = [...listas.keys()];
  for (let k = 0; k < ids.length; k += 2000) {
    const b = ids.slice(k, k + 2000);
    await query(
      `UPDATE secciones s SET lista_nominal = t.ln FROM unnest($1::int[], $2::int[]) AS t(id, ln) WHERE s.id = t.id`,
      [b, b.map((id) => listas.get(id))]
    );
  }
  const seccionesActualizadas = ids.length;

  res.json({
    ok: true,
    mensaje: `✅ ${cargadas} filas cargadas, ${seccionesActualizadas} secciones con lista nominal actualizada, ${errores} filas ${idxEntidad !== -1 ? 'de secciones que aún no existen en el sistema (estados sin cartografía cargada)' : 'con error'}.`,
  });
});

/**
 * POST /api/admin/resultados-ine/zip   (campo "archivo" = ZIP del INE; "modo" = vista | cargar)
 * Recibe el ZIP tal como se descarga del INE (ej. AGS_PEL_2024.zip), reconoce las elecciones
 * locales que trae (ayuntamientos, diputaciones, gubernatura) y carga los votos por SECCIÓN
 * en resultados_historicos. Solo cantidades agregadas: nunca datos de personas.
 * Con modo=vista solo revisa y cuenta; con modo=cargar guarda.
 */
const uploadZipIne = multer({ storage: multer.memoryStorage(), limits: { fileSize: 120 * 1024 * 1024 } });
router.post('/resultados-ine/zip', uploadZipIne.single('archivo'), async (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, error: 'No se recibió ningún archivo.' });
  const cargar = req.body?.modo === 'cargar';
  let paquete;
  try { paquete = leerPaqueteIne(req.file.buffer); }
  catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
  const cacheMapas = new Map(); const nombresEstado = new Map();
  let mapaNacional = null;
  const elecciones = [];
  for (const el of paquete.elecciones) {
    const esNacional = el.estadosEnArchivo > 1;
    let mapa, etiquetaEstado, estadosConDatos = null;
    if (esNacional) {
      // Archivo de todo el país (presidencia): se reparte cada fila a su estado.
      if (!mapaNacional) mapaNacional = await mapaDeSecciones(null, true);
      mapa = mapaNacional;
      estadosConDatos = new Set(el.filas.filter((f) => mapa.has(`${f.estado}|${f.seccion}`)).map((f) => f.estado)).size;
      etiquetaEstado = `Nacional (${estadosConDatos} de ${el.estadosEnArchivo} estados con cartografía cargada)`;
    } else {
      if (!cacheMapas.has(el.estadoId)) {
        cacheMapas.set(el.estadoId, await mapaDeSecciones(el.estadoId, false));
        const n = await query('SELECT nombre FROM estados WHERE id=$1', [el.estadoId]);
        nombresEstado.set(el.estadoId, n.rows[0]?.nombre || `Estado ${el.estadoId}`);
      }
      mapa = cacheMapas.get(el.estadoId);
      etiquetaEstado = nombresEstado.get(el.estadoId);
    }
    const existentes = el.filas.filter((f) => mapa.has(`${f.estado}|${f.seccion}`)).length;
    let guardado = null;
    if (cargar && existentes) guardado = await guardarEleccion(el, mapa, query);
    elecciones.push({
      tipo: el.tipo, nombre: nombreTipo(el.tipo), anio: el.anio, estado_id: esNacional ? null : el.estadoId, estado: etiquetaEstado,
      secciones_en_archivo: el.filas.length, secciones_que_existen: existentes, filas_sin_seccion: el.errores,
      partidos: el.partidos.length, votos_no_cuadran: el.desbalance, filas_guardadas: guardado ? guardado.cargadas : null,
    });
  }
  res.json({ ok: true, data: { modo: cargar ? 'cargar' : 'vista', archivo: req.file.originalname, elecciones, avisos: paquete.avisos, archivos_ignorados: paquete.ignorados } });
});

/**
 * 🆕 POST /api/admin/subir-demografia
 * Perfil demográfico por sección (Censo INEGI 2020, lista nominal por
 * sexo del INE, etc.). CSV con la columna "seccion" y cualquier número
 * de columnas numéricas (ej. pobtot,p_18a24,graproes,ln_mujeres...).
 * Se MEZCLA con lo que ya había: subir el Censo y luego el archivo de
 * sexo no borra uno al otro. Son datos agregados (cantidades), nunca
 * datos de personas.
 */
async function asegurarTablaDemografia() {
  await query(`CREATE TABLE IF NOT EXISTS demografia_seccion (
    seccion_id INTEGER PRIMARY KEY REFERENCES secciones(id) ON DELETE CASCADE,
    datos JSONB NOT NULL DEFAULT '{}'::jsonb,
    actualizado_en TIMESTAMPTZ DEFAULT now()
  )`);
  await query('ALTER TABLE demografia_seccion ENABLE ROW LEVEL SECURITY');
}
router.post('/subir-demografia', upload.single('archivo'), async (req, res) => {
  const { estado_id } = req.body;
  if (!req.file) return res.status(400).json({ ok: false, error: 'No se recibió ningún archivo' });
  if (!estado_id) return res.status(400).json({ ok: false, error: 'Falta el estado' });
  try {
    const lineas = req.file.buffer.toString('utf-8').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
    const encabezado = lineas[0].toLowerCase().split(',').map((c) => c.trim());
    const idxSeccion = encabezado.indexOf('seccion');
    const idxEntidad = encabezado.indexOf('entidad');
    if (idxSeccion === -1) return res.status(400).json({ ok: false, error: 'El CSV debe tener la columna "seccion"' });
    const campos = encabezado.map((c, i) => (i !== idxSeccion && i !== idxEntidad && /^[a-z][a-z0-9_]{0,39}$/.test(c) ? c : null));
    if (campos.filter(Boolean).length === 0) return res.status(400).json({ ok: false, error: 'El CSV no trae columnas de datos' });
    if (campos.filter(Boolean).length > 80) return res.status(400).json({ ok: false, error: 'Máximo 80 columnas de datos' });

    await asegurarTablaDemografia();
    const mapaSecciones = await mapaDeSecciones(estado_id, idxEntidad !== -1);
    const porSeccion = new Map(); let errores = 0;
    for (const linea of lineas.slice(1)) {
      const cols = linea.split(',').map((c) => c.trim());
      const ent = idxEntidad !== -1 ? parseInt(cols[idxEntidad]) : estado_id;
      const sid = mapaSecciones.get(`${ent}|${parseInt(cols[idxSeccion])}`);
      if (!sid) { errores++; continue; }
      const datos = porSeccion.get(sid) || {};
      campos.forEach((c, i) => {
        if (!c) return;
        const v = parseFloat(cols[i]);
        if (Number.isFinite(v)) datos[c] = v;
      });
      porSeccion.set(sid, datos);
    }
    const ids = [...porSeccion.keys()];
    for (let k = 0; k < ids.length; k += 1000) {
      const b = ids.slice(k, k + 1000);
      await query(
        `INSERT INTO demografia_seccion (seccion_id, datos)
         SELECT s, d FROM unnest($1::int[], $2::jsonb[]) AS t(s, d)
         ON CONFLICT (seccion_id) DO UPDATE SET datos = demografia_seccion.datos || EXCLUDED.datos, actualizado_en = now()`,
        [b, b.map((id) => JSON.stringify(porSeccion.get(id)))]
      );
    }
    res.json({ ok: true, mensaje: `✅ Perfil demográfico cargado en ${ids.length} secciones (${campos.filter(Boolean).length} datos por sección). ${errores} filas ${idxEntidad !== -1 ? 'de secciones de estados sin cartografía cargada' : 'sin sección válida'}.` });
  } catch (e) {
    console.error('Error cargando demografía:', e);
    res.status(500).json({ ok: false, error: 'Error al cargar el archivo de demografía' });
  }
});

/**
 * 🆕 POST /api/admin/importar-calles-inegi
 * Descarga el catálogo de vialidades del INEGI para Tlaxcala y lo
 * carga a la base — un botón, sin necesitar Shell de Render (que
 * requiere plan de pago). Puede tardar varios minutos; el frontend
 * debe avisar que no se cierre la pestaña mientras corre.
 */
router.post('/importar-calles-inegi', async (req, res) => {
  try {
    // 🆕 Ahora acepta el estado desde el frontend — si no se manda,
    // sigue funcionando igual que antes (Tlaxcala por defecto).
    const estadoId = req.body.estado_id ? parseInt(req.body.estado_id) : 29;
    const resultado = await importarCallesInegi(estadoId);
    if (!resultado.ok) {
      return res.status(422).json(resultado); // capa no detectada — trae el listado para ajustar
    }
    res.json(resultado);
  } catch (e) {
    console.error('Error importando calles del INEGI:', e);
    res.status(500).json({ ok: false, error: 'No se pudo importar: ' + e.message });
  }
});

/**
 * 🆕 POST /api/admin/generar-casillas-oficiales
 * Genera de golpe las casillas estimadas para las 634 secciones del
 * estado (regla INE: 1 casilla por cada 750 electores o fracción) —
 * un catálogo de referencia ESTATAL, independiente de cualquier
 * campaña, para que la numeración (B, C1, C2...) sea consistente sin
 * importar qué campaña la consulte. Seguro de correr más de una vez
 * — no duplica lo que ya existe.
 */
router.post('/generar-casillas-oficiales', async (req, res) => {
  try {
    // 🆕 Ahora acepta el estado desde el frontend — antes SIEMPRE
    // generaba solo las de Tlaxcala (estado_id=29 fijo), sin importar
    // qué se le pidiera.
    const estadoId = req.body.estado_id ? parseInt(req.body.estado_id) : 29;
    const secciones = await query(
      `SELECT id, numero, lista_nominal FROM secciones WHERE estado_id=$1 AND lista_nominal > 0`,
      [estadoId]
    );

    let creadas = 0, secccionesProcesadas = 0;
    for (const s of secciones.rows) {
      secccionesProcesadas++;
      const sugeridas = Math.ceil(Math.max(1, s.lista_nominal || 0) / 750);
      const personasEstimadas = Math.round(s.lista_nominal / sugeridas);
      const nombresCasilla = ['B', ...Array.from({ length: Math.max(0, sugeridas - 1) }, (_, i) => `C${i + 1}`)];

      for (const numero of nombresCasilla) {
        const resultado = await query(
          `INSERT INTO casillas_oficiales_estado (seccion_id, numero, lista_nominal_seccion, personas_estimadas)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (seccion_id, numero) DO NOTHING RETURNING id`,
          [s.id, numero, s.lista_nominal, personasEstimadas]
        );
        if (resultado.rows[0]) creadas++;
      }
    }

    res.json({
      ok: true,
      mensaje: `${creadas} casillas nuevas generadas en ${secccionesProcesadas} secciones (las que ya existían no se duplicaron).`,
      creadas, secccionesProcesadas,
    });
  } catch (e) {
    console.error('Error generando casillas oficiales:', e);
    res.status(500).json({ ok: false, error: 'No se pudo generar: ' + e.message });
  }
});

router.get('/respaldos/:campanaId', async (req, res) => {
  const lista = await listarRespaldos(req.params.campanaId);
  res.json({ ok: true, data: lista });
});

router.get('/respaldos/:campanaId/descargar/:archivo', async (req, res) => {
  try {
    const url = await generarLinkDescarga(req.params.campanaId, req.params.archivo);
    res.json({ ok: true, url });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'No se pudo generar el link: ' + e.message });
  }
});

router.get('/solicitudes-restauracion', async (req, res) => {
  const r = await query(
    `SELECT s.*, c.nombre_candidato, u.nombre as solicitado_por_nombre FROM solicitudes_restauracion s
     JOIN campanas c ON c.id = s.campana_id
     LEFT JOIN usuarios u ON u.id = s.solicitado_por
     WHERE s.estado='pendiente' ORDER BY s.creado_en DESC`
  );
  res.json({ ok: true, data: r.rows });
});

router.post('/solicitar-restauracion', async (req, res) => {
  const { campana_id, fecha_respaldo } = req.body;
  if (!campana_id || !fecha_respaldo) return res.status(400).json({ ok: false, error: 'Falta campana_id o fecha_respaldo' });
  const resultado = await query(
    `INSERT INTO solicitudes_restauracion (campana_id, fecha_respaldo, solicitado_por_admin, aprobado_admin)
     VALUES ($1,$2,true,true) RETURNING *`,
    [campana_id, fecha_respaldo]
  );
  res.status(201).json({ ok: true, data: resultado.rows[0], mensaje: 'Solicitud creada — falta que el candidato la apruebe de su lado.' });
});

router.post('/aprobar-restauracion/:id', async (req, res) => {
  const solicitud = await query('SELECT * FROM solicitudes_restauracion WHERE id=$1', [req.params.id]);
  if (!solicitud.rows[0]) return res.status(404).json({ ok: false, error: 'Solicitud no encontrada' });
  if (solicitud.rows[0].estado !== 'pendiente') return res.status(400).json({ ok: false, error: 'Esta solicitud ya fue procesada' });

  await query('UPDATE solicitudes_restauracion SET aprobado_admin=true WHERE id=$1', [req.params.id]);
  const actualizada = (await query('SELECT * FROM solicitudes_restauracion WHERE id=$1', [req.params.id])).rows[0];

  if (actualizada.aprobado_candidato && actualizada.aprobado_admin) {
    try {
      await ejecutarRestauracion(req.params.id);
      return res.json({ ok: true, mensaje: '✅ Restauración completada.' });
    } catch (e) {
      return res.status(500).json({ ok: false, error: 'Error al restaurar: ' + e.message });
    }
  }
  res.json({ ok: true, mensaje: 'Aprobado de tu lado — falta la aprobación del candidato.' });
});

/**
 * 🆕 POST /api/admin/migrar-geometria-secciones
 * Migración de UNA SOLA VEZ: copia la geometría del archivo estático
 * secciones_tlaxcala.geojson hacia la columna secciones.geometria.
 * Después de esto, la base de datos es la fuente de verdad — no el
 * archivo — y cualquier estado nuevo sigue el mismo patrón sin
 * necesitar un archivo .geojson por estado.
 */
router.post('/migrar-geometria-secciones', async (req, res) => {
  try {
    const fs = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const rutaArchivo = path.join(__dirname, '../db/secciones_tlaxcala.geojson');
    const geo = JSON.parse(fs.readFileSync(rutaArchivo, 'utf-8'));

    let migradas = 0, sinCoincidencia = 0;
    for (const feat of geo.features) {
      const numero = feat.properties.seccion;
      const resultado = await query(
        `UPDATE secciones SET geometria=$1::jsonb WHERE estado_id=29 AND numero=$2`,
        [JSON.stringify(feat.geometry), numero]
      );
      if (resultado.rowCount > 0) migradas++;
      else sinCoincidencia++;
    }

    res.json({ ok: true, mensaje: `✅ ${migradas} secciones migradas a la base de datos, ${sinCoincidencia} sin coincidencia.`, migradas, sinCoincidencia });
  } catch (e) {
    console.error('Error migrando geometría:', e);
    res.status(500).json({ ok: false, error: 'No se pudo migrar: ' + e.message });
  }
});

/**
 * 🆕 POST /api/admin/importar-cartografia-estado
 * LA HERRAMIENTA ÚNICA — reemplaza a "Importar Estado Nuevo" +
 * "Importar geometría" (que hacían esto en 2 pasos) Y a "Expandir a
 * Otro Estado" (que tenía pantalla pero nunca tuvo backend real).
 *
 * Un solo archivo GeoJSON de secciones (el que ya bajaste del INE y
 * convertiste con mapshaper.org) trae todo lo necesario en sus
 * propiedades — no hace falta armar un CSV aparte. Detecta solo los
 * nombres de columna más comunes que usa el INE (varían según año y
 * estado), así que no depende de que alguien le diga a mano cómo se
 * llama cada campo.
 */
const CAMPOS_SECCION = ['seccion', 'SECCION', 'Seccion', 'SECCION_', 'NUM_SECCIO', 'seccion_'];
const CAMPOS_MUNICIPIO_NOMBRE = ['municipio', 'MUNICIPIO', 'Municipio', 'NOM_MUN', 'NOMBRE_MUN', 'nom_mun'];
const CAMPOS_MUNICIPIO_CLAVE = ['municipio_clave_ine', 'CVE_MUN', 'cve_mun', 'MUN', 'mun', 'clave_municipio'];
const CAMPOS_DISTRITO_LOCAL = ['distrito_local', 'DISTRITO_L', 'DTO_LOCAL', 'DTO_LOC', 'distrito_loc', 'DISTRITO_LOC'];
const CAMPOS_DISTRITO_FEDERAL = ['distrito_federal', 'DISTRITO_F', 'DTO_FEDERAL', 'DTO_FED', 'distrito_fed', 'DISTRITO_FED'];
const CAMPOS_LISTA_NOMINAL = ['lista_nominal', 'LISTA_NOM', 'LN', 'ln'];

function primerCampoQueExista(propiedades, nombresPosibles) {
  for (const nombre of nombresPosibles) {
    if (propiedades[nombre] !== undefined && propiedades[nombre] !== null && propiedades[nombre] !== '') return propiedades[nombre];
  }
  return null;
}

// 🆕 NUEVO — esta es la corrección real del bug que dañó los
// municipios de Tlaxcala Y de Baja California Sur: cuando el archivo
// GeoJSON no trae el nombre del municipio bajo ninguna de las llaves
// de CAMPOS_MUNICIPIO_NOMBRE, a veces trae en su lugar una CLAVE o
// CÓDIGO numérico bajo una llave que por coincidencia SÍ está en esa
// lista (por ejemplo, un campo llamado "municipio" con el número "3"
// en vez del nombre "La Paz"). Antes, ese número se aceptaba tal
// cual como si fuera el nombre real, y se creaba (o se le cambiaban
// las secciones) a un municipio llamado literalmente "3" — eso fue
// EXACTAMENTE lo que pasó: terminaron secciones completas de
// Tlaxcala y de BCS colgadas de municipios con nombres como "1", "2",
// "3"... en vez de sus nombres reales, y por eso no se veían bien en
// el mapa ni en los selectores de Estructura/Demo.
//
// Ahora, si lo que se detectó como "nombre del municipio" es
// puramente un número, se rechaza — se prefiere DETENERSE y pedir
// ayuda (mostrando las propiedades reales del archivo, como ya hacía
// este endpoint cuando no detectaba nada) que crear datos corruptos
// en silencio.
function esNombreDeMunicipioValido(valor) {
  return valor !== null && valor !== undefined && !/^\s*\d+\s*$/.test(String(valor));
}

// 🆕 NUEVO — esto es lo que rompió el mapa de Baja California Sur: el
// archivo GeoJSON que se subió traía las coordenadas en METROS (una
// proyección tipo UTM), no en grados de latitud/longitud (WGS84), que
// es lo único que Leaflet/el mapa saben leer. El importador antes lo
// aceptaba tal cual sin fijarse, guardaba las coordenadas "malas" en
// la base de datos, y el mapa tronaba después (pantalla en blanco o
// error de "Invalid LatLng"), sin que hubiera ninguna pista clara de
// por qué. Ahora se revisa la PRIMERA coordenada del archivo antes de
// guardar nada: un punto real en México siempre tiene una longitud
// entre -118 y -86 aprox. y una latitud entre 14 y 33 aprox. — muy
// lejos de cifras como 570,987 o 2,671,746 (que sí son válidas en
// metros, pero no en grados). Si no cuadra, se rechaza el archivo
// completo ANTES de tocar la base de datos, con un mensaje que dice
// exactamente qué corregir en mapshaper.org.
function coordenadasParecenLatLngValidas(geometry) {
  if (!geometry?.coordinates) return false;
  let punto = geometry.coordinates;
  // Baja hasta encontrar el primer par [lng, lat], sin importar si es
  // Polygon, MultiPolygon o cualquier otro nivel de anidamiento.
  while (Array.isArray(punto) && Array.isArray(punto[0])) punto = punto[0];
  const [lng, lat] = punto;
  if (typeof lng !== 'number' || typeof lat !== 'number') return false;
  // Rango generoso de todo México (con margen), no solo un estado.
  return lng >= -120 && lng <= -84 && lat >= 12 && lat <= 34;
}

router.post('/importar-cartografia-estado', upload.single('geojson'), async (req, res) => {
  const { estado_id } = req.body;
  if (!estado_id) return res.status(400).json({ ok: false, error: 'Falta estado_id' });
  if (!req.file) return res.status(400).json({ ok: false, error: 'No se recibió el archivo GeoJSON' });

  let geo;
  try {
    geo = JSON.parse(req.file.buffer.toString('utf-8'));
  } catch (e) {
    return res.status(400).json({ ok: false, error: 'El archivo no es un GeoJSON válido' });
  }
  if (!geo.features || geo.features.length === 0) {
    return res.status(400).json({ ok: false, error: 'El archivo no tiene "features" — no parece un GeoJSON de secciones' });
  }
  // 🆕 NUEVO — ver coordenadasParecenLatLngValidas() arriba. Se
  // detiene aquí, antes de guardar nada, en vez de corromper la
  // cartografía del estado y que el mapa truene después.
  if (!coordenadasParecenLatLngValidas(geo.features[0].geometry)) {
    return res.status(422).json({
      ok: false,
      error: 'Las coordenadas de este archivo NO están en latitud/longitud (parecen estar en metros — otra proyección, como UTM). El mapa no puede usarlas así.',
      sugerencia: 'Vuelve a exportar el archivo en mapshaper.org: sube el shapefile completo (los 4 archivos juntos: .shp, .shx, .dbf y OBLIGATORIO el .prj — sin el .prj mapshaper no sabe en qué proyección viene), y antes de exportar escribe en la consola de mapshaper: proj wgs84 — luego exporta como GeoJSON. Eso convierte las coordenadas a latitud/longitud, que es lo único que este sistema puede usar.',
    });
  }

  // 🆕 BLINDAJE "ARCHIVO DE OTRO ESTADO" — esto es lo que destruyó el
  // mapa de Tlaxcala el 21-sep-2026: se subió el archivo de Baja
  // California Sur con Tlaxcala seleccionado en el selector de estado,
  // y el importador sobrescribió 535 secciones de Tlaxcala con
  // polígonos de BCS (porque los números de sección coinciden entre
  // estados) y creó municipios "La Paz", "Los Cabos"... dentro de
  // Tlaxcala. Ahora se revisan DOS cosas antes de tocar la base:
  //
  // 1) Si el archivo trae la clave de entidad del INE (casi todos los
  //    archivos oficiales la traen: "entidad", "ENTIDAD", "CVE_ENT"),
  //    tiene que coincidir con el estado elegido.
  // 2) Si el estado YA tiene secciones con mapa, el archivo nuevo tiene
  //    que caer en la misma zona geográfica (a menos de ~2.5 grados del
  //    centro del mapa que ya existe). Un archivo de otro estado cae
  //    a cientos de kilómetros y se rechaza.
  const CAMPOS_ENTIDAD = ['entidad', 'ENTIDAD', 'Entidad', 'CVE_ENT', 'cve_ent', 'ENT', 'estado_id'];
  const entidadArchivo = primerCampoQueExista(geo.features[0].properties || {}, CAMPOS_ENTIDAD);
  if (entidadArchivo !== null && parseInt(entidadArchivo) !== parseInt(estado_id)) {
    return res.status(422).json({
      ok: false,
      error: `Este archivo es del estado con clave INE ${parseInt(entidadArchivo)}, pero seleccionaste el estado ${estado_id}. No se guardó nada.`,
      sugerencia: 'Revisa el selector de estado en el panel antes de subir el archivo — elige el estado al que de verdad pertenece la cartografía.',
    });
  }
  const centroExistente = await query(
    `SELECT AVG((geometria->'coordinates'->0->0->>0)::float) AS lng,
            AVG((geometria->'coordinates'->0->0->>1)::float) AS lat
     FROM secciones WHERE estado_id=$1 AND geometria IS NOT NULL AND geometria->>'type'='Polygon'`,
    [estado_id]
  );
  const centro = centroExistente.rows[0];
  if (centro?.lng !== null && centro?.lng !== undefined) {
    let punto = geo.features[0].geometry.coordinates;
    while (Array.isArray(punto) && Array.isArray(punto[0])) punto = punto[0];
    const distanciaGrados = Math.hypot(punto[0] - centro.lng, punto[1] - centro.lat);
    if (distanciaGrados > 2.5) {
      return res.status(422).json({
        ok: false,
        error: 'Este archivo está en una zona geográfica muy lejana al mapa que ya tiene este estado — parece ser la cartografía de OTRO estado. No se guardó nada para no dañar el mapa actual.',
        sugerencia: 'Revisa que el estado seleccionado en el panel sea el correcto antes de volver a subir el archivo.',
      });
    }
  }

  // Muestra las propiedades reales del primer elemento si algo
  // esencial no se detecta — así no hay que adivinar a ciegas.
  const propiedadesEjemplo = geo.features[0].properties;
  const seccionDetectada = primerCampoQueExista(propiedadesEjemplo, CAMPOS_SECCION);
  const municipioDetectado = primerCampoQueExista(propiedadesEjemplo, CAMPOS_MUNICIPIO_NOMBRE);
  if (seccionDetectada === null || municipioDetectado === null) {
    return res.status(422).json({
      ok: false,
      error: 'No se pudo detectar automáticamente el número de sección o el nombre del municipio en este archivo.',
      propiedadesDeEjemplo: propiedadesEjemplo,
      sugerencia: 'Copia y pega estas propiedades en el chat — con eso se agregan los nombres de columna que falten.',
    });
  }
  // 🆕 NUEVO — ver esNombreDeMunicipioValido() arriba.
  if (!esNombreDeMunicipioValido(municipioDetectado)) {
    return res.status(422).json({
      ok: false,
      error: `El campo que se detectó como nombre del municipio en realidad es un número ("${municipioDetectado}"), no un nombre real — probablemente es una clave o código, no el nombre del municipio. Para evitar crear municipios corruptos (esto ya pasó antes), el proceso se detiene aquí.`,
      propiedadesDeEjemplo: propiedadesEjemplo,
      sugerencia: 'Copia y pega estas propiedades en el chat — dime cuál llave sí trae el nombre real del municipio (por ejemplo "NOM_MUNICIP" o algo similar) y la agrego a la lista de nombres reconocidos.',
    });
  }

  const municipiosCache = {};
  let municipiosCreados = 0, seccionesCreadas = 0, errores = 0;

  for (const feat of geo.features) {
    const p = feat.properties;
    const numeroSeccion = primerCampoQueExista(p, CAMPOS_SECCION);
    const municipioNombre = primerCampoQueExista(p, CAMPOS_MUNICIPIO_NOMBRE);
    const municipioClaveExplicita = primerCampoQueExista(p, CAMPOS_MUNICIPIO_CLAVE);
    const distritoLocal = primerCampoQueExista(p, CAMPOS_DISTRITO_LOCAL);
    const distritoFederal = primerCampoQueExista(p, CAMPOS_DISTRITO_FEDERAL);
    const listaNominal = primerCampoQueExista(p, CAMPOS_LISTA_NOMINAL);

    // 🆕 NUEVO — misma protección, pero por cada sección (no solo con
    // el primer elemento): si esta sección en particular no trae un
    // nombre de municipio válido, se descarta en vez de crear basura.
    if (numeroSeccion === null || !municipioNombre || !esNombreDeMunicipioValido(municipioNombre)) { errores++; continue; }

    try {
      let municipioId = municipiosCache[municipioNombre];
      if (!municipioId) {
        if (municipioClaveExplicita) {
          // El archivo sí trae la clave oficial del municipio — se usa tal cual.
          const creado = await query(
            `INSERT INTO municipios (nombre, clave_ine, estado_id) VALUES ($1,$2,$3)
             ON CONFLICT (estado_id, clave_ine) DO UPDATE SET nombre=EXCLUDED.nombre RETURNING id`,
            [municipioNombre, parseInt(municipioClaveExplicita), estado_id]
          );
          municipioId = creado.rows[0].id;
        } else {
          // Sin clave explícita — se busca por nombre, o se crea con
          // la siguiente clave disponible para no inventar duplicados.
          const existente = await query('SELECT id FROM municipios WHERE estado_id=$1 AND nombre=$2', [estado_id, municipioNombre]);
          if (existente.rows[0]) {
            municipioId = existente.rows[0].id;
          } else {
            const siguienteClave = await query('SELECT COALESCE(MAX(clave_ine),0)+1 as siguiente FROM municipios WHERE estado_id=$1', [estado_id]);
            const creado = await query(
              `INSERT INTO municipios (nombre, clave_ine, estado_id) VALUES ($1,$2,$3) RETURNING id`,
              [municipioNombre, siguienteClave.rows[0].siguiente, estado_id]
            );
            municipioId = creado.rows[0].id;
          }
        }
        municipiosCache[municipioNombre] = municipioId;
        municipiosCreados++;
      }

      await query(
        `INSERT INTO secciones (estado_id, numero, municipio_id, distrito_local, distrito_federal, lista_nominal, geometria)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (estado_id, numero) DO UPDATE SET
           municipio_id=EXCLUDED.municipio_id,
           distrito_local=COALESCE(EXCLUDED.distrito_local, secciones.distrito_local),
           distrito_federal=COALESCE(EXCLUDED.distrito_federal, secciones.distrito_federal),
           lista_nominal=COALESCE(EXCLUDED.lista_nominal, secciones.lista_nominal),
           geometria=EXCLUDED.geometria`,
        [estado_id, parseInt(numeroSeccion), municipioId,
         distritoLocal !== null ? parseInt(distritoLocal) : null,
         distritoFederal !== null ? parseInt(distritoFederal) : null,
         listaNominal !== null ? parseInt(listaNominal) : null,
         JSON.stringify(feat.geometry)]
      );
      seccionesCreadas++;
    } catch (e) { errores++; }
  }

  res.json({
    ok: true,
    mensaje: `✅ ${municipiosCreados} municipios y ${seccionesCreadas} secciones (con geometría) cargadas de un solo archivo. ${errores} filas con datos insuficientes.`,
    municipiosCreados, seccionesCreadas, errores,
  });
});

/**
 * 🆕 GET /api/admin/leads-comerciales
 * Prospectos que usaron el Cotizador público — con el precio EXACTO
 * que ya vieron, para que cuando te escriban por WhatsApp sepas de
 * inmediato qué les mostraste, sin tener que adivinar ni preguntar.
 */
router.get('/leads-comerciales', async (req, res) => {
  await asegurarTablaCotizaciones();
  const resultado = await query(
    `SELECT l.*, e.nombre as estado_nombre,
            (SELECT c.token FROM cotizaciones_publicas c WHERE c.lead_id::text = l.id::text ORDER BY c.id DESC LIMIT 1) AS cotizacion_token,
            (SELECT c.plan FROM cotizaciones_publicas c WHERE c.lead_id::text = l.id::text ORDER BY c.id DESC LIMIT 1) AS cotizacion_plan,
            (SELECT c.vista_en FROM cotizaciones_publicas c WHERE c.lead_id::text = l.id::text ORDER BY c.id DESC LIMIT 1) AS cotizacion_vista_en
     FROM leads_comerciales l
     LEFT JOIN estados e ON e.id = l.estado_id
     ORDER BY l.contactado ASC, l.creado_en DESC`
  );
  res.json({ ok: true, data: resultado.rows });
});

router.patch('/leads-comerciales/:id/contactado', async (req, res) => {
  await query('UPDATE leads_comerciales SET contactado=true WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

// ═══════════════════════════════════════════════════════════════
// 🆕 UBICACIÓN DE CASILLAS — listado oficial del INE (Excel o CSV)
// ═══════════════════════════════════════════════════════════════

/** Lee un Excel/CSV y regresa los registros útiles de todas sus hojas. Los nombres de personas se descartan. */
async function leerListadoCasillas(file) {
  const libro = new ExcelJS.Workbook();
  const nombre = String(file.originalname || '').toLowerCase();
  if (nombre.endsWith('.csv')) await libro.csv.read(Readable.from(file.buffer));
  else await libro.xlsx.load(file.buffer);
  const todos = { registros: [], rechazadas: [], duplicadas: 0, entidades: new Set(), hojasLeidas: 0, error: null };
  const vistos = new Set();
  libro.eachSheet((hoja) => {
    const filas = [];
    hoja.eachRow({ includeEmpty: false }, (fila) => {
      const celdas = [];
      fila.eachCell({ includeEmpty: true }, (celda, n) => { celdas[n - 1] = celda.text; });
      filas.push(celdas);
    });
    const r = filasDeTabla(filas);
    if (r.error) { todos.error = todos.error || r.error; return; }
    todos.hojasLeidas++;
    for (const reg of r.registros) {
      const clave = `${reg.seccion}|${reg.numero}`;
      if (vistos.has(clave)) { todos.duplicadas++; continue; }
      vistos.add(clave);
      todos.registros.push(reg);
    }
    todos.rechazadas.push(...r.rechazadas);
    todos.duplicadas += r.duplicadas || 0;
    (r.entidades || []).forEach((e) => todos.entidades.add(e));
  });
  if (todos.hojasLeidas > 0) todos.error = null;
  todos.entidades = [...todos.entidades];
  return todos;
}

async function prepararImportacionCasillas(req) {
  const estadoId = parseInt(req.body.estado_id, 10);
  if (!Number.isInteger(estadoId)) return { status: 400, error: 'Falta elegir el estado.' };
  if (!req.file) return { status: 400, error: 'No se recibió el archivo.' };
  const est = await query('SELECT nombre FROM estados WHERE id=$1', [estadoId]);
  if (!est.rows[0]) return { status: 404, error: 'Estado no encontrado.' };
  let lectura;
  try { lectura = await leerListadoCasillas(req.file); } catch (e) {
    return { status: 400, error: 'No pude abrir el archivo. Debe ser Excel (.xlsx) o CSV. Si es un PDF, conviértelo primero a Excel.' };
  }
  if (lectura.error) return { status: 422, error: lectura.error };
  if (lectura.registros.length === 0) return { status: 422, error: 'El archivo no trae casillas reconocibles.' };
  const secs = await query('SELECT numero FROM secciones WHERE estado_id=$1', [estadoId]);
  const validacion = validarContraEstado({ registros: lectura.registros, entidades: lectura.entidades, seccionesDelEstado: new Set(secs.rows.map((r) => r.numero)), nombreEstado: est.rows[0].nombre });
  if (!validacion.ok) return { status: 422, error: validacion.error };
  return { estadoId, nombreEstado: est.rows[0].nombre, lectura, validacion };
}

router.post('/casillas-ine/vista-previa', upload.single('archivo'), async (req, res) => {
  const p = await prepararImportacionCasillas(req);
  if (p.error) return res.status(p.status).json({ ok: false, error: p.error });
  const { lectura, validacion } = p;
  res.json({
    ok: true,
    data: {
      estado: p.nombreEstado,
      casillas: lectura.registros.length,
      secciones: new Set(lectura.registros.map((r) => r.seccion)).size,
      hojas: lectura.hojasLeidas,
      rechazadas: lectura.rechazadas.length,
      duplicadas: lectura.duplicadas,
      secciones_que_existen: validacion.existentes,
      muestra: lectura.registros.slice(0, 8),
      ejemplos_rechazadas: lectura.rechazadas.slice(0, 8),
    },
  });
});

router.post('/casillas-ine/importar', upload.single('archivo'), async (req, res) => {
  const anio = parseInt(req.body.anio, 10);
  if (!Number.isInteger(anio) || anio < 2015 || anio > 2035) return res.status(400).json({ ok: false, error: 'El año del proceso electoral no es válido.' });
  const p = await prepararImportacionCasillas(req);
  if (p.error) return res.status(p.status).json({ ok: false, error: p.error });
  await guardarListado(p.estadoId, anio, p.lectura.registros, `Listado INE ${anio}`);
  const inicio = await iniciarGeocodificacion(p.estadoId);
  res.status(201).json({ ok: true, data: { guardadas: p.lectura.registros.length, ubicacion_en_curso: inicio.iniciado }, mensaje: `${p.lectura.registros.length} casillas guardadas. Ya se están ubicando en el mapa, una por segundo.` });
});

router.post('/casillas-ine/geocodificar', async (req, res) => {
  const estadoId = parseInt(req.body.estado_id, 10);
  if (!Number.isInteger(estadoId)) return res.status(400).json({ ok: false, error: 'Falta el estado.' });
  const r = await iniciarGeocodificacion(estadoId);
  res.json({ ok: true, data: r });
});

router.get('/casillas-ine/estado', async (req, res) => {
  const estadoId = parseInt(req.query.estado_id, 10);
  if (!Number.isInteger(estadoId)) return res.status(400).json({ ok: false, error: 'Falta el estado.' });
  await asegurarTablaCasillasIne();
  res.json({ ok: true, data: { listados: await resumenListado(estadoId), proceso: estadoDelProceso() } });
});

export default router;
