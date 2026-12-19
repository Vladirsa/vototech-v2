import { useEffect, useState } from 'react';
import api from '../lib/api';
import { guardarEnColaOffline } from '../lib/colaOffline';

/**
 * 🆕 Jornada: apertura, cortes de afluencia y cierre de casillas.
 * - El representante avisa por su casilla con botones grandes.
 * - Coordinadores y mandos ven cuántas abrieron, cuáles faltan y la
 *   afluencia de cada corte.
 * Si no hay señal, el aviso se guarda en el celular y se manda solo.
 */
const hora = (iso) => new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });

function TarjetaCasilla({ casilla, horasCorte, onCambio }) {
  const [estado, setEstado] = useState(casilla);
  const [valores, setValores] = useState({});
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState('');
  useEffect(() => { setEstado(casilla); }, [casilla]);

  const mandar = async (ruta, cuerpo, alGuardar) => {
    setOcupado(true); setAviso('');
    try {
      await api.post(ruta, cuerpo);
      alGuardar(); onCambio();
    } catch (e) {
      if (!e.response) {
        await guardarEnColaOffline('jornada_casilla', ruta, cuerpo);
        alGuardar();
        setAviso('📡 Sin señal: se guardó en este celular y se enviará solo cuando haya conexión.');
      } else {
        setAviso(e.response?.data?.error || 'No se pudo guardar. Intenta de nuevo.');
      }
    }
    setOcupado(false);
  };

  const avisar = (evento) => {
    const cuando = new Date().toISOString();
    mandar(`/dia-eleccion/casillas/${estado.id}/jornada`, { evento, cuando },
      () => setEstado((x) => ({ ...x, [evento === 'abierta' ? 'abierta_en' : 'cerrada_en']: cuando })));
  };
  const guardarCorte = (h) => {
    const n = parseInt(valores[h], 10);
    if (!Number.isInteger(n) || n < 0) { setAviso('Escribe cuántas personas han votado.'); return; }
    mandar(`/dia-eleccion/casillas/${estado.id}/corte`, { hora: h, votantes: n },
      () => { setEstado((x) => ({ ...x, cortes: { ...x.cortes, [h]: n } })); setValores((v) => ({ ...v, [h]: '' })); });
  };

  return (
    <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-3">
      <div className="flex items-baseline justify-between">
        <div className="text-sm font-black text-white">Sección {estado.seccion} · Casilla {estado.numero}</div>
        {estado.personas_esperadas ? <div className="text-[11px] text-slate-500">~{estado.personas_esperadas} electores</div> : null}
      </div>

      {!estado.abierta_en ? (
        <button type="button" disabled={ocupado} onClick={() => avisar('abierta')}
          className="w-full py-4 rounded-xl bg-emerald-600 text-white text-base font-black disabled:opacity-50">
          ✅ Ya abrió la casilla
        </button>
      ) : (
        <div className="text-xs text-emerald-400 font-bold">✅ Abrió a las {hora(estado.abierta_en)}</div>
      )}

      {estado.abierta_en && (
        <div className="space-y-2">
          <div className="text-[11px] text-slate-400">¿Cuántas personas han votado? Cuenta las que ya pasaron, a la hora del corte.</div>
          {horasCorte.map((h) => (
            <div key={h} className="flex items-center gap-2">
              <div className="w-16 text-xs font-bold text-white">{h}:00</div>
              {estado.cortes?.[h] != null && valores[h] === undefined ? (
                <>
                  <div className="flex-1 text-sm text-slate-200">{estado.cortes[h]} personas</div>
                  <button type="button" onClick={() => setValores((v) => ({ ...v, [h]: String(estado.cortes[h]) }))} className="px-3 py-2 text-[11px] text-slate-400 underline">Corregir</button>
                </>
              ) : (
                <>
                  <input type="number" min={0} inputMode="numeric" placeholder="Personas" value={valores[h] ?? ''} onChange={(e) => setValores((v) => ({ ...v, [h]: e.target.value }))}
                    className="flex-1 min-w-0 px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-base font-bold" />
                  <button type="button" disabled={ocupado} onClick={() => guardarCorte(h)} className="px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-xs font-bold disabled:opacity-50">Enviar</button>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {estado.abierta_en && (!estado.cerrada_en ? (
        <button type="button" disabled={ocupado} onClick={() => avisar('cerrada')}
          className="w-full py-3 rounded-xl border border-slate-600 text-slate-200 text-sm font-bold disabled:opacity-50">
          🔒 Ya cerró la casilla
        </button>
      ) : (
        <div className="text-xs text-slate-300 font-bold">🔒 Cerró a las {hora(estado.cerrada_en)}</div>
      ))}

      {aviso && <div className="text-[11px] text-amber-300 bg-amber-500/10 rounded-lg px-3 py-2">{aviso}</div>}
    </div>
  );
}

export default function JornadaCasillas({ verResumen }) {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');
  const cargar = () => api.get('/dia-eleccion/jornada').then((r) => { setDatos(r.data.data); setError(''); })
    .catch((e) => { if (!datos) setError(e.response?.data?.error || 'No se pudo cargar. Revisa tu conexión.'); });
  useEffect(() => { cargar(); const t = setInterval(cargar, 60000); return () => clearInterval(t); }, []);

  if (error) return <div className="p-6 text-center text-sm text-red-400">{error}</div>;
  if (!datos) return <div className="p-6 text-center text-sm text-slate-500">⏳ Cargando...</div>;
  const r = datos.resumen;

  if (r.total === 0) {
    return (
      <div className="p-8 text-center">
        <div className="text-4xl mb-3">🗳️</div>
        <p className="text-slate-400 text-sm">No tienes casillas asignadas todavía.</p>
        <p className="text-slate-500 text-xs mt-1">Pide a tu coordinador que te asigne tu casilla.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {verResumen && (
        <>
          <div className="grid grid-cols-3 gap-2">
            <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-3 text-center">
              <div className="text-lg font-black text-emerald-400">{r.abiertas}</div>
              <div className="text-[10px] text-slate-500">Abiertas ({r.pct_abiertas}%)</div>
            </div>
            <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-3 text-center">
              <div className={`text-lg font-black ${r.sin_abrir > 0 ? 'text-red-400' : 'text-emerald-400'}`}>{r.sin_abrir}</div>
              <div className="text-[10px] text-slate-500">Sin avisar apertura</div>
            </div>
            <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-3 text-center">
              <div className="text-lg font-black text-white">{r.cerradas}</div>
              <div className="text-[10px] text-slate-500">Cerradas</div>
            </div>
          </div>

          <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-3">
            <div className="text-xs font-bold text-white mb-2">Afluencia por corte</div>
            {r.cortes.map((c) => (
              <div key={c.hora} className="flex items-center justify-between text-xs py-1.5 border-t border-slate-800 first:border-t-0">
                <span className="text-slate-300 font-bold">{c.hora}:00</span>
                <span className="text-slate-400">{c.casillas_reportaron} de {r.total} casillas</span>
                <span className="text-white font-black">{c.participacion_pct != null ? `${c.participacion_pct}%` : '—'}</span>
              </div>
            ))}
            <p className="text-[11px] text-slate-500 mt-2">El porcentaje es la afluencia en las casillas que ya mandaron ese corte, sobre sus electores estimados.</p>
          </div>

          {datos.sin_abrir.length > 0 && (
            <div className="bg-red-500/5 border border-red-500/30 rounded-xl p-3">
              <div className="text-sm font-bold text-red-400">⚠️ Casillas sin aviso de apertura</div>
              <p className="text-[11px] text-slate-500 mb-2">Llama al representante. Si no hay nadie asignado, manda a alguien.</p>
              <div className="space-y-1.5">
                {datos.sin_abrir.slice(0, 30).map((c) => (
                  <div key={c.id} className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-300 min-w-0 truncate">Secc. {c.seccion} · {c.numero} · {c.representante || (c.general ? `General: ${c.general}` : <span className="text-red-400">sin representante</span>)}</span>
                    {(c.telefono || c.telefono_general) && <a href={`tel:${c.telefono || c.telefono_general}`} className="shrink-0 px-3 py-1.5 rounded-lg bg-slate-800 text-white font-bold">📞 Llamar</a>}
                  </div>
                ))}
              </div>
              {r.sin_abrir > 30 && <p className="text-[11px] text-slate-500 mt-2">…y {r.sin_abrir - 30} más.</p>}
            </div>
          )}
        </>
      )}

      {datos.casillas.map((c) => <TarjetaCasilla key={c.id} casilla={c} horasCorte={datos.horas_corte} onCambio={cargar} />)}
    </div>
  );
}
