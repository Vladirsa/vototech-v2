import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizarNombre, emparejarMunicipio, cajaDe, limpiarGeometria,
  asignarASecciones, numerarManzanas, filaDeManzana, extraerFeatures,
} from './manzanasInegi.js';

const cuadro = (x, y, l = 0.01) => ({
  type: 'Polygon',
  coordinates: [[[x, y], [x + l, y], [x + l, y + l], [x, y + l], [x, y]]],
});

test('normalizarNombre: acentos, mayúsculas y "Bosque, El"', () => {
  assert.equal(normalizarNombre('El Bosque'), 'el bosque');
  assert.equal(normalizarNombre('Bosque, El'), 'el bosque');
  assert.equal(normalizarNombre('  Tuxtla   Gutiérrez '), 'tuxtla gutierrez');
  assert.equal(normalizarNombre('San Cristóbal de las Casas'), 'san cristobal de las casas');
});

test('emparejarMunicipio: encuentra el del INEGI por nombre', () => {
  const catalogo = [
    { cve_mun: '014', nomgeo: 'El Bosque' },
    { cve_mun: '023', nomgeo: 'Chamula' },
  ];
  assert.equal(emparejarMunicipio('El Bosque', catalogo).cve_mun, '014');
  assert.equal(emparejarMunicipio('BOSQUE, EL', catalogo).cve_mun, '014');
  assert.equal(emparejarMunicipio('Bosque', catalogo).cve_mun, '014'); // sin artículo
  assert.equal(emparejarMunicipio('Inventado', catalogo), null);
  assert.equal(emparejarMunicipio('', catalogo), null);
});

test('emparejarMunicipio: no adivina si hay dos parecidos', () => {
  const catalogo = [
    { cve_mun: '001', nomgeo: 'La Paz' },
    { cve_mun: '002', nomgeo: 'El Paz' },
  ];
  assert.equal(emparejarMunicipio('Paz', catalogo), null);
});

test('cajaDe: rodea la figura', () => {
  const c = cajaDe(cuadro(-92.5, 16.5));
  assert.equal(c.minLng, -92.5);
  assert.equal(c.maxLat, 16.51);
});

test('limpiarGeometria: redondea y simplifica MultiPolygon de una pieza', () => {
  const g = limpiarGeometria({ type: 'MultiPolygon', coordinates: [[[[-92.123456789, 16.987654321], [-92.1, 16.9], [-92.2, 16.9], [-92.123456789, 16.987654321]]]] });
  assert.equal(g.type, 'Polygon');
  assert.deepEqual(g.coordinates[0][0], [-92.123457, 16.987654]);
  assert.equal(limpiarGeometria({ type: 'Point', coordinates: [1, 2] }), null);
  assert.equal(limpiarGeometria(null), null);
});

test('asignarASecciones: cada manzana va a la sección donde cae', () => {
  const secciones = [
    { numero: 10, geometria: cuadro(0, 0, 1) },
    { numero: 11, geometria: cuadro(1, 0, 1) },
  ];
  const manzanas = [
    { properties: { cvegeo: 'A' }, geometry: cuadro(0.2, 0.2, 0.01) }, // sección 10
    { properties: { cvegeo: 'B' }, geometry: cuadro(1.5, 0.5, 0.01) }, // sección 11
    { properties: { cvegeo: 'C' }, geometry: cuadro(0.7, 0.7, 0.01) }, // sección 10
    { properties: { cvegeo: 'D' }, geometry: cuadro(9, 9, 0.01) },     // fuera de todo
  ];
  const r = asignarASecciones(manzanas, secciones);
  assert.equal(r.total, 4);
  assert.equal(r.asignadas, 3);
  assert.equal(r.porSeccion.get(10).length, 2);
  assert.equal(r.porSeccion.get(11).length, 1);
});

test('numerarManzanas: número estable por clave del INEGI', () => {
  const lista = [
    { properties: { cvegeo: '0701400010045003' } },
    { properties: { cvegeo: '0701400010045001' } },
    { properties: { cvegeo: '0701400010045002' } },
  ];
  const n = numerarManzanas(lista);
  assert.deepEqual(n.map((m) => m.mza_num), [1, 2, 3]);
  assert.equal(n[0].properties.cvegeo, '0701400010045001');
  // Mismo resultado aunque lleguen en otro orden
  const otra = numerarManzanas([...lista].reverse());
  assert.deepEqual(otra.map((m) => m.properties.cvegeo), n.map((m) => m.properties.cvegeo));
});

test('filaDeManzana: números como números y faltantes como vacío', () => {
  const fila = filaDeManzana(7, 157, {
    mza_num: 3,
    properties: { cvegeo: 'X', cve_ageb: '0045', pob_total: '47', total_viviendas_habitadas: '12', ambito: 'Urbana' },
    geometry: cuadro(0, 0),
  });
  assert.equal(fila.pob_total, 47);
  assert.equal(fila.viviendas, 12);
  assert.equal(fila.seccion, 157);
  const sinDatos = filaDeManzana(7, 157, { mza_num: 1, properties: { pob_total: '*' }, geometry: cuadro(0, 0) });
  assert.equal(sinDatos.pob_total, null); // el INEGI protege datos de manzanas muy chicas
  assert.equal(sinDatos.viviendas, null);
});

test('extraerFeatures: acepta las formas en que puede venir la respuesta', () => {
  const f = { type: 'Feature', geometry: cuadro(0, 0), properties: {} };
  assert.equal(extraerFeatures({ features: [f] }).length, 1);
  assert.equal(extraerFeatures({ datos: { features: [f, f] } }).length, 2);
  assert.equal(extraerFeatures({ datos: [f] }).length, 1);
  assert.equal(extraerFeatures({}).length, 0);
  assert.equal(extraerFeatures(null).length, 0);
});
