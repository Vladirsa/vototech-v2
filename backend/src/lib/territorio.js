/**
 * 🆕 Filtro SQL del territorio de una campaña (municipio, distrito o
 * sección), para no repetirlo en cada ruta. Agrega su parámetro a la
 * lista "params" y regresa el pedazo de SQL (o '' si la campaña abarca
 * todo el estado). La tabla de secciones debe llamarse "s" en la consulta.
 */
export function filtroTerritorioSql(campana, estadoId, params) {
  const estado = parseInt(estadoId, 10);
  if (!campana?.territorio_id) return '';
  if (campana.territorio_tipo === 'municipio') {
    params.push(campana.territorio_id);
    return `AND s.municipio_id = (SELECT id FROM municipios WHERE estado_id=${estado} AND clave_ine=$${params.length})`;
  }
  const columna = { distrito_local: 's.distrito_local', distrito_federal: 's.distrito_federal', seccion: 's.numero' }[campana.territorio_tipo];
  if (!columna) return '';
  params.push(campana.territorio_id);
  return `AND ${columna} = $${params.length}`;
}

/** Filas del histórico que no son votos por un partido. */
export const CLAVES_NO_PARTIDO = ['nulos', 'nulo', 'votos_nulos', 'no_registrados', 'noregistrados', 'cnr', 'total', 'lista_nominal'];
