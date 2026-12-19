import { query } from '../db/pool.js';

/**
 * 🆕 JORNADA ELECTORAL — apertura, cortes y cierre de cada casilla
 * (auditoría AUD-2026-12-01, hallazgo M3)
 *
 * Antes el sistema solo sabía de una casilla cuando llegaba su acta, ya
 * en la noche. Durante todo el día el candidato estaba a ciegas. Ahora
 * cada representante avisa:
 *   - cuándo ABRIÓ su casilla (si a las 9:00 no ha abierto, es alerta);
 *   - cuántas personas han votado a las 11:00, 14:00 y 17:00 (cortes);
 *   - cuándo CERRÓ.
 *
 * Las columnas y la tabla se crean solas (no hay que correr SQL).
 */
export const HORAS_CORTE = [11, 14, 17];

let listo = false;
/** ¿Ya existen las columnas nuevas? (para no usarlas en consultas antes de tiempo) */
export function jornadaLista() { return listo; }

/**
 * 🆕 REPRESENTANTE GENERAL: una persona que recorre varias casillas
 * (la ley permite uno por cada 10 casillas urbanas o 5 rurales). Se
 * guarda en cada casilla que cubre, en representante_general_id.
 */
export const MAXIMO_CASILLAS_POR_GENERAL = 10;

export async function asegurarTablasJornada() {
  if (listo) return;
  await query(`ALTER TABLE casillas
    ADD COLUMN IF NOT EXISTS abierta_en TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS abierta_por UUID,
    ADD COLUMN IF NOT EXISTS cerrada_en TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cerrada_por UUID,
    ADD COLUMN IF NOT EXISTS representante_general_id UUID`);
  await query(`CREATE TABLE IF NOT EXISTS casilla_cortes (
    id BIGSERIAL PRIMARY KEY,
    campana_id UUID NOT NULL REFERENCES campanas(id) ON DELETE CASCADE,
    casilla_id UUID NOT NULL REFERENCES casillas(id) ON DELETE CASCADE,
    hora SMALLINT NOT NULL,
    votantes INTEGER NOT NULL,
    capturado_por UUID,
    capturado_en TIMESTAMPTZ DEFAULT now(),
    UNIQUE (casilla_id, hora)
  )`);
  await query('CREATE INDEX IF NOT EXISTS idx_casilla_cortes_campana ON casilla_cortes(campana_id, hora)');
  listo = true;
}

/**
 * Hora en que pasó algo, según el celular. Sirve cuando el aviso se
 * guardó sin señal y llegó después: se respeta la hora real, siempre
 * que sea de las últimas 24 horas y no del futuro. Si no, la de ahora.
 */
export function horaDelEvento(textoIso, ahora = new Date()) {
  const t = textoIso ? new Date(textoIso) : null;
  if (!t || Number.isNaN(t.getTime())) return ahora;
  const diferencia = ahora.getTime() - t.getTime();
  if (diferencia < -5 * 60 * 1000 || diferencia > 24 * 3600 * 1000) return ahora;
  return t;
}

/** Resume el avance de la jornada a partir de las casillas y sus cortes. */
export function resumirJornada(casillas, cortes) {
  const total = casillas.length;
  const abiertas = casillas.filter((c) => c.abierta_en).length;
  const cerradas = casillas.filter((c) => c.cerrada_en).length;
  const esperadasPorCasilla = new Map(casillas.map((c) => [c.id, c.personas_esperadas || 0]));
  const porHora = HORAS_CORTE.map((hora) => {
    const deEstaHora = cortes.filter((x) => x.hora === hora && esperadasPorCasilla.has(x.casilla_id));
    const votantes = deEstaHora.reduce((a, x) => a + x.votantes, 0);
    const lista = deEstaHora.reduce((a, x) => a + (esperadasPorCasilla.get(x.casilla_id) || 0), 0);
    return {
      hora, casillas_reportaron: deEstaHora.length, votantes,
      participacion_pct: lista > 0 ? +Math.min(100, (votantes / lista) * 100).toFixed(1) : null,
    };
  });
  return { total, abiertas, sin_abrir: total - abiertas, cerradas, pct_abiertas: total > 0 ? +((abiertas / total) * 100).toFixed(1) : 0, cortes: porHora };
}
