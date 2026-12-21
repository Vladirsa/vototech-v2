import test from 'node:test';
import assert from 'node:assert/strict';
import { aligerarGeometria, TOL_MAPA } from './mapaPublico.js';

const cuadro = [[-98.2, 19.3], [-98.1, 19.3], [-98.1, 19.4], [-98.2, 19.4], [-98.2, 19.3]];

test('un polígono simple conserva sus esquinas y queda cerrado', () => {
  const g = aligerarGeometria({ type: 'Polygon', coordinates: [cuadro] });
  assert.equal(g.type, 'Polygon');
  const a = g.coordinates[0];
  assert.deepEqual(a[0], a[a.length - 1]);
  assert.equal(a.length, 5);
});

test('quita puntos casi iguales y redondea a 5 decimales', () => {
  const pegados = [[-98.2, 19.3], [-98.2000001, 19.3000001], [-98.1000004, 19.3], [-98.1, 19.4], [-98.2, 19.4], [-98.2, 19.3]];
  const g = aligerarGeometria({ type: 'Polygon', coordinates: [pegados] });
  const a = g.coordinates[0];
  assert.ok(a.length < pegados.length, 'debe quitar el punto repetido');
  for (const [x, y] of a) { assert.equal(x, Math.round(x * 1e5) / 1e5); assert.equal(y, Math.round(y * 1e5) / 1e5); }
  assert.ok(TOL_MAPA > 0);
});

test('acepta MultiPolygon', () => {
  const g = aligerarGeometria({ type: 'MultiPolygon', coordinates: [[cuadro], [cuadro]] });
  assert.equal(g.type, 'MultiPolygon');
  assert.equal(g.coordinates.length, 2);
});

test('formas inválidas o vacías devuelven null, sin romper', () => {
  assert.equal(aligerarGeometria(null), null);
  assert.equal(aligerarGeometria({}), null);
  assert.equal(aligerarGeometria({ type: 'Point', coordinates: [1, 2] }), null);
});

test('nunca deja un anillo con menos de 4 puntos', () => {
  const casi = [[0, 0], [0.00001, 0], [0.00001, 0.00001], [0, 0.00001], [0, 0]];
  const a = aligerarGeometria({ type: 'Polygon', coordinates: [casi] }).coordinates[0];
  assert.ok(a.length >= 4);
});
