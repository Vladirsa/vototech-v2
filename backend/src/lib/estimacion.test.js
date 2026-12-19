import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimarFinal } from './conteoRapido.js';

// Generador de números repetible (para que la prueba siempre dé lo mismo).
function azar(semilla) { let x = semilla; return () => { x = (x * 1664525 + 1013904223) % 4294967296; return x / 4294967296; }; }

/** Territorio de 200 secciones: en la referencia el candidato sacó de 20% a 60% según la zona. */
function territorio({ cambioA, cambioR, semilla = 7 }) {
  const rnd = azar(semilla);
  const secciones = [];
  for (let i = 0; i < 200; i++) {
    const ht = 400 + Math.round(rnd() * 600);
    const fuerza = 0.20 + 0.40 * (i / 199);           // de zona débil a zona fuerte
    const ha = Math.round(ht * fuerza), hr = Math.round(ht * (0.75 - fuerza));
    const ruido = () => 1 + (rnd() - 0.5) * 0.16;      // ±8% por sección
    const a = Math.round(ha * cambioA * ruido()), r = Math.round(hr * cambioR * ruido());
    const t = Math.round(a + r + (ht - ha - hr) * ruido());
    secciones.push({ a, r, t, ha, hr, ht });
  }
  const suma = (k) => secciones.reduce((x, s) => x + s[k], 0);
  return { secciones, historico: { a: suma('ha'), r: suma('hr'), t: suma('ht') }, real: ((suma('a') - suma('r')) / suma('t')) * 100 };
}

test('reportando primero las zonas FUERTES: la suma engaña, la estimación no', () => {
  const t = territorio({ cambioA: 0.85, cambioR: 1.15 });           // en realidad pierde
  const fuertes = t.secciones.slice(150);                             // solo sus 50 mejores secciones
  const sumaCruda = ((fuertes.reduce((x, s) => x + s.a, 0) - fuertes.reduce((x, s) => x + s.r, 0)) / fuertes.reduce((x, s) => x + s.t, 0)) * 100;
  const e = estimarFinal({ secciones: fuertes, historico: t.historico, seccionesTerritorio: 200 });
  assert.ok(t.real < 0, 'el resultado real es derrota');
  assert.ok(sumaCruda > 15, `la suma cruda lo pinta ganando con ventaja amplia (${sumaCruda.toFixed(1)})`);
  assert.equal(e.disponible, true);
  assert.ok(Math.abs(e.diferencia_pts - t.real) < 3, `estimación ${e.diferencia_pts} vs real ${t.real.toFixed(1)}`);
  assert.ok(e.diferencia_pts < 0, 'la estimación ya marca que va abajo');
});

test('reportando primero las zonas DÉBILES: tampoco se asusta de más', () => {
  const t = territorio({ cambioA: 1.12, cambioR: 0.92, semilla: 11 }); // en realidad gana
  const debiles = t.secciones.slice(0, 50);
  const e = estimarFinal({ secciones: debiles, historico: t.historico, seccionesTerritorio: 200 });
  assert.ok(t.real > 0);
  assert.ok(Math.abs(e.diferencia_pts - t.real) < 3, `estimación ${e.diferencia_pts} vs real ${t.real.toFixed(1)}`);
});

test('el margen de error cubre el resultado real en la gran mayoría de los casos', () => {
  let cubiertos = 0, total = 0;
  for (let semilla = 1; semilla <= 60; semilla++) {
    const t = territorio({ cambioA: 1.0, cambioR: 1.0, semilla });
    const rnd = azar(semilla * 31);
    const muestra = t.secciones.filter(() => rnd() < 0.2);
    const e = estimarFinal({ secciones: muestra, historico: t.historico, seccionesTerritorio: 200 });
    if (!e.disponible) continue;
    total++;
    if (Math.abs(e.diferencia_pts - t.real) <= e.margen_error_pts + 0.05) cubiertos++;
  }
  assert.ok(total >= 50);
  assert.ok(cubiertos / total >= 0.85, `cubrió ${cubiertos} de ${total}`);
});

test('con todo reportado, la estimación coincide con el resultado real', () => {
  const t = territorio({ cambioA: 1.05, cambioR: 0.97, semilla: 3 });
  const e = estimarFinal({ secciones: t.secciones, historico: t.historico, seccionesTerritorio: 200 });
  assert.ok(Math.abs(e.diferencia_pts - t.real) < 0.11);
});

test('con pocas secciones o sin histórico no inventa nada', () => {
  const t = territorio({ cambioA: 1, cambioR: 1 });
  assert.equal(estimarFinal({ secciones: t.secciones.slice(0, 9), historico: t.historico, seccionesTerritorio: 200 }).disponible, false);
  assert.equal(estimarFinal({ secciones: t.secciones, historico: { a: 0, r: 10, t: 100 }, seccionesTerritorio: 200 }).disponible, false);
  assert.equal(estimarFinal({ secciones: [], historico: null, seccionesTerritorio: 0 }).disponible, false);
});

test('una elección cerrada se reporta como "cerrado", no como ventaja', () => {
  const t = territorio({ cambioA: 1.0, cambioR: 1.0, semilla: 5 });
  // Se ajusta al rival para dejar la diferencia real cerca de cero.
  const k = t.secciones.reduce((x, s) => x + s.a, 0) / t.secciones.reduce((x, s) => x + s.r, 0);
  const parejo = t.secciones.map((s) => ({ ...s, r: Math.round(s.r * k) }));
  const e = estimarFinal({ secciones: parejo.slice(60, 90), historico: t.historico, seccionesTerritorio: 200 });
  assert.equal(e.lectura, 'cerrado');
});
