import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armarMapaPorEstructura, ramaDe } from './mapaEstructura.js';

// candidato → municipal Norte → seccional Ana → promotor Luis
//           → municipal Sur   → seccional Beto
const usuarios = [
  { id: 'c', nombre: 'Candidata', rol: 'candidato', parent_id: null, creado_en: '2027-01-01' },
  { id: 'mn', nombre: 'Municipal Norte', rol: 'coord_municipal', parent_id: 'c', creado_en: '2027-01-02' },
  { id: 'ms', nombre: 'Municipal Sur', rol: 'coord_municipal', parent_id: 'c', creado_en: '2027-01-03' },
  { id: 'ana', nombre: 'Ana', rol: 'coord_seccional', parent_id: 'mn', creado_en: '2027-01-04' },
  { id: 'beto', nombre: 'Beto', rol: 'coord_seccional', parent_id: 'ms', creado_en: '2027-01-05' },
  { id: 'luis', nombre: 'Luis', rol: 'promotor', parent_id: 'ana', creado_en: '2027-01-06' },
];
const asignaciones = [
  { seccion: 1, usuario_id: 'ana' }, { seccion: 2, usuario_id: 'ana' },
  { seccion: 2, usuario_id: 'luis' },                       // compartida: manda la seccional
  { seccion: 3, usuario_id: 'beto' },
  { seccion: 99, usuario_id: 'beto' },                      // fuera del territorio: no cuenta
  { seccion: 4, usuario_id: 'alguien-de-otra-campana' },    // desconocido: no cuenta
];
const secciones = [1, 2, 3, 4, 5];

test('por responsable: cada sección toma el color de quien la tiene', () => {
  const m = armarMapaPorEstructura({ secciones, asignaciones, usuarios });
  assert.equal(m.por_seccion[1].nombre, 'Ana');
  assert.equal(m.por_seccion[3].nombre, 'Beto');
  assert.notEqual(m.por_seccion[1].color, m.por_seccion[3].color);
  assert.equal(m.por_seccion[1].color, m.por_seccion[2].color);
});

test('sección compartida: manda el cargo más cercano al territorio y se avisa cuántos son', () => {
  const m = armarMapaPorEstructura({ secciones, asignaciones, usuarios });
  assert.equal(m.por_seccion[2].nombre, 'Ana');
  assert.equal(m.por_seccion[2].responsables, 2);
});

test('cobertura: cuenta solo el territorio y solo gente de la campaña', () => {
  const m = armarMapaPorEstructura({ secciones, asignaciones, usuarios });
  assert.equal(m.total_secciones, 5);
  assert.equal(m.con_responsable, 3);
  assert.equal(m.sin_responsable, 2);
  assert.equal(m.cobertura_pct, 60);
  assert.equal(m.por_seccion[4], undefined);
  assert.equal(m.por_seccion[99], undefined);
});

test('por rama: las secciones se agrupan bajo su coordinador más alto', () => {
  const m = armarMapaPorEstructura({ secciones, asignaciones, usuarios, nivel: 'rama' });
  assert.equal(m.por_seccion[1].nombre, 'Municipal Norte');
  assert.equal(m.por_seccion[1].responsable, 'Ana');
  assert.equal(m.por_seccion[3].nombre, 'Municipal Sur');
  assert.deepEqual(m.leyenda.map((l) => [l.nombre, l.secciones]), [['Municipal Norte', 2], ['Municipal Sur', 1]]);
});

test('la rama nunca es la cúpula, y un ciclo en la jerarquía no cuelga el sistema', () => {
  const porId = new Map(usuarios.map((u) => [u.id, u]));
  assert.equal(ramaDe('luis', porId).id, 'mn');
  assert.equal(ramaDe('mn', porId).id, 'mn');
  const ciclo = new Map([['a', { id: 'a', rol: 'promotor', parent_id: 'b' }], ['b', { id: 'b', rol: 'promotor', parent_id: 'a' }]]);
  assert.ok(ramaDe('a', ciclo));
});

test('el color sigue a la persona: alguien nuevo no cambia el color de los que ya estaban', () => {
  const antes = armarMapaPorEstructura({ secciones, asignaciones, usuarios });
  const conNuevo = armarMapaPorEstructura({
    secciones, usuarios: [...usuarios, { id: 'aaa-nuevo', nombre: 'Nueva', rol: 'coord_seccional', parent_id: 'mn', creado_en: '2027-03-01' }],
    asignaciones: [...asignaciones, { seccion: 5, usuario_id: 'aaa-nuevo' }],
  });
  assert.equal(conNuevo.por_seccion[1].color, antes.por_seccion[1].color);
  assert.equal(conNuevo.por_seccion[3].color, antes.por_seccion[3].color);
});

test('sin datos no truena', () => {
  const m = armarMapaPorEstructura({ secciones: [], asignaciones: [], usuarios: [] });
  assert.equal(m.cobertura_pct, 0);
  assert.deepEqual(m.leyenda, []);
});
