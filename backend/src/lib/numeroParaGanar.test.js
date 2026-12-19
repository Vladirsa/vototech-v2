// Pruebas del cálculo central. Para correrlas: node --test backend/test
process.env.DB_HOST ||= 'localhost';
import test from 'node:test';
import assert from 'node:assert/strict';
const { calcularSeccion, clasificarPorMargen, factorDeParticipacion, partidosDelCandidato } = await import('./numeroParaGanar.js');

test('gana con mayoría relativa: 42% contra 24% NO es déficit histórico', () => {
  const r = calcularSeccion({ votos: { morena: 426, pri: 243, pan: 137, mc: 92, pvem: 52, pt: 28, prd: 22 }, partidos: ['morena'], listaNominal: 1600 });
  assert.equal(r.gana, true);
  assert.equal(r.rival_principal, 'pri');
  assert.equal(r.margen_pts, 18.3);
  assert.equal(r.prioridad, 'consolidar');
  assert.equal(r.numero_para_ganar, Math.floor(243 * 1.05) + 1); // 256, no 501 (la mitad más uno)
  assert.ok(r.voto_historico_esperado > r.numero_para_ganar);
});

test('la coalición suma sus partidos y el rival es el más votado de fuera', () => {
  const votos = { pri: 400, morena: 300, pvem: 150, pt: 60, pan: 50 };
  const solo = calcularSeccion({ votos, partidos: ['morena'] });
  const coal = calcularSeccion({ votos, partidos: ['morena', 'pvem', 'pt'] });
  assert.equal(solo.gana, false);
  assert.equal(coal.gana, true);
  assert.equal(coal.votos_propios, 510);
  assert.equal(coal.rival_principal, 'pri');
});

test('los promovidos no se suman al voto histórico y el avance usa solo comprometidos', () => {
  const votos = { pri: 500, morena: 300 };
  const sin = calcularSeccion({ votos, partidos: ['morena'], comprometidos: 0 });
  const con = calcularSeccion({ votos, partidos: ['morena'], comprometidos: 200 });
  assert.equal(sin.numero_para_ganar, con.numero_para_ganar); // la meta no cambia
  assert.equal(sin.voto_historico_esperado, con.voto_historico_esperado);
  assert.equal(con.votos_asegurados, 130); // 200 × 0.65
  assert.equal(con.faltan_votos, con.numero_para_ganar - 130);
  assert.equal(sin.avance_pct, 0);
});

test('la participación esperada reduce el número para ganar', () => {
  const f = factorDeParticipacion({ totalVotosReferencia: 6000, listaNominalTotal: 10000, participacionEsperadaPct: 52 });
  assert.equal(f.participacionReferenciaPct, 60);
  assert.ok(Math.abs(f.factor - 0.8667) < 0.001);
  const a = calcularSeccion({ votos: { pri: 600, morena: 500 }, partidos: ['morena'] });
  const b = calcularSeccion({ votos: { pri: 600, morena: 500 }, partidos: ['morena'], factorParticipacion: f.factor });
  assert.ok(b.numero_para_ganar < a.numero_para_ganar);
  assert.equal(factorDeParticipacion({ totalVotosReferencia: 6000, listaNominalTotal: 10000, participacionEsperadaPct: null }).factor, 1);
});

test('categorías por margen, incluida "disputa" en ambos sentidos', () => {
  assert.equal(clasificarPorMargen(3), 'disputa');
  assert.equal(clasificarPorMargen(-4.9), 'disputa');
  assert.equal(clasificarPorMargen(12), 'consolidar');
  assert.equal(clasificarPorMargen(-8), 'critica');
  assert.equal(clasificarPorMargen(-15), 'recuperable');
  assert.equal(clasificarPorMargen(-30), 'perdida');
});

test('casos límite: sección sin votos, meta topada a la lista nominal, partidos sin duplicar', () => {
  const vacia = calcularSeccion({ votos: {}, partidos: ['morena'] });
  assert.equal(vacia.numero_para_ganar, 1);
  assert.equal(vacia.margen_pts, 0);
  const chica = calcularSeccion({ votos: { pri: 900, morena: 50 }, partidos: ['morena'], listaNominal: 1000 });
  assert.equal(chica.meta_promovidos, 1000);
  assert.deepEqual(partidosDelCandidato({ partido: 'MORENA', coalicion: ['pvem', 'morena', 'pt'] }), ['morena', 'pvem', 'pt']);
  assert.deepEqual(partidosDelCandidato({ partido: 'pri', coalicion: null }), ['pri']);
});

test('rival en coalición: se suman sus partidos, salvo que un tercero sea mayor', () => {
  const votos = { pri: 300, pan: 250, morena: 500, mc: 100 };
  const sin = calcularSeccion({ votos, partidos: ['morena'] });
  const con = calcularSeccion({ votos, partidos: ['morena'], partidosRival: ['pri', 'pan'] });
  assert.equal(sin.gana, true);
  assert.equal(con.gana, false);
  assert.equal(con.votos_rival, 550);
  assert.equal(con.rival_principal, 'pri+pan');
  const tercero = calcularSeccion({ votos: { pri: 100, pan: 50, mc: 400, morena: 300 }, partidos: ['morena'], partidosRival: ['pri', 'pan'] });
  assert.equal(tercero.rival_principal, 'mc');
});
