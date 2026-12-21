import test from 'node:test';
import assert from 'node:assert/strict';
import { REGLAS, evaluarAlertas } from './alertasSeguridad.js';

test('cada regla tiene id, título, consulta y texto', () => {
  const ids = new Set();
  for (const r of REGLAS) {
    assert.ok(r.id && r.titulo && r.sql && typeof r.texto === 'function');
    assert.ok(!ids.has(r.id), 'id repetido');
    ids.add(r.id);
  }
});

test('una alerta ya avisada en la última hora no se repite, y una nueva sí sale', async () => {
  const consultar = async (sql, params) => {
    if (sql.includes('FROM eventos_seguridad WHERE tipo=$1')) {
      return { rows: params[0].includes(':ya') ? [{ '?column?': 1 }] : [] };
    }
    if (sql.includes("pagina='login_fallido'") && sql.includes('GROUP BY a.usuario_id')) {
      return { rows: [{ clave: 'ya', n: 6, quien: 'Ana', ip: '1.1.1.1' }, { clave: 'nueva', n: 7, quien: 'Beto', ip: '2.2.2.2' }] };
    }
    return { rows: [] };
  };
  const nuevas = await evaluarAlertas(consultar);
  assert.equal(nuevas.length, 1);
  assert.match(nuevas[0].texto, /Beto/);
});

test('si una consulta falla (tabla inexistente) esa regla se omite y no truena', async () => {
  const nuevas = await evaluarAlertas(async () => { throw new Error('no existe'); });
  assert.deepEqual(nuevas, []);
});
