import test from 'node:test';
import assert from 'node:assert/strict';
import { verificarTurnstile, turnstileObligatorio } from './turnstile.js';

const guardar = { o: process.env.TURNSTILE_OBLIGATORIO, s: process.env.CLOUDFLARE_TURNSTILE_SECRET };
const restaurar = () => {
  if (guardar.o === undefined) delete process.env.TURNSTILE_OBLIGATORIO; else process.env.TURNSTILE_OBLIGATORIO = guardar.o;
  if (guardar.s === undefined) delete process.env.CLOUDFLARE_TURNSTILE_SECRET; else process.env.CLOUDFLARE_TURNSTILE_SECRET = guardar.s;
};

test('sin la bandera activada no se exige nada', async () => {
  delete process.env.TURNSTILE_OBLIGATORIO; process.env.CLOUDFLARE_TURNSTILE_SECRET = 's';
  assert.equal(turnstileObligatorio(), false);
  assert.equal(await verificarTurnstile(undefined, '1.1.1.1'), true);
  restaurar();
});

test('con la bandera: sin token falla, token bueno pasa, token malo falla', async () => {
  process.env.TURNSTILE_OBLIGATORIO = 'true'; process.env.CLOUDFLARE_TURNSTILE_SECRET = 's';
  const falsa = (ok) => async () => ({ json: async () => ({ success: ok }) });
  assert.equal(await verificarTurnstile(undefined, 'ip', falsa(true)), false);
  assert.equal(await verificarTurnstile('x'.repeat(3000), 'ip', falsa(true)), false);
  assert.equal(await verificarTurnstile('tok', 'ip', falsa(true)), true);
  assert.equal(await verificarTurnstile('tok', 'ip', falsa(false)), false);
  restaurar();
});

test('si Cloudflare no responde, se deja pasar', async () => {
  process.env.TURNSTILE_OBLIGATORIO = 'true'; process.env.CLOUDFLARE_TURNSTILE_SECRET = 's';
  const caida = async () => { throw new Error('sin red'); };
  assert.equal(await verificarTurnstile('tok', 'ip', caida), true);
  restaurar();
});
