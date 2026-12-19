import { query } from '../db/pool.js';

/**
 * 🆕 LOGÍSTICA DEL DÍA DE LA ELECCIÓN, POR ESTRUCTURA
 *
 * Cada coordinador arma el plan de SU equipo para la jornada: dónde y
 * a qué hora se reúnen, qué vehículos y choferes tienen, y los apoyos
 * para su gente (comida, gasolina, pago a representantes y
 * movilizadores). El candidato ve qué estructura ya está lista y cuál no.
 *
 * ⚖️ LÍMITE LEGAL: aquí solo se registran apoyos AL EQUIPO de la
 * campaña (gasto de campaña que se reporta en fiscalización). No se
 * registran beneficios, pagos ni traslados de votantes: eso es delito
 * electoral y este módulo no debe usarse ni ampliarse para eso.
 *
 * Las tablas se crean solas la primera vez (no hay que correr SQL).
 */
export const TIPOS_DE_APOYO = {
  vehiculo: 'Vehículo',
  chofer: 'Chofer',
  comida: 'Comida para el equipo',
  gasolina: 'Gasolina',
  pago_equipo: 'Pago a representantes o movilizadores',
  otro: 'Otro',
};

let listo = false;
export async function asegurarTablasLogisticaJornada() {
  if (listo) return;
  await query(`CREATE TABLE IF NOT EXISTS logistica_jornada (
    id BIGSERIAL PRIMARY KEY,
    campana_id UUID NOT NULL REFERENCES campanas(id) ON DELETE CASCADE,
    coordinador_id UUID NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    punto_reunion VARCHAR(255),
    hora_reunion VARCHAR(5),
    notas VARCHAR(1000),
    actualizado_por UUID,
    actualizado_en TIMESTAMPTZ DEFAULT now(),
    UNIQUE (campana_id, coordinador_id)
  )`);
  await query(`CREATE TABLE IF NOT EXISTS logistica_jornada_apoyos (
    id BIGSERIAL PRIMARY KEY,
    campana_id UUID NOT NULL REFERENCES campanas(id) ON DELETE CASCADE,
    coordinador_id UUID NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    tipo VARCHAR(20) NOT NULL,
    descripcion VARCHAR(255),
    cantidad INTEGER NOT NULL DEFAULT 1,
    costo_unitario NUMERIC(12,2) NOT NULL DEFAULT 0,
    listo BOOLEAN NOT NULL DEFAULT false,
    creado_por UUID,
    creado_en TIMESTAMPTZ DEFAULT now()
  )`);
  await query('CREATE INDEX IF NOT EXISTS idx_logistica_jornada_apoyos ON logistica_jornada_apoyos(campana_id, coordinador_id)');
  listo = true;
}

/**
 * Cuántas personas tiene cada quien a su cargo, contándose a sí mismo
 * (toda su rama hacia abajo en el organigrama). No toca la base.
 */
export function tamanoDeEquipos(usuarios) {
  const hijos = new Map();
  for (const u of usuarios || []) {
    if (!u.parent_id) continue;
    if (!hijos.has(u.parent_id)) hijos.set(u.parent_id, []);
    hijos.get(u.parent_id).push(u.id);
  }
  const tamano = new Map();
  const contar = (id, enCurso) => {
    if (tamano.has(id)) return tamano.get(id);
    if (enCurso.has(id)) return 0; // ciclo en la jerarquía: no se cuenta dos veces
    enCurso.add(id);
    let n = 1;
    for (const h of hijos.get(id) || []) n += contar(h, enCurso);
    enCurso.delete(id);
    tamano.set(id, n);
    return n;
  };
  for (const u of usuarios || []) contar(u.id, new Set());
  return tamano;
}

/** Descendientes de una persona (sin contarla), para saber a quién puede ver. */
export function ramaHaciaAbajo(usuarioId, usuarios) {
  const hijos = new Map();
  for (const u of usuarios || []) {
    if (!u.parent_id) continue;
    if (!hijos.has(u.parent_id)) hijos.set(u.parent_id, []);
    hijos.get(u.parent_id).push(u.id);
  }
  const vistos = new Set();
  const pila = [...(hijos.get(usuarioId) || [])];
  while (pila.length) {
    const id = pila.pop();
    if (vistos.has(id) || id === usuarioId) continue;
    vistos.add(id);
    pila.push(...(hijos.get(id) || []));
  }
  return vistos;
}

/**
 * Dice si el plan de un coordinador está listo y qué le falta.
 * Reglas (a propósito simples, para que cualquiera las entienda):
 *  1. Tiene punto de reunión.
 *  2. Tiene hora de reunión.
 *  3. Hay comida para todo su equipo.
 *  4. Todos sus apoyos están confirmados.
 */
export function evaluarPlan({ plan, apoyos, personasEquipo }) {
  const lista = apoyos || [];
  const suma = (tipo) => lista.filter((a) => a.tipo === tipo).reduce((x, a) => x + (Number(a.cantidad) || 0), 0);
  const costoTotal = lista.reduce((x, a) => x + (Number(a.cantidad) || 0) * (Number(a.costo_unitario) || 0), 0);
  const comidas = suma('comida');
  const base = {
    personas_equipo: personasEquipo || 0, comidas, vehiculos: suma('vehiculo'), choferes: suma('chofer'),
    apoyos: lista.length, costo_total: +costoTotal.toFixed(2),
  };
  const tienePlan = !!(plan && (plan.punto_reunion || plan.hora_reunion || plan.notas));
  if (!tienePlan && lista.length === 0) return { ...base, estado: 'sin_plan', faltantes: ['Todavía no arma su plan'] };

  const faltantes = [];
  if (!plan?.punto_reunion) faltantes.push('Falta el punto de reunión');
  if (!plan?.hora_reunion) faltantes.push('Falta la hora de reunión');
  if ((personasEquipo || 0) > 0 && comidas < personasEquipo) {
    const n = personasEquipo - comidas;
    faltantes.push(`${n === 1 ? 'Falta 1 comida' : `Faltan ${n} comidas`} (son ${personasEquipo} personas)`);
  }
  const sinConfirmar = lista.filter((a) => !a.listo).length;
  if (sinConfirmar > 0) faltantes.push(`${sinConfirmar} ${sinConfirmar === 1 ? 'apoyo sin confirmar' : 'apoyos sin confirmar'}`);
  return { ...base, estado: faltantes.length === 0 ? 'listo' : 'incompleto', faltantes };
}
