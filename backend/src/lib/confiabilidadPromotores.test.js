import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluarTopeSeccion, mensajeTope, telefonoSospechoso, horaLocal, diaLocal, maxEnVentana,
  telefonosCompartidos, metricasDePromotor, evaluarPromotor, enlaceVigente, primerNombre,
} from './confiabilidadPromotores.js';

// Fecha en hora de México (UTC-6, sin horario de verano desde 2022).
const mx = (iso) => new Date(`${iso}-06:00`);

test('tope por sección: el ejemplo del usuario (100 registrados, sección de 80)', () => {
  const ev = evaluarTopeSeccion({ promovidos: 100, listaNominal: 80 });
  assert.equal(ev.nivel, 'tope');
  assert.match(mensajeTope(ev, 157), /No puede haber más promovidos que electores/);
});

test('tope por sección: aviso desde el 60 %, bloqueo al llegar al 100 %, sin dato no bloquea', () => {
  assert.equal(evaluarTopeSeccion({ promovidos: 10, listaNominal: 100 }).nivel, 'ok');
  assert.equal(evaluarTopeSeccion({ promovidos: 60, listaNominal: 100 }).nivel, 'aviso');
  assert.equal(evaluarTopeSeccion({ promovidos: 99, listaNominal: 100 }).nivel, 'aviso');
  assert.equal(evaluarTopeSeccion({ promovidos: 100, listaNominal: 100 }).nivel, 'tope');
  assert.equal(evaluarTopeSeccion({ promovidos: 500, listaNominal: 0 }).nivel, 'sin_dato');
  assert.equal(evaluarTopeSeccion({ promovidos: 5, listaNominal: null }).nivel, 'sin_dato');
});

test('teléfonos con pinta de inventados', () => {
  assert.equal(telefonoSospechoso('5555555555'), true);
  assert.equal(telefonoSospechoso('1234567890'), true);
  assert.equal(telefonoSospechoso('123456'), true);
  assert.equal(telefonoSospechoso('2411234567'), true); // contiene escalera 1234567
  assert.equal(telefonoSospechoso('241 118 4096'), false);
  assert.equal(telefonoSospechoso('+52 961 118 4096'), false);
  assert.equal(telefonoSospechoso(''), false);
});

test('hora y día local en la zona de la campaña', () => {
  assert.equal(horaLocal(mx('2026-12-20T23:30:00')), 23);
  assert.equal(horaLocal(mx('2026-12-20T00:10:00')), 0);
  assert.equal(diaLocal(mx('2026-12-20T23:30:00')), '2026-12-20');
});

test('ventana deslizante: cuántos registros caben en 10 minutos', () => {
  const base = mx('2026-12-20T10:00:00').getTime();
  const min = (n) => base + n * 60000;
  assert.equal(maxEnVentana([min(0), min(1), min(2), min(30)], 10 * 60000), 3);
  assert.equal(maxEnVentana([], 10 * 60000), 0);
  assert.equal(maxEnVentana([min(0), min(11)], 10 * 60000), 1);
});

test('teléfonos compartidos entre varios promovidos de la campaña', () => {
  const filas = [
    { registrado_por: 'a', telefono: '2411184096' },
    { registrado_por: 'a', telefono: '241-118-4096' },
    { registrado_por: 'b', telefono: '(241) 118 4096' },
    { registrado_por: 'b', telefono: '2419990000' },
  ];
  const r = telefonosCompartidos(filas);
  assert.equal(r.get('a'), 2);
  assert.equal(r.get('b'), 1);
});

// Filas de un promotor honesto: 12 capturas en 3 días, de día, cerca y con GPS.
function promotorHonesto() {
  const filas = [];
  for (let d = 0; d < 3; d++) {
    for (let i = 0; i < 4; i++) {
      filas.push({
        creado_en: mx(`2026-12-${15 + d}T1${i}:${10 + i * 7}:00`),
        distancia_verificacion_metros: 40 + i * 10, promotor_lat: 17.5,
        telefono: `24111${d}${i}${i + 1}${d}${i}9`, verificacion_estado: 'sin_verificar',
      });
    }
  }
  return filas;
}

test('promotor honesto: semáforo verde', () => {
  const ev = evaluarPromotor(metricasDePromotor(promotorHonesto()));
  assert.equal(ev.semaforo, 'verde');
  assert.ok(ev.indicadores.length >= 4);
  assert.ok(ev.indicadores.every((i) => i.formula && i.detalle));
});

test('promotor con pocos registros: sin datos (no se acusa a nadie)', () => {
  const ev = evaluarPromotor(metricasDePromotor(promotorHonesto().slice(0, 3)));
  assert.equal(ev.semaforo, 'sin_datos');
});

test('promotor que captura desde su casa: lejos de las direcciones → rojo', () => {
  const filas = promotorHonesto().map((f) => ({ ...f, distancia_verificacion_metros: 4200 }));
  const ev = evaluarPromotor(metricasDePromotor(filas));
  assert.equal(ev.semaforo, 'rojo');
  assert.equal(ev.indicadores.find((i) => i.clave === 'distancia').nivel, 'rojo');
});

test('ráfaga imposible: 25 capturas en 10 minutos y de madrugada', () => {
  const filas = [];
  for (let i = 0; i < 25; i++) {
    filas.push({
      creado_en: new Date(mx('2026-12-18T02:00:00').getTime() + i * 20000 + i * 7), // una cada ~20 s, con milisegundos distintos
      distancia_verificacion_metros: 30, promotor_lat: 17.5, telefono: `24111${String(10000 + i * 37).slice(0, 5)}`,
    });
  }
  // separar los segundos: que no parezca importación (≥5 en el mismo segundo)
  const ev = evaluarPromotor(metricasDePromotor(filas));
  const rafaga = ev.indicadores.find((i) => i.clave === 'rafaga');
  assert.equal(rafaga.nivel, 'rojo');
  assert.equal(ev.indicadores.find((i) => i.clave === 'nocturno').nivel, 'amarillo');
  assert.equal(ev.indicadores.find((i) => i.clave === 'un_dia').nivel, 'amarillo');
  assert.equal(ev.semaforo, 'rojo');
});

test('una importación masiva NO cuenta como ráfaga del promotor', () => {
  const mismoInstante = mx('2026-12-18T10:00:00');
  const filas = promotorHonesto();
  for (let i = 0; i < 300; i++) {
    filas.push({ creado_en: mismoInstante, telefono: `24122${String(10000 + i * 31).slice(0, 5)}`, distancia_verificacion_metros: null, promotor_lat: null });
  }
  const m = metricasDePromotor(filas);
  assert.equal(m.importados, 300);
  assert.equal(m.capturas, 12);
  assert.equal(evaluarPromotor(m).semaforo, 'verde');
});

test('promovidos que dicen "no me registraron" → rojo (la señal más fuerte)', () => {
  const filas = promotorHonesto().map((f, i) => ({
    ...f, verificacion_estado: i < 3 ? 'negado' : i < 5 ? 'confirmado' : 'enviado',
  }));
  const ev = evaluarPromotor(metricasDePromotor(filas));
  const c = ev.indicadores.find((i) => i.clave === 'confirmacion');
  assert.equal(c.nivel, 'rojo');
  assert.equal(ev.semaforo, 'rojo');
});

test('mucha gente sin contestar es solo amarillo, no acusa', () => {
  const filas = promotorHonesto().map((f, i) => ({ ...f, verificacion_estado: i === 0 ? 'confirmado' : 'no_contesta' }));
  const ev = evaluarPromotor(metricasDePromotor(filas));
  assert.equal(ev.indicadores.find((i) => i.clave === 'confirmacion').nivel, 'amarillo');
  assert.equal(ev.semaforo, 'amarillo');
});

test('teléfonos falsos en bloque → rojo', () => {
  const filas = promotorHonesto().map((f, i) => ({ ...f, telefono: i < 6 ? '5555555555' : f.telefono }));
  const ev = evaluarPromotor(metricasDePromotor(filas, 0));
  assert.equal(ev.indicadores.find((i) => i.clave === 'telefonos').nivel, 'rojo');
});

test('enlace de confirmación: vigente 14 días', () => {
  const hoy = Date.now();
  assert.equal(enlaceVigente(new Date(hoy - 3 * 86400000), hoy), true);
  assert.equal(enlaceVigente(new Date(hoy - 15 * 86400000), hoy), false);
  assert.equal(enlaceVigente(null, hoy), false);
});

test('solo el primer nombre se muestra en la página pública', () => {
  assert.equal(primerNombre('  María Fernanda López Cruz '), 'María');
  assert.equal(primerNombre(''), '');
});
