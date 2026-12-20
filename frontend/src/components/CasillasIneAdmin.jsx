import { useState, useEffect, useRef } from 'react';
import axios from 'axios';

/**
 * 📍 Importar el listado oficial de casillas del INE (solo administrador).
 *
 * Flujo: 1) eliges el archivo Excel/CSV → 2) "Revisar" muestra qué entendió
 * SIN guardar nada → 3) "Importar" lo guarda y arranca la ubicación en el
 * mapa, que sigue sola en segundo plano (una casilla por segundo).
 * Los nombres de las personas que integran cada mesa se descartan al leer.
 */
export default function CasillasIneAdmin({ estadoId, apiUrl, headers }) {
  const [archivo, setArchivo] = useState(null);
  const [anio, setAnio] = useState(new Date().getFullYear() - 2); // el listado vigente suele ser el de la última elección
  const [vista, setVista] = useState(null);
  const [mensaje, setMensaje] = useState('');
  const [trabajando, setTrabajando] = useState(false);
  const [estado, setEstado] = useState(null);
  const temporizador = useRef(null);

  const cargarEstado = () => axios.get(`${apiUrl}/admin/casillas-ine/estado`, { headers, params: { estado_id: estadoId } })
    .then(({ data }) => setEstado(data.data)).catch(() => {});

  useEffect(() => {
    setVista(null); setMensaje(''); setEstado(null);
    cargarEstado();
  }, [estadoId]);

  // Mientras el proceso corre, se actualiza el avance cada 5 segundos.
  useEffect(() => {
    clearInterval(temporizador.current);
    if (estado?.proceso?.corriendo) temporizador.current = setInterval(cargarEstado, 5000);
    return () => clearInterval(temporizador.current);
  }, [estado?.proceso?.corriendo, estadoId]);

  const enviar = async (ruta, extra = {}) => {
    const fd = new FormData();
    fd.append('archivo', archivo);
    fd.append('estado_id', estadoId);
    Object.entries(extra).forEach(([k, v]) => fd.append(k, v));
    return axios.post(`${apiUrl}/admin/casillas-ine/${ruta}`, fd, { headers: { ...headers, 'Content-Type': 'multipart/form-data' } });
  };

  const revisar = async () => {
    if (!archivo) return;
    setTrabajando(true); setMensaje(''); setVista(null);
    try {
      const { data } = await enviar('vista-previa');
      setVista(data.data);
    } catch (e) {
      setMensaje('⚠️ ' + (e.response?.data?.error || e.message));
    }
    setTrabajando(false);
  };

  const importar = async () => {
    setTrabajando(true); setMensaje('');
    try {
      const { data } = await enviar('importar', { anio });
      setMensaje('✅ ' + data.mensaje);
      setVista(null); setArchivo(null);
      cargarEstado();
    } catch (e) {
      setMensaje('⚠️ ' + (e.response?.data?.error || e.message));
    }
    setTrabajando(false);
  };

  const reanudar = async () => {
    try {
      await axios.post(`${apiUrl}/admin/casillas-ine/geocodificar`, { estado_id: estadoId }, { headers });
      setTimeout(cargarEstado, 800);
    } catch (e) { setMensaje('⚠️ ' + (e.response?.data?.error || e.message)); }
  };

  const listados = estado?.listados || [];
  const proceso = estado?.proceso;
  const pendientes = listados.reduce((s, l) => s + (l.pendiente || 0), 0);

  return (
    <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3 space-y-2">
      <div>
        <div className="text-xs font-bold text-emerald-300">📍 Ubicación de casillas (listado oficial del INE)</div>
        <div className="text-[10px] text-slate-500">
          Sube el listado de casillas del estado elegido arriba, en Excel (.xlsx) o CSV. Si el INE lo publicó en PDF, conviértelo primero a Excel.
          Solo se guardan sección, tipo de casilla y domicilio: los nombres de las personas se descartan.
        </div>
      </div>

      <div className="flex gap-2 items-center flex-wrap">
        <input type="file" accept=".xlsx,.csv" onChange={(e) => { setArchivo(e.target.files?.[0] || null); setVista(null); setMensaje(''); }}
          className="text-[11px] text-slate-300 max-w-full" />
        <button onClick={revisar} disabled={!archivo || trabajando}
          className="px-3 py-2 rounded-lg bg-emerald-700 text-white text-xs font-bold disabled:opacity-40 flex-shrink-0">
          {trabajando && !vista ? '⏳ Revisando...' : '1. Revisar'}
        </button>
      </div>

      {vista && (
        <div className="bg-slate-900/60 rounded-lg p-2 space-y-2 text-[11px] text-slate-300">
          <div>
            Leí <b className="text-white">{vista.casillas}</b> casillas de <b className="text-white">{vista.secciones}</b> secciones de {vista.estado}
            {vista.hojas > 1 ? ` (${vista.hojas} hojas)` : ''}.
            {vista.rechazadas > 0 && <> No entendí {vista.rechazadas} filas.</>}
            {vista.duplicadas > 0 && <> {vista.duplicadas} repetidas se omitieron.</>}
          </div>
          <div className="space-y-1">
            {vista.muestra.map((m, i) => (
              <div key={i} className="bg-slate-800/60 rounded px-2 py-1">
                <span className="font-bold text-white">Sección {m.seccion} · {m.numero}</span>
                <span className="text-slate-400"> — {m.ubicacion.slice(0, 90)}{m.ubicacion.length > 90 ? '…' : ''}</span>
              </div>
            ))}
          </div>
          {vista.ejemplos_rechazadas?.length > 0 && (
            <div className="text-amber-400 text-[10px]">Ejemplos de filas no entendidas: {vista.ejemplos_rechazadas.map((r) => `fila ${r.fila} (${r.motivo})`).join('; ')}</div>
          )}
          <div className="text-slate-400">¿Se ve bien? Si las secciones y los domicilios son los correctos, importa.</div>
          <div className="flex items-center gap-2">
            <label className="text-[10px] text-slate-400">Año del proceso electoral:
              <input type="number" value={anio} onChange={(e) => setAnio(parseInt(e.target.value, 10) || '')}
                className="ml-1 w-16 bg-slate-800 border border-slate-700 rounded px-1 py-0.5 text-white" />
            </label>
            <button onClick={importar} disabled={trabajando || !anio}
              className="px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold disabled:opacity-40">
              {trabajando ? '⏳ Guardando...' : '2. Importar y ubicar en el mapa'}
            </button>
          </div>
        </div>
      )}

      {mensaje && <div className="text-xs text-slate-300 bg-slate-900/50 rounded-lg p-2 whitespace-pre-wrap">{mensaje}</div>}

      {listados.length > 0 && (
        <div className="text-[11px] text-slate-300 space-y-1">
          {listados.map((l) => (
            <div key={l.anio} className="bg-slate-900/60 rounded px-2 py-1">
              <b className="text-white">Listado {l.anio}:</b> {l.total} casillas ·
              {' '}<span className="text-emerald-400">{l.exacta} exactas</span> ·
              {' '}<span className="text-amber-400">{l.aproximada} aproximadas</span> ·
              {' '}<span className="text-slate-400">{l.sin_ubicar} sin ubicar</span> ·
              {' '}<span className="text-sky-400">{l.pendiente} pendientes</span>
            </div>
          ))}
        </div>
      )}

      {proceso?.corriendo && (
        <div className="text-[11px] text-sky-300">⏳ Ubicando casillas en el mapa… {proceso.procesadas} listas. Puedes cerrar esta pantalla; sigue sola.</div>
      )}
      {!proceso?.corriendo && pendientes > 0 && (
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-amber-400">Quedan {pendientes} casillas sin procesar{proceso?.error ? ` (último aviso: ${proceso.error})` : ''}.</span>
          <button onClick={reanudar} className="px-2 py-1 rounded bg-sky-700 text-white text-[11px] font-bold">Reanudar</button>
        </div>
      )}
    </div>
  );
}
