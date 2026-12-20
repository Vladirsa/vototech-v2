import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calcularPlanes, planMunicipal, compararEstadoVsMunicipios, familiaDePrecio, cotizacionVigente, telefonoMexicano, aMXN, PRECIOS,
} from './cotizacion.js';

test('municipal: el precio sube por tramos de electores', () => {
  assert.equal(calcularPlanes({ tipo: 'ayuntamiento', electores: 9000 }).basico, 4000);
  assert.equal(calcularPlanes({ tipo: 'ayuntamiento', electores: 28000 }).basico, 6000);
  assert.equal(calcularPlanes({ tipo: 'ayuntamiento', electores: 80000 }).premium, 27000);
  assert.equal(calcularPlanes({ tipo: 'ayuntamiento', electores: 950000 }).premium, 75000);
});

test('municipal sin electores: no inventa un precio', () => {
  const r = calcularPlanes({ tipo: 'ayuntamiento', electores: 0 });
  assert.equal(r.basico, null);
  assert.equal(r.premium, null);
});

test('cada cargo toma su familia de precio', () => {
  assert.equal(familiaDePrecio('gobernador'), 'estatal');
  assert.equal(familiaDePrecio('senador'), 'estatal');
  assert.equal(familiaDePrecio('dip_local'), 'distrital');
  assert.equal(familiaDePrecio('dip_federal'), 'distrital');
  assert.equal(familiaDePrecio('judicial'), 'judicial');
  assert.equal(familiaDePrecio('pres_comunidad'), 'municipal');
  assert.equal(calcularPlanes({ tipo: 'judicial', cargoJudicial: 'magistrado' }).basico, 8000);
  assert.equal(calcularPlanes({ tipo: 'judicial', cargoJudicial: 'raro' }).basico, 4000);
});

test('estado contra municipios: la diferencia y lo más conveniente', () => {
  const pocos = compararEstadoVsMunicipios([{ nombre: 'A', lista_nominal: 5000 }, { nombre: 'B', lista_nominal: 20000 }]);
  assert.equal(pocos.suma_basico, 4000 + 6000);
  assert.equal(pocos.completo, true);
  assert.equal(pocos.mas_conveniente_basico, 'municipios');
  assert.equal(pocos.diferencia_basico, 10000 - PRECIOS.estatal.basico);

  const muchos = compararEstadoVsMunicipios(Array.from({ length: 20 }, (_, i) => ({ nombre: `M${i}`, lista_nominal: 50000 })));
  assert.equal(muchos.suma_basico, 20 * 12000);
  assert.equal(muchos.mas_conveniente_basico, 'estatal');
  assert.ok(muchos.diferencia_basico > 0);
});

test('estado con municipios sin dato: se avisa que el comparativo está incompleto', () => {
  const c = compararEstadoVsMunicipios([{ nombre: 'A', lista_nominal: 5000 }, { nombre: 'B', lista_nominal: 0 }, { nombre: 'C', lista_nominal: null }]);
  assert.equal(c.completo, false);
  assert.equal(c.municipios_sin_dato, 2);
  assert.equal(c.municipios_con_dato, 1);
  assert.equal(compararEstadoVsMunicipios([]).completo, false);
});

test('vigencia de 15 días', () => {
  const ahora = Date.parse('2026-12-20T12:00:00Z');
  assert.equal(cotizacionVigente('2026-12-10T12:00:00Z', ahora), true);
  assert.equal(cotizacionVigente('2026-12-04T12:00:00Z', ahora), false);
  assert.equal(cotizacionVigente('basura', ahora), false);
});

test('teléfonos mexicanos: acepta 10 dígitos, +52 y 521', () => {
  assert.equal(telefonoMexicano('246 121 7072'), '2461217072');
  assert.equal(telefonoMexicano('+52 246 121 7072'), '2461217072');
  assert.equal(telefonoMexicano('5212461217072'), '2461217072');
  assert.equal(telefonoMexicano('123'), null);
});

test('formato de dinero', () => {
  assert.equal(aMXN(12000), '$12,000');
  assert.equal(aMXN(null), '—');
  assert.equal(planMunicipal(-5), null);
});
