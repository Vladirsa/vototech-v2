// Utilidades del mapa público de secciones (página vototech.com.mx).
// Solo trabajan con formas geográficas: nunca con datos de personas.

/**
 * Aligera la forma de una sección para que el mapa pese poco: quita puntos que quedan
 * a menos de ~5 m del anterior y redondea a 5 decimales (~1 m). Conserva primer y último punto.
 */
export const TOL_MAPA = 0.0001;
function aligerarAnillo(anillo) {
  if (!Array.isArray(anillo) || anillo.length < 5) return anillo;
  const sal = [anillo[0]];
  for (let i = 1; i < anillo.length - 1; i++) {
    const u = sal[sal.length - 1], p = anillo[i];
    if (Math.abs(p[0] - u[0]) + Math.abs(p[1] - u[1]) >= TOL_MAPA) sal.push(p);
  }
  sal.push(anillo[anillo.length - 1]);
  return sal.length >= 4 ? sal : anillo;
}
function redondearCoords(c) {
  if (typeof c === 'number') return Math.round(c * 1e5) / 1e5;
  if (Array.isArray(c)) return c.map(redondearCoords);
  return c;
}
export function aligerarGeometria(g) {
  if (!g || !g.coordinates) return null;
  const polis = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : null;
  if (!polis) return null;
  const nuevos = polis.map((poli) => poli.map((a) => redondearCoords(aligerarAnillo(a))));
  return g.type === 'Polygon' ? { type: 'Polygon', coordinates: nuevos[0] } : { type: 'MultiPolygon', coordinates: nuevos };
}
