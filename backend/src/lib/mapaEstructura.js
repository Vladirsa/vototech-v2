/**
 * 🆕 MAPA POR ESTRUCTURA
 * Decide de qué color se pinta cada sección según QUIÉN es su
 * responsable, para ver de un vistazo el territorio de cada persona o
 * de cada rama de la estructura.
 *
 * No toca la base de datos: recibe las listas y regresa el resultado,
 * para poder probarlo.
 */

/** 12 colores que se distinguen entre sí sobre el mapa oscuro. */
export const PALETA_ESTRUCTURA = ['#3b82f6', '#f59e0b', '#a855f7', '#14b8a6', '#ec4899', '#84cc16', '#f97316', '#06b6d4', '#8b5cf6', '#eab308', '#10b981', '#f43f5e'];

/** Entre varios responsables de una sección, manda el de cargo más cercano al territorio. */
const ORDEN_DE_CARGO = ['coord_seccional', 'coord_municipal', 'coord_distrital', 'coord_regional', 'coord_general', 'jefe_campana', 'candidato'];
const pesoDeCargo = (rol) => { const i = ORDEN_DE_CARGO.indexOf(rol); return i === -1 ? ORDEN_DE_CARGO.length : i; };

/** Cargos que están por encima de todas las ramas (no son una rama). */
const CUPULA = ['candidato', 'jefe_campana', 'coord_general'];

/**
 * La "rama" de una persona es su jefe más alto que no sea de la cúpula.
 * Ejemplo: promotor → seccional → municipal → candidato: su rama es el municipal.
 */
export function ramaDe(usuarioId, porId) {
  let actual = porId.get(usuarioId);
  if (!actual) return null;
  const vistos = new Set();
  while (actual.parent_id && !vistos.has(actual.id)) {
    vistos.add(actual.id);
    const jefe = porId.get(actual.parent_id);
    if (!jefe || CUPULA.includes(jefe.rol)) break;
    actual = jefe;
  }
  return actual;
}

/**
 * - secciones: números de sección del territorio que se va a pintar
 * - asignaciones: [{ seccion, usuario_id }] (una sección puede tener varias)
 * - usuarios: [{ id, nombre, rol, parent_id, telefono, creado_en }] de TODA la campaña
 * - nivel: 'responsable' (quien tiene la sección) o 'rama' (su coordinador más alto)
 */
export function armarMapaPorEstructura({ secciones, asignaciones, usuarios, nivel = 'responsable' }) {
  const porId = new Map((usuarios || []).map((u) => [u.id, u]));
  // El color sigue a la PERSONA: se reparte por antigüedad en la campaña,
  // así alguien nuevo no le cambia el color a los que ya estaban.
  const enOrden = [...(usuarios || [])].sort((a, b) => String(a.creado_en || '').localeCompare(String(b.creado_en || '')) || String(a.id).localeCompare(String(b.id)));
  const colorDe = new Map(enOrden.map((u, i) => [u.id, PALETA_ESTRUCTURA[i % PALETA_ESTRUCTURA.length]]));

  const universo = new Set((secciones || []).map(Number));
  const responsablesPorSeccion = new Map();
  for (const a of asignaciones || []) {
    const num = Number(a.seccion);
    if (!universo.has(num) || !porId.has(a.usuario_id)) continue;
    if (!responsablesPorSeccion.has(num)) responsablesPorSeccion.set(num, new Set());
    responsablesPorSeccion.get(num).add(a.usuario_id);
  }

  const porSeccion = {};
  const conteo = new Map();
  for (const [num, ids] of responsablesPorSeccion) {
    const personas = [...ids].map((id) => porId.get(id)).sort((a, b) => pesoDeCargo(a.rol) - pesoDeCargo(b.rol) || String(a.id).localeCompare(String(b.id)));
    const principal = personas[0];
    const quien = nivel === 'rama' ? ramaDe(principal.id, porId) || principal : principal;
    porSeccion[num] = {
      id: quien.id, nombre: quien.nombre, color: colorDe.get(quien.id),
      responsable: principal.nombre, responsables: personas.length,
    };
    conteo.set(quien.id, (conteo.get(quien.id) || 0) + 1);
  }

  const leyenda = [...conteo.entries()].map(([id, n]) => {
    const u = porId.get(id);
    return { id, nombre: u.nombre, rol: u.rol, telefono: u.telefono || null, color: colorDe.get(id), secciones: n };
  }).sort((a, b) => b.secciones - a.secciones || a.nombre.localeCompare(b.nombre));

  const total = universo.size;
  const conResponsable = Object.keys(porSeccion).length;
  return {
    nivel, por_seccion: porSeccion, leyenda,
    total_secciones: total, con_responsable: conResponsable, sin_responsable: total - conResponsable,
    cobertura_pct: total > 0 ? +((conResponsable / total) * 100).toFixed(1) : 0,
    colores_repetidos: leyenda.length > PALETA_ESTRUCTURA.length,
  };
}
