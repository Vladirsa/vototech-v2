import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluarPlan, tamanoDeEquipos, ramaHaciaAbajo } from './logisticaJornada.js';

const usuarios = [
  { id: 'c', parent_id: null }, { id: 'mn', parent_id: 'c' }, { id: 'ms', parent_id: 'c' },
  { id: 'ana', parent_id: 'mn' }, { id: 'luis', parent_id: 'ana' }, { id: 'beto', parent_id: 'ms' },
];

test('tamaño de equipo: cada quien cuenta su rama completa, incluyéndose', () => {
  const t = tamanoDeEquipos(usuarios);
  assert.equal(t.get('c'), 6);
  assert.equal(t.get('mn'), 3);
  assert.equal(t.get('ana'), 2);
  assert.equal(t.get('luis'), 1);
});

test('un ciclo en la jerarquía no cuelga el conteo', () => {
  const t = tamanoDeEquipos([{ id: 'a', parent_id: 'b' }, { id: 'b', parent_id: 'a' }]);
  assert.ok(t.get('a') >= 1 && t.get('b') >= 1);
});

test('rama hacia abajo: a quién puede ver un coordinador', () => {
  assert.deepEqual([...ramaHaciaAbajo('mn', usuarios)].sort(), ['ana', 'luis']);
  assert.equal(ramaHaciaAbajo('luis', usuarios).size, 0);
  assert.equal(ramaHaciaAbajo('mn', usuarios).has('beto'), false);
});

test('sin nada capturado: sin plan', () => {
  assert.equal(evaluarPlan({ plan: null, apoyos: [], personasEquipo: 5 }).estado, 'sin_plan');
});

test('plan incompleto: dice exactamente qué falta', () => {
  const r = evaluarPlan({
    plan: { punto_reunion: 'Casa de campaña', hora_reunion: null },
    apoyos: [{ tipo: 'comida', cantidad: 3, costo_unitario: 60, listo: true }, { tipo: 'vehiculo', cantidad: 1, costo_unitario: 0, listo: false }],
    personasEquipo: 5,
  });
  assert.equal(r.estado, 'incompleto');
  assert.deepEqual(r.faltantes, ['Falta la hora de reunión', 'Faltan 2 comidas (son 5 personas)', '1 apoyo sin confirmar']);
  assert.equal(r.costo_total, 180);
});

test('plan listo: punto, hora, comida para todos y todo confirmado', () => {
  const r = evaluarPlan({
    plan: { punto_reunion: 'Casa de campaña', hora_reunion: '06:30' },
    apoyos: [
      { tipo: 'comida', cantidad: 5, costo_unitario: 60, listo: true },
      { tipo: 'vehiculo', cantidad: 2, costo_unitario: 0, listo: true },
      { tipo: 'gasolina', cantidad: 2, costo_unitario: 500, listo: true },
    ],
    personasEquipo: 5,
  });
  assert.equal(r.estado, 'listo');
  assert.deepEqual(r.faltantes, []);
  assert.equal(r.costo_total, 1300);
  assert.equal(r.vehiculos, 2);
});
