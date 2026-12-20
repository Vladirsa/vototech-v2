import { useState, useEffect } from 'react';
import api from '../lib/api';

/**
 * 📍 Pone en el mapa de la campaña las casillas del listado oficial del INE.
 * Aparece en Estructura → Casillas → Representantes. Solo lo ve el mando.
 * No mueve los puntos que alguien ya acomodó a mano.
 */
export default function UbicacionCasillasIne({ onAplicado }) {
  const [datos, setDatos] = useState(null);
  const [aplicando, setAplicando] = useState(false);
  const [mensaje, setMensaje] = useState('');
  const [sobrescribir, setSobrescribir] = useState(false);

  const cargar = () => api.get('/dia-eleccion/casillas-ine/resumen').then((r) => setDatos(r.data.data)).catch(() => setDatos(null));
  useEffect(() => { cargar(); }, []);

  // Sin listado importado para este estado: no se muestra nada (no estorba).
  if (!datos || !datos.total) return null;

  const aplicar = async () => {
    setAplicando(true); setMensaje('');
    try {
      const { data } = await api.post('/dia-eleccion/casillas-ine/aplicar', { sobrescribir });
      setMensaje('✅ ' + data.mensaje);
      cargar();
      onAplicado?.();
    } catch (e) {
      setMensaje('⚠️ ' + (e.response?.data?.error || 'No se pudo aplicar'));
    }
    setAplicando(false);
  };

  const sinPunto = datos.total - datos.con_punto;

  return (
    <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3 space-y-2">
      <div className="text-xs font-bold text-emerald-300">📍 Ubicación oficial de casillas (INE {datos.anio})</div>
      <div className="text-[11px] text-slate-300">
        Para tu territorio el INE tiene <b className="text-white">{datos.total}</b> casillas;
        {' '}<b className="text-white">{datos.con_punto}</b> ya tienen su punto en el mapa
        {sinPunto > 0 ? ` y ${sinPunto} no se pudieron ubicar (se acomodan a mano)` : ''}.
        {datos.ya_aplicadas > 0 && <> Ya usas {datos.ya_aplicadas} en tu mapa.</>}
      </div>
      <div className="text-[10px] text-slate-500">
        Es la ubicación de la última elección: el INE publica la de 2027 meses antes de la jornada. Los puntos son aproximados y puedes arrastrarlos en el mapa.
      </div>
      <label className="flex items-center gap-2 text-[10px] text-slate-400">
        <input type="checkbox" checked={sobrescribir} onChange={(e) => setSobrescribir(e.target.checked)} />
        También reemplazar los puntos que acomodé a mano
      </label>
      <button onClick={aplicar} disabled={aplicando || datos.con_punto === 0}
        className="px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold disabled:opacity-40">
        {aplicando ? '⏳ Aplicando...' : 'Poner en mi mapa'}
      </button>
      {mensaje && <div className="text-xs text-slate-300">{mensaje}</div>}
    </div>
  );
}
