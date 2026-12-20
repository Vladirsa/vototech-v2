import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import axios from 'axios';

const API_URL = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}/api` : '/api';
const mxn = (n) => (n == null ? '—' : `$${Math.round(n).toLocaleString('es-MX')}`);
const fecha = (f) => new Date(f).toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric' });

/** 📄 Página pública de una cotización (se abre con la liga que se le manda al prospecto). */
export default function CotizacionPublica() {
  const { token } = useParams();
  const [c, setC] = useState(null);
  const [error, setError] = useState('');
  const [copiado, setCopiado] = useState(false);

  useEffect(() => {
    axios.get(`${API_URL}/publico/cotizacion/${token}`).then((r) => setC(r.data.data))
      .catch((e) => setError(e.response?.data?.error || 'No pudimos abrir esta cotización.'));
  }, [token]);

  const copiar = async () => {
    try { await navigator.clipboard.writeText(window.location.href); setCopiado(true); setTimeout(() => setCopiado(false), 2000); } catch { /* la liga sigue visible en la barra */ }
  };

  if (error) return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4 text-center">
      <div><div className="text-4xl mb-2">🔎</div><p className="text-slate-300 text-sm">{error}</p>
        <Link to="/cotizar" className="inline-block mt-4 px-5 py-2.5 rounded-xl bg-indigo-600 text-white font-bold text-sm">Hacer una cotización nueva</Link></div>
    </div>
  );
  if (!c) return <div className="min-h-screen bg-slate-950 flex items-center justify-center text-slate-500 text-sm">Cargando tu cotización...</div>;

  const cmp = c.comparativo;
  return (
    <div className="min-h-screen bg-gradient-to-br from-indigo-950 via-slate-950 to-purple-950 p-4 flex items-center justify-center">
      <div className="max-w-lg w-full space-y-4">
        <div className="text-center">
          <div className="text-3xl mb-1">🗳️</div>
          <h1 className="text-xl font-black text-white">Cotización para {c.nombre}</h1>
          <p className="text-xs text-slate-400 mt-1">No. {String(c.id).padStart(5, '0')} · {fecha(c.creado_en)}</p>
        </div>
        <div className="bg-slate-900/80 border border-slate-700 rounded-2xl p-5 space-y-4">
          {!c.vigente && <div className="bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs rounded-lg px-3 py-2">Esta cotización venció el {fecha(c.vence_en)}. Los precios pueden cambiar; pide una nueva.</div>}
          <div className="text-center">
            <div className="text-sm font-black text-white">{c.tipo_nombre} · {c.territorio || 'Territorio por confirmar'}</div>
            {c.electores > 0 && <div className="text-[11px] text-slate-400">{c.electores.toLocaleString('es-MX')} electores</div>}
          </div>
          <div className="grid grid-cols-2 gap-2">
            {[['basico', 'Básico', c.basico], ['premium', '⭐ Premium', c.premium]].map(([id, t, p]) => (
              <div key={id} className={`rounded-xl p-3 border-2 ${c.plan === id ? 'border-indigo-500 bg-indigo-500/10' : 'border-slate-700 bg-slate-800/40'}`}>
                <div className="text-[10px] font-bold text-slate-400 uppercase">{t}{c.plan === id ? ' · tu elección' : ''}</div>
                <div className="text-xl font-black text-white">{mxn(p)}</div>
                <div className="text-[9px] text-slate-500">al mes</div>
              </div>
            ))}
          </div>
          {cmp && cmp.municipios_con_dato > 0 && (
            <div className="bg-indigo-500/10 border border-indigo-500/30 rounded-xl p-3 text-[11px] text-slate-300 space-y-1">
              <div className="font-bold text-indigo-300">Todo el estado o cada municipio por separado</div>
              <div>Plan estatal: {mxn(cmp.estatal_basico)} · {mxn(cmp.estatal_premium)} al mes</div>
              <div>Suma de {cmp.municipios_con_dato} municipios: {mxn(cmp.suma_basico)} · {mxn(cmp.suma_premium)} al mes</div>
              {!cmp.completo && <div className="text-amber-300">Comparativo parcial: faltan {cmp.municipios_sin_dato} municipios por confirmar.</div>}
            </div>
          )}
          <div className="bg-slate-800/40 rounded-xl p-3 space-y-1">
            {c.caracteristicas[c.plan].map((x) => <div key={x} className="text-[11px] text-slate-300 flex gap-1.5"><span className="text-emerald-400">✓</span> {x}</div>)}
          </div>
          <a href={c.url_pdf} target="_blank" rel="noreferrer" className="block text-center w-full py-3 rounded-xl bg-indigo-600 text-white font-black text-sm">📄 Descargar PDF</a>
          <button onClick={copiar} className="w-full py-2.5 rounded-xl bg-slate-800 text-slate-200 font-bold text-xs">{copiado ? '✓ Liga copiada' : '🔗 Copiar liga para compartir'}</button>
          <p className="text-[10px] text-slate-500 text-center">Estimado con vigencia de {c.vigencia_dias} días (hasta el {fecha(c.vence_en)}). El precio final se confirma con la lista nominal oficial.</p>
        </div>
      </div>
    </div>
  );
}
