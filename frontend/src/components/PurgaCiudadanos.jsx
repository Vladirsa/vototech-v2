import { useEffect, useState } from 'react';
import api from '../lib/api';

/**
 * 🆕 Cierre de campaña: borrar a TODOS los ciudadanos.
 * Solo lo ve el candidato. Pide escribir BORRAR y su contraseña.
 * No se puede deshacer.
 */
export default function PurgaCiudadanos() {
  const [resumen, setResumen] = useState(null);
  const [abierto, setAbierto] = useState(false);
  const [palabra, setPalabra] = useState('');
  const [password, setPassword] = useState('');
  const [borrando, setBorrando] = useState(false);
  const [mensaje, setMensaje] = useState(null);

  const cargar = () => api.get('/auth/purga-ciudadanos').then((r) => setResumen(r.data.data))
    .catch(() => setMensaje({ tipo: 'error', texto: 'No se pudo cargar esta sección. Revisa tu conexión y vuelve a entrar.' }));
  useEffect(() => { cargar(); }, []);

  const listo = palabra.trim().toUpperCase() === 'BORRAR' && password.length > 0;

  const borrar = async () => {
    setBorrando(true); setMensaje(null);
    try {
      const { data } = await api.post('/auth/purga-ciudadanos', { password, confirmacion: palabra });
      setMensaje({ tipo: data.data.fotos_con_error > 0 ? 'error' : 'ok', texto: data.mensaje });
      setAbierto(false); setPalabra(''); setPassword('');
      cargar();
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.response?.data?.error || 'No se pudo completar el borrado. Revisa tu conexión e intenta de nuevo.' });
    }
    setBorrando(false);
  };

  return (
    <div className="bg-slate-900/60 border border-red-500/30 rounded-xl p-4 space-y-3 mt-4">
      <div>
        <h3 className="text-sm font-bold text-white">🧹 Cierre de campaña: borrar a los ciudadanos</h3>
        <p className="text-xs text-slate-400 mt-1">
          Al terminar la elección ya no hay razón para conservar los datos de las personas. Aquí se borran todos de una vez:
          registros, notas, fotos de credencial y listas de destinatarios de mensajes. Tu equipo, tu configuración y los resultados electorales no se tocan.
        </p>
      </div>

      {resumen && (
        <div className="grid grid-cols-2 gap-2">
          <div className="bg-slate-950/50 border border-slate-800 rounded-lg p-3 text-center">
            <div className="text-lg font-black text-white">{resumen.ciudadanos.toLocaleString()}</div>
            <div className="text-[10px] text-slate-500">Ciudadanos guardados</div>
          </div>
          <div className="bg-slate-950/50 border border-slate-800 rounded-lg p-3 text-center">
            <div className="text-lg font-black text-white">{resumen.fotos_credencial.toLocaleString()}</div>
            <div className="text-[10px] text-slate-500">Fotos de credencial</div>
          </div>
        </div>
      )}

      {resumen && resumen.eleccion_ya_paso === false && (
        <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
          ⚠️ Tu elección todavía no pasa ({new Date(resumen.fecha_eleccion).toLocaleDateString('es-MX', { dateStyle: 'long' })}). Si borras ahora, pierdes todo el trabajo de campo.
        </p>
      )}

      {resumen && resumen.ciudadanos === 0 && !abierto && (
        <p className="text-xs text-emerald-400">✅ No hay ciudadanos guardados en esta campaña.</p>
      )}

      {resumen && resumen.ciudadanos > 0 && !abierto && (
        <button type="button" onClick={() => { setAbierto(true); setMensaje(null); }}
          className="w-full py-2.5 rounded-lg border border-red-500/40 text-red-400 text-xs font-bold">
          Borrar a todos los ciudadanos...
        </button>
      )}

      {abierto && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3 space-y-3">
          <p className="text-xs text-slate-200">
            <strong>Esto no se puede deshacer.</strong> Se van a borrar {resumen.ciudadanos.toLocaleString()} ciudadanos
            {resumen.fotos_credencial > 0 ? ` y ${resumen.fotos_credencial.toLocaleString()} fotos de credencial` : ''}.
            Si necesitas conservar algún reporte, descárgalo antes.
          </p>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Escribe la palabra BORRAR</label>
            <input value={palabra} onChange={(e) => setPalabra(e.target.value)} autoCapitalize="characters" autoComplete="off"
              className="w-full px-3 py-2.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-sm" />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Tu contraseña</label>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password"
              className="w-full px-3 py-2.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-sm" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" disabled={borrando} onClick={() => { setAbierto(false); setPalabra(''); setPassword(''); }}
              className="py-2.5 rounded-lg bg-slate-800 text-slate-300 text-xs font-bold">Cancelar</button>
            <button type="button" disabled={!listo || borrando} onClick={borrar}
              className="py-2.5 rounded-lg bg-red-600 text-white text-xs font-bold disabled:opacity-40">
              {borrando ? 'Borrando...' : 'Borrar todo'}
            </button>
          </div>
        </div>
      )}

      {mensaje && (
        <div className={`text-xs rounded-lg px-3 py-2 ${mensaje.tipo === 'ok' ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/30' : 'bg-red-500/10 text-red-300 border border-red-500/30'}`}>
          {mensaje.texto}
        </div>
      )}
    </div>
  );
}
