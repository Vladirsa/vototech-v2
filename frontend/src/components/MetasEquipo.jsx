import { useEffect, useState } from 'react';
import api from '../lib/api';

/**
 * 🆕 Metas del equipo.
 * Muestra cuántos promovidos comprometidos le tocan a cada persona,
 * según lo que SU sección necesita para ganar (ya no una meta diaria
 * suelta). La meta de la sección se reparte en partes iguales entre
 * quienes la tienen asignada.
 */
const COLOR_PRIORIDAD = { critica: 'text-red-400', recuperable: 'text-orange-400', disputa: 'text-yellow-400', consolidar: 'text-emerald-400', perdida: 'text-slate-500' };
const NOMBRE_PRIORIDAD = { critica: 'Crítica', recuperable: 'Recuperable', disputa: 'Disputa', consolidar: 'Consolidar', perdida: 'Sin esperanza' };

export default function MetasEquipo() {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');
  const [busqueda, setBusqueda] = useState('');
  const [abierta, setAbierta] = useState(null);

  useEffect(() => {
    api.get('/priorizacion/metas-equipo')
      .then((r) => setDatos(r.data))
      .catch((e) => setError(e.response?.data?.error || 'No se pudieron cargar las metas del equipo. Revisa tu conexión e intenta de nuevo.'));
  }, []);

  if (error) return <div className="p-6 text-center text-sm text-red-400">{error}</div>;
  if (!datos) return <div className="min-h-[200px] flex items-center justify-center text-slate-500">⏳ Calculando metas del equipo...</div>;

  const r = datos.resumen;
  const texto = busqueda.trim().toLowerCase();
  const personas = texto ? datos.data.filter((p) => p.nombre.toLowerCase().includes(texto) || p.secciones.some((s) => String(s.seccion).includes(texto))) : datos.data;

  return (
    <div className="space-y-4">
      <p className="text-[11px] text-slate-500 bg-slate-900/60 border border-slate-800 rounded-lg px-3 py-2">
        <strong className="text-slate-300">Cómo se reparte:</strong> la meta de promovidos de cada sección se divide en partes iguales entre las personas que la tienen asignada. A cada quien se le cuentan solo los comprometidos ("sí va") que registró en esa sección. Las secciones se asignan en Estructura.
      </p>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        {[
          [r.personas_con_meta, 'Personas con meta', 'text-white'],
          [r.comprometidos_total.toLocaleString(), `Comprometidos de ${r.meta_total_repartida.toLocaleString()}`, 'text-emerald-400'],
          [r.secciones_con_equipo, 'Secciones con equipo', 'text-white'],
          [r.secciones_prioritarias_sin_equipo, 'Prioritarias sin nadie', r.secciones_prioritarias_sin_equipo > 0 ? 'text-red-400' : 'text-emerald-400'],
        ].map(([valor, etiqueta, color]) => (
          <div key={etiqueta} className="bg-slate-900/60 border border-slate-800 rounded-xl p-3 text-center">
            <div className={`text-lg font-black ${color}`}>{valor}</div>
            <div className="text-[10px] text-slate-500">{etiqueta}</div>
          </div>
        ))}
      </div>

      {datos.data.length === 0 ? (
        <div className="p-8 text-center">
          <div className="text-4xl mb-3">👥</div>
          <p className="text-slate-400 text-sm">Todavía nadie tiene secciones asignadas.</p>
          <p className="text-slate-500 text-xs mt-1">Asigna secciones a tu equipo en Estructura y aquí aparecerá la meta de cada persona.</p>
        </div>
      ) : (
        <>
          <input value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="🔍 Buscar persona o sección..."
            className="w-full px-4 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-indigo-500" />
          <p className="text-[11px] text-slate-500">Primero aparece quien va más atrasado.</p>
          <div className="space-y-2">
            {personas.map((p) => (
              <div key={p.id} className="bg-slate-900/60 border border-slate-800 rounded-xl p-3">
                <button type="button" onClick={() => setAbierta(abierta === p.id ? null : p.id)} className="w-full text-left" aria-expanded={abierta === p.id}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-white truncate">{p.nombre}</div>
                      <div className="text-[11px] text-slate-500">{p.puesto || p.rol.replace(/_/g, ' ')} · {p.secciones.length} {p.secciones.length === 1 ? 'sección' : 'secciones'}</div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-sm font-black text-white">{p.comprometidos.toLocaleString()} <span className="text-slate-500 font-normal">de {p.meta.toLocaleString()}</span></div>
                      <div className="text-[11px] text-slate-500">{p.avance_pct}% de su meta</div>
                    </div>
                  </div>
                  <div className="mt-2 h-2 rounded-full bg-slate-800 overflow-hidden">
                    <div className={`h-full ${p.avance_pct >= 100 ? 'bg-emerald-500' : p.avance_pct >= 50 ? 'bg-yellow-500' : 'bg-red-500'}`} style={{ width: `${Math.max(2, p.avance_pct)}%` }} />
                  </div>
                  <div className="mt-1.5 text-[11px] text-slate-400">
                    {p.faltan === 0 ? '✅ Meta cumplida' : <>Le faltan <strong className="text-white">{p.faltan.toLocaleString()}</strong>{p.ritmo_diario_necesario != null ? <> · necesita <strong className="text-white">{p.ritmo_diario_necesario}</strong> por día</> : null}</>}
                    <span className="text-slate-600"> · {abierta === p.id ? 'ocultar detalle' : 'ver detalle'}</span>
                  </div>
                </button>
                {abierta === p.id && (
                  <div className="mt-2 pt-2 border-t border-slate-800 space-y-1">
                    {p.secciones.map((s) => (
                      <div key={s.seccion} className="flex items-center justify-between text-xs">
                        <span className="text-slate-300">Sección {s.seccion} <span className={COLOR_PRIORIDAD[s.prioridad]}>· {NOMBRE_PRIORIDAD[s.prioridad] || s.prioridad}</span>{s.compartida_entre > 1 ? <span className="text-slate-500"> · entre {s.compartida_entre}</span> : null}</span>
                        <span className="text-slate-400">{s.comprometidos.toLocaleString()} de {s.meta.toLocaleString()}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {personas.length === 0 && <p className="text-center text-xs text-slate-500 py-4">Nadie coincide con esa búsqueda.</p>}
          </div>
        </>
      )}

      {datos.secciones_sin_equipo.length > 0 && (
        <div className="bg-red-500/5 border border-red-500/30 rounded-xl p-3">
          <div className="text-sm font-bold text-red-400">⚠️ {r.secciones_prioritarias_sin_equipo} secciones prioritarias sin nadie asignado</div>
          <p className="text-[11px] text-slate-500 mt-0.5 mb-2">Son secciones en disputa, críticas o recuperables. Primero las que más promovidos necesitan.</p>
          <div className="space-y-1">
            {datos.secciones_sin_equipo.slice(0, 15).map((s) => (
              <div key={s.seccion} className="flex items-center justify-between text-xs">
                <span className="text-slate-300">Sección {s.seccion} <span className={COLOR_PRIORIDAD[s.prioridad]}>· {NOMBRE_PRIORIDAD[s.prioridad]}</span></span>
                <span className="text-slate-400">meta {s.meta_promovidos.toLocaleString()}</span>
              </div>
            ))}
          </div>
          {datos.secciones_sin_equipo.length > 15 && <p className="text-[11px] text-slate-500 mt-2">…y {r.secciones_prioritarias_sin_equipo - 15} más.</p>}
        </div>
      )}
    </div>
  );
}
