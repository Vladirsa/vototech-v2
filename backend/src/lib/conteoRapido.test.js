import { test } from 'node:test';
import assert from 'node:assert/strict';
import { combinacionesDeCoalicion, repartirPorPartido, votosDelBloque, resumirConteo } from './conteoRapido.js';

test('combinaciones de una coalición de 3: la completa primero y 4 en total', () => {
  assert.deepEqual(combinacionesDeCoalicion(['morena', 'pt', 'pvem']), ['morena+pt+pvem', 'morena+pt', 'morena+pvem', 'pt+pvem']);
  assert.deepEqual(combinacionesDeCoalicion(['morena']), []);
  assert.equal(combinacionesDeCoalicion(['a', 'b', 'c', 'd']).length, 11);
});

test('reparto INE: partes iguales y el sobrante al de más votos propios', () => {
  assert.deepEqual(repartirPorPartido({ morena: 100, pt: 10, 'morena+pt': 7 }), { morena: 104, pt: 13 });
  // 10 entre 3 = 3 a cada uno, sobra 1 → al de más votos propios (pvem)
  assert.deepEqual(repartirPorPartido({ morena: 5, pt: 2, pvem: 9, 'morena+pt+pvem': 10 }), { morena: 8, pt: 5, pvem: 13 });
  // 11 entre 3 = 3 y sobran 2 → a los dos con más votos propios
  assert.deepEqual(repartirPorPartido({ morena: 50, pt: 2, pvem: 9, 'morena+pt+pvem': 11 }), { morena: 54, pt: 5, pvem: 13 });
});

test('el reparto no crea ni pierde votos', () => {
  const casilla = { morena: 120, pt: 14, pvem: 22, 'morena+pt+pvem': 17, 'morena+pt': 5, 'pt+pvem': 3, pan: 80, pri: 60, 'pan+pri': 9, no_registrados: 1 };
  const antes = Object.values(casilla).reduce((a, b) => a + b, 0);
  const despues = Object.values(repartirPorPartido(casilla)).reduce((a, b) => a + b, 0);
  assert.equal(despues, antes);
});

test('al candidato le cuentan sus partidos y todas sus combinaciones, no las ajenas', () => {
  const casilla = { morena: 120, pt: 14, pvem: 22, 'morena+pt+pvem': 17, 'morena+pt': 5, pan: 80, 'pan+pri': 9, 'morena+pan': 4 };
  assert.equal(votosDelBloque(casilla, ['morena', 'pt', 'pvem']), 178);
  assert.equal(votosDelBloque(casilla, ['morena']), 120);
});

test('resumen: candidato en coalición contra coalición rival configurada', () => {
  const casillas = [
    { votos: { morena: 100, pt: 10, 'morena+pt': 6, pan: 70, pri: 50, 'pan+pri': 8, mc: 30 }, nulos: 4 },
    { votos: { morena: 90, pt: 12, pan: 75, pri: 40, 'pan+pri': 5, mc: 20 }, nulos: 6 },
  ];
  const r = resumirConteo({ casillas, partidos: ['morena', 'pt'], partidosRival: ['pan', 'pri'] });
  assert.equal(r.candidato.votos, 218);
  assert.equal(r.candidato.votos_rival, 248);
  assert.equal(r.candidato.rival, 'pan+pri');
  assert.equal(r.candidato.diferencia_votos, -30);
  assert.equal(r.total_votos, 526);
  assert.equal(r.total_nulos, 10);
  assert.equal(Object.values(r.votos_por_partido).reduce((a, b) => a + b, 0), 516);
});

test('resumen: sin rival configurado, el rival es el contrincante más votado (con sus combinaciones)', () => {
  const casillas = [{ votos: { morena: 100, pan: 70, pri: 50, 'pan+pri': 40, mc: 90, no_registrados: 200 }, nulos: 0 }];
  const r = resumirConteo({ casillas, partidos: ['morena'], partidosRival: null });
  assert.equal(r.candidato.rival, 'pan');      // 70 + 40 de la combinación = 110 > mc 90
  assert.equal(r.candidato.votos_rival, 110);
  assert.equal(r.candidato.diferencia_votos, -10);
});

test('sin coalición y sin casillas no truena', () => {
  const r = resumirConteo({ casillas: [], partidos: ['morena'], partidosRival: null });
  assert.equal(r.total_votos, 0);
  assert.equal(r.candidato.votos, 0);
  assert.equal(r.candidato.rival, null);
});
