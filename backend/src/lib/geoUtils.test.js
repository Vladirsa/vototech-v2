import { test } from 'node:test';
import assert from 'node:assert/strict';
import { puntoEnPoligono, centroDeGeometria } from './geoUtils.js';

// Un cuadro de 1x1 grados alrededor de (lng -98.5, lat 19.5), y otro lejos.
const cuadro = { type: 'Polygon', coordinates: [[[-99, 19], [-98, 19], [-98, 20], [-99, 20], [-99, 19]]] };
const dosPartes = { type: 'MultiPolygon', coordinates: [cuadro.coordinates, [[[-93, 16], [-92, 16], [-92, 17], [-93, 17], [-93, 16]]]] };

test('un punto dentro del polígono se detecta, uno fuera no', () => {
  assert.equal(puntoEnPoligono(19.5, -98.5, cuadro), true);
  assert.equal(puntoEnPoligono(21, -98.5, cuadro), false);
  assert.equal(puntoEnPoligono(19.5, -97, cuadro), false);
});

test('funciona con secciones de varias partes (MultiPolygon)', () => {
  assert.equal(puntoEnPoligono(19.5, -98.5, dosPartes), true);
  assert.equal(puntoEnPoligono(16.5, -92.5, dosPartes), true);
  assert.equal(puntoEnPoligono(18, -95, dosPartes), false);
});

test('una figura vacía o desconocida no truena', () => {
  assert.equal(puntoEnPoligono(19.5, -98.5, null), false);
  assert.equal(puntoEnPoligono(19.5, -98.5, { type: 'Point', coordinates: [-98.5, 19.5] }), false);
  assert.equal(centroDeGeometria(null), null);
});

test('el centro de una sección cae dentro de ella', () => {
  const c = centroDeGeometria(cuadro);
  assert.ok(c.lat > 19 && c.lat < 20 && c.lng > -99 && c.lng < -98);
  assert.equal(puntoEnPoligono(c.lat, c.lng, cuadro), true);
});
