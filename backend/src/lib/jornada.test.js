import { test } from 'node:test';
import assert from 'node:assert/strict';
import { horaDelEvento, resumirJornada } from './jornada.js';

test('hora del aviso: se respeta la del celular si es de las últimas 24 horas', () => {
  const ahora = new Date('2027-06-06T18:00:00Z');
  assert.equal(horaDelEvento('2027-06-06T14:05:00Z', ahora).toISOString(), '2027-06-06T14:05:00.000Z');
});

test('hora del aviso: una fecha del futuro, muy vieja o inválida se cambia por la de ahora', () => {
  const ahora = new Date('2027-06-06T18:00:00Z');
  assert.equal(horaDelEvento('2030-01-01T00:00:00Z', ahora), ahora);
  assert.equal(horaDelEvento('2027-06-01T00:00:00Z', ahora), ahora);
  assert.equal(horaDelEvento('no es fecha', ahora), ahora);
  assert.equal(horaDelEvento(undefined, ahora), ahora);
});

test('resumen de la jornada: abiertas, sin abrir y afluencia por corte', () => {
  const casillas = [
    { id: 'a', abierta_en: 'x', cerrada_en: null, personas_esperadas: 500 },
    { id: 'b', abierta_en: 'x', cerrada_en: 'y', personas_esperadas: 700 },
    { id: 'c', abierta_en: null, cerrada_en: null, personas_esperadas: 600 },
  ];
  const cortes = [
    { casilla_id: 'a', hora: 11, votantes: 100 },
    { casilla_id: 'b', hora: 11, votantes: 140 },
    { casilla_id: 'a', hora: 14, votantes: 250 },
    { casilla_id: 'de-otra-campana', hora: 11, votantes: 9999 }, // no debe contarse
  ];
  const r = resumirJornada(casillas, cortes);
  assert.equal(r.total, 3);
  assert.equal(r.abiertas, 2);
  assert.equal(r.sin_abrir, 1);
  assert.equal(r.cerradas, 1);
  assert.deepEqual(r.cortes[0], { hora: 11, casillas_reportaron: 2, votantes: 240, participacion_pct: 20 });
  assert.deepEqual(r.cortes[1], { hora: 14, casillas_reportaron: 1, votantes: 250, participacion_pct: 50 });
  assert.equal(r.cortes[2].participacion_pct, null);
});
