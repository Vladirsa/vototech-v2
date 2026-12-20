import { query } from '../db/pool.js';

/**
 * 🛡️ CONTROL DE CALIDAD DE PROMOVIDOS
 *
 * Para que el candidato tenga promovidos REALES y no listas infladas.
 * Tres candados:
 *   1) Tope por sección  — no pueden existir más promovidos que electores.
 *   2) Confirmación del promovido — la persona dice "sí, me registraron".
 *   3) Semáforo del promotor — patrones raros en cómo captura.
 *
 * Todo lo de aquí es lógica PURA (sin base de datos) salvo
 * `asegurarColumnasControl`, para poder probarla y explicarla: cada
 * indicador muestra su fórmula y su valor. Un semáforo rojo NO acusa a
 * nadie: dice "revisa a esta persona", y la decisión es de un humano.
 */

// ── Umbrales (en un solo lugar para poder afinarlos con datos reales) ──
export const UMBRALES = {
  tope: { aviso: 0.6, bloqueo: 1.0 },            // % de la lista nominal de la sección
  distanciaLejanaMetros: 500,                    // mismo umbral que ya usaba el sistema
  minimoParaEvaluar: 5,                          // con menos registros no se califica
  distancia: { amarillo: 0.3, rojo: 0.6 },       // % de capturas lejanas
  sinGps: { amarillo: 0.5 },                     // % de capturas sin GPS del celular
  rafaga: { ventanaMin: 10, amarillo: 10, rojo: 20 }, // registros en 10 min
  nocturno: { desde: 22, hasta: 6, amarillo: 0.2, minimo: 3 },
  unSoloDia: { minimo: 20, proporcion: 0.8 },
  telefonos: { amarillo: 0.15, rojo: 0.3, minimo: 3 },
  negados: { minimoRojo: 2, proporcionRojo: 0.2 },
  confirmacionBaja: { enviadosMinimo: 10, tasaAmarillo: 0.15 },
  zonaHoraria: 'America/Mexico_City',
};

// ═════════════ CANDADO 1 — TOPE POR SECCIÓN ═════════════

/**
 * ¿Cuántos promovidos son "demasiados" para una sección?
 * Si no hay lista nominal (0 o vacío) no se puede evaluar: nunca se bloquea.
 */
export function evaluarTopeSeccion({ promovidos, listaNominal }) {
  const total = Number(promovidos) || 0;
  const lista = Number(listaNominal) || 0;
  if (lista <= 0) return { nivel: 'sin_dato', porcentaje: null, promovidos: total, listaNominal: 0 };
  const porcentaje = total / lista;
  let nivel = 'ok';
  if (porcentaje >= UMBRALES.tope.bloqueo) nivel = 'tope';
  else if (porcentaje >= UMBRALES.tope.aviso) nivel = 'aviso';
  return { nivel, porcentaje, promovidos: total, listaNominal: lista };
}

/** Texto para mostrar a la persona que intenta registrar. */
export function mensajeTope(ev, seccionNumero) {
  const pct = Math.round(ev.porcentaje * 100);
  if (ev.nivel === 'tope') {
    return `La sección ${seccionNumero} tiene ${ev.listaNominal} electores y ya hay ${ev.promovidos} promovidos registrados (${pct}%). No puede haber más promovidos que electores: avisa a tu coordinador para revisar los registros de esa sección.`;
  }
  return `Aviso: en la sección ${seccionNumero} ya hay ${ev.promovidos} promovidos de ${ev.listaNominal} electores (${pct}%). Es una cifra muy alta; tu coordinador va a revisar la sección.`;
}

// ═════════════ CANDADO 3 — SEMÁFORO DEL PROMOTOR ═════════════

/** Solo dígitos. */
export function soloDigitos(tel) {
  return String(tel || '').replace(/\D/g, '');
}

/** Teléfono con pinta de inventado: muy corto, todos iguales o escalera. */
export function telefonoSospechoso(tel) {
  const d = soloDigitos(tel);
  if (!d) return false;
  if (d.length < 10) return true;
  const ultimos = d.slice(-10);
  if (/^(\d)\1{6,}$/.test(ultimos)) return true;
  if (/(0123456|1234567|2345678|3456789|9876543|8765432|7654321|6543210)/.test(ultimos)) return true;
  return false;
}

/** Hora local (0-23) de una fecha, en la zona de la campaña. */
export function horaLocal(fecha, zona = UMBRALES.zonaHoraria) {
  const partes = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: zona }).format(new Date(fecha));
  return parseInt(partes, 10) % 24;
}

/** Día local (AAAA-MM-DD) de una fecha, en la zona de la campaña. */
export function diaLocal(fecha, zona = UMBRALES.zonaHoraria) {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: zona }).format(new Date(fecha));
}

/** Máximo de registros dentro de cualquier ventana de `ventanaMs` (ventana deslizante). */
export function maxEnVentana(marcasMs, ventanaMs) {
  const t = [...marcasMs].sort((a, b) => a - b);
  let mejor = 0;
  let i = 0;
  for (let j = 0; j < t.length; j++) {
    while (t[j] - t[i] > ventanaMs) i++;
    mejor = Math.max(mejor, j - i + 1);
  }
  return mejor;
}

/**
 * Los registros de una IMPORTACIÓN masiva comparten la misma fecha exacta
 * y no dicen nada de cómo trabaja un promotor: se separan de las capturas.
 * @returns {Set<number>} marcas de tiempo (ms) que son de importación
 */
export function marcasDeImportacion(filas) {
  const porSegundo = new Map();
  for (const f of filas) {
    const s = Math.floor(new Date(f.creado_en).getTime() / 1000);
    porSegundo.set(s, (porSegundo.get(s) || 0) + 1);
  }
  const masivos = new Set();
  for (const [s, n] of porSegundo) if (n >= 5) masivos.add(s);
  return masivos;
}

/**
 * Cuántos promovidos de CADA promotor tienen un teléfono que aparece en
 * más de 2 registros de la campaña (se comparte demasiado).
 * @param filas [{registrado_por, telefono}] de TODA la campaña (o su alcance)
 */
export function telefonosCompartidos(filas, maximoPermitido = 2) {
  const conteo = new Map();
  for (const f of filas) {
    const d = soloDigitos(f.telefono).slice(-10);
    if (d.length >= 7) conteo.set(d, (conteo.get(d) || 0) + 1);
  }
  const porPromotor = new Map();
  for (const f of filas) {
    const d = soloDigitos(f.telefono).slice(-10);
    if (d.length >= 7 && conteo.get(d) > maximoPermitido) {
      porPromotor.set(f.registrado_por, (porPromotor.get(f.registrado_por) || 0) + 1);
    }
  }
  return porPromotor;
}

/**
 * Convierte las filas de UN promotor en números que se pueden evaluar.
 * @param filas [{creado_en, distancia_verificacion_metros, promotor_lat, telefono, verificacion_estado, verificacion_resuelta_en}]
 * @param compartidos cuántos de sus teléfonos se repiten en la campaña (de telefonosCompartidos)
 */
export function metricasDePromotor(filas, compartidos = 0) {
  const masivos = marcasDeImportacion(filas);
  const capturas = filas.filter((f) => !masivos.has(Math.floor(new Date(f.creado_en).getTime() / 1000)));
  const m = {
    total: filas.length,
    capturas: capturas.length,
    importados: filas.length - capturas.length,
    conDistancia: 0, lejanas: 0, sinGps: 0,
    nocturnos: 0, diasActivos: 0, maxEnUnDia: 0, maxRafaga: 0,
    telefonosRaros: 0, telefonosCompartidos: compartidos,
    verificacion: { enviados: 0, confirmados: 0, negados: 0, noContesta: 0, sinVerificar: 0 },
  };
  const porDia = new Map();
  for (const f of capturas) {
    if (f.distancia_verificacion_metros != null) {
      m.conDistancia++;
      if (f.distancia_verificacion_metros > UMBRALES.distanciaLejanaMetros) m.lejanas++;
    }
    if (f.promotor_lat == null) m.sinGps++;
    const h = horaLocal(f.creado_en);
    if (h >= UMBRALES.nocturno.desde || h < UMBRALES.nocturno.hasta) m.nocturnos++;
    const d = diaLocal(f.creado_en);
    porDia.set(d, (porDia.get(d) || 0) + 1);
  }
  for (const f of filas) {
    if (telefonoSospechoso(f.telefono) && f.telefono) m.telefonosRaros++;
    const e = f.verificacion_estado || 'sin_verificar';
    if (e === 'confirmado') { m.verificacion.confirmados++; m.verificacion.enviados++; }
    else if (e === 'negado') { m.verificacion.negados++; m.verificacion.enviados++; }
    else if (e === 'enviado') m.verificacion.enviados++;
    else if (e === 'no_contesta') { m.verificacion.noContesta++; m.verificacion.enviados++; }
    else m.verificacion.sinVerificar++;
  }
  m.diasActivos = porDia.size;
  m.maxEnUnDia = Math.max(0, ...porDia.values());
  m.maxRafaga = maxEnVentana(capturas.map((f) => new Date(f.creado_en).getTime()), UMBRALES.rafaga.ventanaMin * 60 * 1000);
  return m;
}

const pct = (x) => `${Math.round(x * 100)}%`;
const ORDEN = { verde: 0, amarillo: 1, rojo: 2 };

/**
 * Califica a un promotor. Devuelve el semáforo y la lista de indicadores,
 * cada uno con su fórmula, para poder explicarle al coordinador por qué.
 */
export function evaluarPromotor(m) {
  if (m.total < UMBRALES.minimoParaEvaluar) {
    return { semaforo: 'sin_datos', indicadores: [], resumen: `Aún tiene pocos registros (${m.total}) para calificarlo.` };
  }
  const ind = [];
  const agregar = (clave, nombre, valor, formula, nivel, detalle) => ind.push({ clave, nombre, valor, formula, nivel, detalle });

  // 1) Distancia entre el celular y la dirección capturada.
  if (m.conDistancia >= UMBRALES.minimoParaEvaluar) {
    const p = m.lejanas / m.conDistancia;
    const nivel = p >= UMBRALES.distancia.rojo ? 'rojo' : p >= UMBRALES.distancia.amarillo ? 'amarillo' : 'verde';
    agregar('distancia', 'Captura lejos de la dirección', p,
      `capturas a más de ${UMBRALES.distanciaLejanaMetros} m ÷ capturas con GPS = ${m.lejanas} ÷ ${m.conDistancia}`, nivel,
      nivel === 'verde' ? 'Captura cerca de donde dice que está la persona.' : `${pct(p)} de sus capturas se hicieron lejos de la dirección registrada.`);
  }
  // 2) Sin GPS.
  if (m.capturas >= UMBRALES.minimoParaEvaluar) {
    const p = m.sinGps / m.capturas;
    const nivel = p >= UMBRALES.sinGps.amarillo ? 'amarillo' : 'verde';
    agregar('sin_gps', 'Capturas sin ubicación del celular', p, `capturas sin GPS ÷ capturas = ${m.sinGps} ÷ ${m.capturas}`, nivel,
      nivel === 'verde' ? 'La mayoría trae ubicación.' : `${pct(p)} no trae la ubicación del celular, no se puede comprobar que estuvo ahí.`);
  }
  // 3) Ráfagas.
  {
    const r = m.maxRafaga;
    const nivel = r >= UMBRALES.rafaga.rojo ? 'rojo' : r >= UMBRALES.rafaga.amarillo ? 'amarillo' : 'verde';
    agregar('rafaga', 'Velocidad de captura', r, `máximo de registros en ${UMBRALES.rafaga.ventanaMin} minutos`, nivel,
      nivel === 'verde' ? 'Ritmo normal de captura.' : `Llegó a capturar ${r} personas en ${UMBRALES.rafaga.ventanaMin} minutos; en puerta en puerta es difícil. Si fue en una reunión, debe registrarse como reunión.`);
  }
  // 4) Horario nocturno.
  if (m.capturas >= UMBRALES.minimoParaEvaluar) {
    const p = m.nocturnos / m.capturas;
    const nivel = (p >= UMBRALES.nocturno.amarillo && m.nocturnos >= UMBRALES.nocturno.minimo) ? 'amarillo' : 'verde';
    agregar('nocturno', 'Capturas de noche o madrugada', p, `capturas entre ${UMBRALES.nocturno.desde}:00 y ${UMBRALES.nocturno.hasta}:00 ÷ capturas = ${m.nocturnos} ÷ ${m.capturas}`, nivel,
      nivel === 'verde' ? 'Horarios normales.' : `${pct(p)} de sus capturas son de noche o madrugada.`);
  }
  // 5) Todo en un solo día.
  if (m.capturas >= UMBRALES.unSoloDia.minimo) {
    const p = m.maxEnUnDia / m.capturas;
    const nivel = p >= UMBRALES.unSoloDia.proporcion ? 'amarillo' : 'verde';
    agregar('un_dia', 'Todo en un solo día', p, `registros del día más cargado ÷ capturas = ${m.maxEnUnDia} ÷ ${m.capturas}`, nivel,
      nivel === 'verde' ? 'Trabajo repartido en varios días.' : `${pct(p)} de todo lo que registró fue en un solo día.`);
  }
  // 6) Teléfonos raros o compartidos.
  {
    const malos = m.telefonosRaros + m.telefonosCompartidos;
    const p = m.total ? malos / m.total : 0;
    const nivel = malos >= UMBRALES.telefonos.minimo && p >= UMBRALES.telefonos.rojo ? 'rojo'
      : malos >= UMBRALES.telefonos.minimo && p >= UMBRALES.telefonos.amarillo ? 'amarillo' : 'verde';
    agregar('telefonos', 'Teléfonos inventados o repetidos', p,
      `teléfonos con pinta falsa (${m.telefonosRaros}) + compartidos por más de 2 personas (${m.telefonosCompartidos}) ÷ registros (${m.total})`, nivel,
      nivel === 'verde' ? 'Teléfonos con buena pinta.' : `${malos} registros tienen teléfono con pinta falsa o que se repite mucho.`);
  }
  // 7) Respuestas de los promovidos.
  {
    const v = m.verificacion;
    const respondieron = v.confirmados + v.negados;
    let nivel = 'verde';
    let detalle = respondieron === 0 ? 'Todavía no hay respuestas de sus promovidos.' : `${v.confirmados} confirmaron y ${v.negados} dijeron que no.`;
    if (v.negados >= UMBRALES.negados.minimoRojo && respondieron > 0 && v.negados / respondieron >= UMBRALES.negados.proporcionRojo) {
      nivel = 'rojo';
      detalle = `${v.negados} de ${respondieron} personas que respondieron dicen que NO las registraron. Es la señal más fuerte: revisa.`;
    } else if (v.enviados >= UMBRALES.confirmacionBaja.enviadosMinimo && v.confirmados / v.enviados < UMBRALES.confirmacionBaja.tasaAmarillo) {
      nivel = 'amarillo';
      detalle = `Solo ${v.confirmados} de ${v.enviados} confirmaron. Mucha gente no contesta, pero conviene llamar a algunos.`;
    }
    agregar('confirmacion', 'Confirmación de los promovidos', respondieron ? v.confirmados / respondieron : null,
      `confirmados ÷ respondieron = ${v.confirmados} ÷ ${respondieron}`, nivel, detalle);
  }

  const peor = ind.reduce((a, i) => (ORDEN[i.nivel] > ORDEN[a] ? i.nivel : a), 'verde');
  const rojos = ind.filter((i) => i.nivel === 'rojo').length;
  const amarillos = ind.filter((i) => i.nivel === 'amarillo').length;
  const resumen = peor === 'verde' ? 'Sin señales raras.' : `${rojos ? `${rojos} señal(es) fuerte(s)` : ''}${rojos && amarillos ? ' y ' : ''}${amarillos ? `${amarillos} por revisar` : ''}.`;
  return { semaforo: peor, indicadores: ind, resumen };
}

// ═════════════ CANDADO 2 — CONFIRMACIÓN DEL PROMOVIDO ═════════════

export const ESTADOS_VERIFICACION = ['sin_verificar', 'enviado', 'confirmado', 'negado', 'no_contesta'];
export const DIAS_VIGENCIA_ENLACE = 14;

/** ¿Sigue vigente un enlace de confirmación? */
export function enlaceVigente(enviadaEn, ahora = Date.now()) {
  if (!enviadaEn) return false;
  return ahora - new Date(enviadaEn).getTime() <= DIAS_VIGENCIA_ENLACE * 24 * 3600 * 1000;
}

/** Solo el primer nombre (lo único que se muestra en la página pública). */
export function primerNombre(nombre) {
  return String(nombre || '').trim().split(/\s+/)[0] || '';
}

// ═════════════ BASE DE DATOS (carga perezosa de columnas) ═════════════

let columnasListas = false;
/** Crea las columnas nuevas la primera vez que se necesitan (el usuario no corre SQL). */
export async function asegurarColumnasControl() {
  if (columnasListas) return;
  // Columnas de la verificación de campo (GPS del promotor). Ningún archivo de migración
  // las creaba: si faltaban, el registro de promovidos fallaba. Aquí se aseguran.
  await query(`ALTER TABLE promovidos ADD COLUMN IF NOT EXISTS promotor_lat DOUBLE PRECISION`);
  await query(`ALTER TABLE promovidos ADD COLUMN IF NOT EXISTS promotor_lng DOUBLE PRECISION`);
  await query(`ALTER TABLE promovidos ADD COLUMN IF NOT EXISTS distancia_verificacion_metros INTEGER`);
  await query(`ALTER TABLE promovidos ADD COLUMN IF NOT EXISTS verificacion_estado VARCHAR(15) DEFAULT 'sin_verificar'`);
  await query(`ALTER TABLE promovidos ADD COLUMN IF NOT EXISTS verificacion_token VARCHAR(64)`);
  await query(`ALTER TABLE promovidos ADD COLUMN IF NOT EXISTS verificacion_enviada_en TIMESTAMPTZ`);
  await query(`ALTER TABLE promovidos ADD COLUMN IF NOT EXISTS verificacion_resuelta_en TIMESTAMPTZ`);
  await query(`ALTER TABLE promovidos ADD COLUMN IF NOT EXISTS verificacion_canal VARCHAR(10)`);
  await query(`ALTER TABLE promovidos ADD COLUMN IF NOT EXISTS verificacion_por UUID`);
  await query(`CREATE INDEX IF NOT EXISTS idx_promovidos_verif ON promovidos(campana_id, verificacion_estado)`);
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_promovidos_verif_token ON promovidos(verificacion_token) WHERE verificacion_token IS NOT NULL`);
  columnasListas = true;
}

/** Cuántos promovidos tiene hoy una sección de la campaña, y su lista nominal. */
export async function topeDeSeccion(campanaId, seccionId) {
  const r = await query(
    `SELECT s.numero, s.lista_nominal,
            (SELECT COUNT(*) FROM promovidos p WHERE p.campana_id=$1 AND p.seccion_id=s.id) AS promovidos
     FROM secciones s WHERE s.id=$2`,
    [campanaId, seccionId]
  );
  const f = r.rows[0];
  if (!f) return null;
  return { numero: f.numero, ...evaluarTopeSeccion({ promovidos: Number(f.promovidos), listaNominal: f.lista_nominal }) };
}
