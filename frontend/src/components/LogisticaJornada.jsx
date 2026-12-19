import { useEffect, useState } from 'react';
import api from '../lib/api';

/**
 * 🆕 Logística del día de la elección, por estructura.
 * - El candidato y los coordinadores ven la lista de estructuras a su
 *   cargo: cuál está lista, cuál incompleta y cuál no tiene plan.
 * - Cada coordinador arma el plan de su equipo: punto y hora de
 *   reunión, vehículos, choferes y apoyos para su gente.
 * Solo apoyos AL EQUIPO de la campaña (es gasto que se reporta).
 */
const ESTADO = {
  listo: ['✅ Lista', 'text-emerald-400', 'border-emerald-500/40'],
  incompleto: ['🟡 Incompleta', 'text-amber-300', 'border-amber-500/40'],
  sin_plan: ['🔴 Sin plan', 'text-red-400', 'border-red-500/40'],
};
const pesos = (n) => `$${Number(n || 0).toLocaleString('es-MX', { maximumFractionDigits: 0 })}`;
const nombreRol = (rol) => String(rol || '').replace('coord_', 'Coord. ').replace(/_/g, ' ');

function PlanDeEstructura({ coordinadorId, tipos, onVolver, puedeVolver }) {
  const [datos, setDatos] = useState(null);
  const [plan, setPlan] = useState({ punto_reunion: '', hora_reunion: '', notas: '' });
  const [nuevo, setNuevo] = useState({ tipo: 'comida', descripcion: '', cantidad: '', costo_unitario: '' });
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState(null);

  const cargar = () => api.get(`/logistica/jornada/${coordinadorId}`).then((r) => {
    setDatos(r.data.data);
    const p = r.data.data.plan;
    setPlan({ punto_reunion: p.punto_reunion || '', hora_reunion: p.hora_reunion || '', notas: p.notas || '' });
  }).catch((e) => setAviso({ tipo: 'error', texto: e.response?.data?.error || 'No se pudo cargar. Revisa tu conexión.' }));
  useEffect(() => { cargar(); }, [coordinadorId]);

  const hacer = async (accion, mensajeOk) => {
    setOcupado(true); setAviso(null);
    try { await accion(); if (mensajeOk) setAviso({ tipo: 'ok', texto: mensajeOk }); await cargar(); }
    catch (e) { setAviso({ tipo: 'error', texto: e.response?.data?.error || 'No se pudo guardar. Revisa tu conexión e intenta de nuevo.' }); }
    setOcupado(false);
  };
  const guardarPlan = () => hacer(() => api.put(`/logistica/jornada/${coordinadorId}`, plan), '✅ Plan guardado');
  const agregar = () => {
    const cantidad = parseInt(nuevo.cantidad, 10);
    if (!Number.isInteger(cantidad) || cantidad < 1) { setAviso({ tipo: 'error', texto: 'Escribe la cantidad.' }); return; }
    hacer(async () => {
      await api.post(`/logistica/jornada/${coordinadorId}/apoyos`, { tipo: nuevo.tipo, descripcion: nuevo.descripcion, cantidad, costo_unitario: parseFloat(nuevo.costo_unitario) || 0 });
      setNuevo({ tipo: nuevo.tipo, descripcion: '', cantidad: '', costo_unitario: '' });
    });
  };

  if (!datos) return <div className="p-6 text-center text-sm text-slate-500">{aviso ? aviso.texto : '⏳ Cargando...'}</div>;
  const ev = datos.evaluacion;
  const campo = 'w-full px-3 py-2.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-sm';

  return (
    <div className="space-y-3">
      {puedeVolver && <button type="button" onClick={onVolver} className="text-xs text-indigo-400 font-bold py-2">← Todas las estructuras</button>}
      <div className={`bg-slate-900/60 border rounded-xl p-4 ${ESTADO[ev.estado][2]}`}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-black text-white truncate">{datos.coordinador.nombre}</div>
            <div className="text-[11px] text-slate-500">{nombreRol(datos.coordinador.rol)} · {ev.personas_equipo} {ev.personas_equipo === 1 ? 'persona' : 'personas'} en su equipo</div>
          </div>
          <div className={`text-xs font-black shrink-0 ${ESTADO[ev.estado][1]}`}>{ESTADO[ev.estado][0]}</div>
        </div>
        {ev.faltantes.length > 0 && (
          <ul className="mt-2 space-y-0.5">
            {ev.faltantes.map((f) => <li key={f} className="text-[11px] text-amber-300">• {f}</li>)}
          </ul>
        )}
      </div>

      <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-3">
        <div className="text-xs font-bold text-white">📍 Reunión del equipo</div>
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Punto de reunión</label>
          <input value={plan.punto_reunion} onChange={(e) => setPlan({ ...plan, punto_reunion: e.target.value })} placeholder="Ej. Casa de campaña, Calle 5" className={campo} />
        </div>
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Hora</label>
          <input type="time" value={plan.hora_reunion} onChange={(e) => setPlan({ ...plan, hora_reunion: e.target.value })} className={campo} />
        </div>
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Notas (opcional)</label>
          <textarea value={plan.notas} onChange={(e) => setPlan({ ...plan, notas: e.target.value })} rows={2} className={campo} />
        </div>
        <button type="button" disabled={ocupado} onClick={guardarPlan} className="w-full py-3 rounded-xl bg-indigo-600 text-white text-sm font-bold disabled:opacity-50">Guardar reunión</button>
      </div>

      <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-3">
        <div>
          <div className="text-xs font-bold text-white">🚚 Vehículos y apoyos para el equipo</div>
          <div className="text-[11px] text-slate-500">Para representantes, movilizadores y coordinadores. Es gasto de campaña: guarda tus comprobantes.</div>
        </div>

        {datos.apoyos.length === 0 ? (
          <p className="text-[11px] text-slate-500">Todavía no agregas nada.</p>
        ) : (
          <div className="space-y-1.5">
            {datos.apoyos.map((a) => (
              <div key={a.id} className="flex items-center gap-2 bg-slate-950/50 rounded-lg p-2">
                <button type="button" disabled={ocupado} aria-pressed={a.listo} aria-label={a.listo ? 'Quitar confirmación' : 'Marcar como confirmado'}
                  onClick={() => hacer(() => api.patch(`/logistica/jornada/${coordinadorId}/apoyos/${a.id}`, { listo: !a.listo }))}
                  className={`w-9 h-9 shrink-0 rounded-lg border text-base ${a.listo ? 'bg-emerald-600 border-emerald-500 text-white' : 'bg-slate-800 border-slate-600 text-slate-500'}`}>
                  {a.listo ? '✓' : ''}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-white font-bold truncate">{a.cantidad} × {tipos[a.tipo] || a.tipo}</div>
                  <div className="text-[11px] text-slate-500 truncate">{a.descripcion || 'Sin descripción'}{a.costo_unitario > 0 ? ` · ${pesos(a.cantidad * a.costo_unitario)}` : ''}</div>
                </div>
                <button type="button" disabled={ocupado} aria-label="Quitar"
                  onClick={() => hacer(() => api.delete(`/logistica/jornada/${coordinadorId}/apoyos/${a.id}`))}
                  className="w-9 h-9 shrink-0 rounded-lg text-slate-500 text-sm">✕</button>
              </div>
            ))}
            <div className="text-[11px] text-slate-400 text-right">Costo total: <strong className="text-white">{pesos(ev.costo_total)}</strong></div>
          </div>
        )}

        <div className="border-t border-slate-800 pt-3 space-y-2">
          <div className="text-[11px] text-slate-400 font-bold">Agregar</div>
          <select value={nuevo.tipo} onChange={(e) => setNuevo({ ...nuevo, tipo: e.target.value })} className={campo}>
            {Object.entries(tipos).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <input value={nuevo.descripcion} onChange={(e) => setNuevo({ ...nuevo, descripcion: e.target.value })} placeholder="Descripción (ej. Camioneta de Luis)" className={campo} />
          <div className="grid grid-cols-2 gap-2">
            <input type="number" min={1} inputMode="numeric" value={nuevo.cantidad} onChange={(e) => setNuevo({ ...nuevo, cantidad: e.target.value })} placeholder="Cantidad" className={campo} />
            <input type="number" min={0} inputMode="decimal" value={nuevo.costo_unitario} onChange={(e) => setNuevo({ ...nuevo, costo_unitario: e.target.value })} placeholder="Costo c/u ($)" className={campo} />
          </div>
          <button type="button" disabled={ocupado} onClick={agregar} className="w-full py-3 rounded-xl bg-slate-700 text-white text-sm font-bold disabled:opacity-50">+ Agregar</button>
        </div>
      </div>

      {aviso && (
        <div className={`text-xs rounded-lg px-3 py-2 ${aviso.tipo === 'ok' ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/30' : 'bg-red-500/10 text-red-300 border border-red-500/30'}`}>{aviso.texto}</div>
      )}
    </div>
  );
}

export default function LogisticaJornada() {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');
  const [abierta, setAbierta] = useState(null);
  const [busqueda, setBusqueda] = useState('');

  const cargar = () => api.get('/logistica/jornada').then((r) => {
    const d = r.data.data;
    setDatos(d);
    // Quien solo tiene su propio plan entra directo a él.
    if (d.estructuras.length === 1) setAbierta(d.estructuras[0].id);
  }).catch((e) => setError(e.response?.data?.error || 'No se pudo cargar. Revisa tu conexión.'));
  useEffect(() => { cargar(); }, []);

  if (error) return <div className="p-6 text-center text-sm text-red-400">{error}</div>;
  if (!datos) return <div className="p-6 text-center text-sm text-slate-500">⏳ Cargando...</div>;
  if (datos.estructuras.length === 0) {
    return (
      <div className="p-8 text-center">
        <div className="text-4xl mb-3">🚚</div>
        <p className="text-slate-400 text-sm">La logística la arman los coordinadores.</p>
        <p className="text-slate-500 text-xs mt-1">Tu coordinador te dirá el punto y la hora de reunión.</p>
      </div>
    );
  }
  if (abierta) {
    return <PlanDeEstructura coordinadorId={abierta} tipos={datos.tipos} puedeVolver={datos.estructuras.length > 1} onVolver={() => { setAbierta(null); cargar(); }} />;
  }

  const r = datos.resumen;
  const texto = busqueda.trim().toLowerCase();
  const lista = texto ? datos.estructuras.filter((e) => e.nombre.toLowerCase().includes(texto)) : datos.estructuras;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        {[[r.listas, 'Listas', 'text-emerald-400'], [r.incompletas, 'Incompletas', 'text-amber-300'], [r.sin_plan, 'Sin plan', r.sin_plan > 0 ? 'text-red-400' : 'text-emerald-400']].map(([n, t, c]) => (
          <div key={t} className="bg-slate-900/60 border border-slate-800 rounded-xl p-3 text-center">
            <div className={`text-lg font-black ${c}`}>{n}</div>
            <div className="text-[10px] text-slate-500">{t}</div>
          </div>
        ))}
      </div>
      <div className="text-[11px] text-slate-400">Costo total planeado: <strong className="text-white">{pesos(r.costo_total)}</strong>. Primero aparecen las que van más atrasadas.</div>
      <input value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="🔍 Buscar coordinador..." className="w-full px-4 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm" />
      <div className="space-y-2">
        {lista.map((e) => (
          <button key={e.id} type="button" onClick={() => setAbierta(e.id)} className={`w-full text-left bg-slate-900/60 border rounded-xl p-3 ${ESTADO[e.estado][2]}`}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-bold text-white truncate">{e.nombre}{e.es_mio ? ' (tú)' : ''}</div>
                <div className="text-[11px] text-slate-500 truncate">{nombreRol(e.rol)} · {e.personas_equipo} {e.personas_equipo === 1 ? 'persona' : 'personas'}{e.reporta_a ? ` · reporta a ${e.reporta_a}` : ''}</div>
              </div>
              <div className={`text-[11px] font-black shrink-0 ${ESTADO[e.estado][1]}`}>{ESTADO[e.estado][0]}</div>
            </div>
            <div className="mt-1.5 text-[11px] text-slate-400">
              {e.punto_reunion ? `📍 ${e.punto_reunion}${e.hora_reunion ? ` · ${e.hora_reunion}` : ''}` : '📍 Sin punto de reunión'}
              {' · '}🚚 {e.vehiculos} · 🍽️ {e.comidas}{e.costo_total > 0 ? ` · ${pesos(e.costo_total)}` : ''}
            </div>
            {e.estado !== 'listo' && <div className="mt-1 text-[11px] text-amber-300 truncate">{e.faltantes.join(' · ')}</div>}
          </button>
        ))}
        {lista.length === 0 && <p className="text-center text-xs text-slate-500 py-4">Nadie coincide con esa búsqueda.</p>}
      </div>
    </div>
  );
}
