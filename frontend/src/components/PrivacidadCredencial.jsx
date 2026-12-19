import { useEffect, useState } from 'react';
import api from '../lib/api';

/**
 * 🆕 Privacidad de la credencial para votar.
 * Dos funciones del sistema usan la credencial del INE. Las dos vienen
 * APAGADAS. Solo el candidato o el jefe de campaña las pueden encender,
 * y para encenderlas deben aceptar que la campaña es la responsable de
 * esos datos. Apagarlas es inmediato, sin confirmación.
 */
const FUNCIONES = [
  {
    clave: 'lectura_credencial_ia',
    titulo: 'Leer credencial con una foto (IA)',
    queHace: 'El promotor toma una foto de la credencial y el sistema llena solo el nombre y el domicilio.',
    riesgo: 'La foto no se guarda, pero sí se envía a un servicio externo de inteligencia artificial para leerla.',
  },
  {
    clave: 'foto_credencial_afiliacion',
    titulo: 'Recibir foto de credencial en la afiliación pública',
    queHace: 'En el enlace público de afiliación, la persona puede subir la foto de su credencial (frente y reverso).',
    riesgo: 'Estas fotos SÍ se guardan. Tu campaña queda obligada a resguardarlas y a borrarlas si la persona lo pide.',
  },
];

export default function PrivacidadCredencial() {
  const [datos, setDatos] = useState(null);
  const [porEncender, setPorEncender] = useState(null); // clave de la función que se quiere encender
  const [acepto, setAcepto] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [mensaje, setMensaje] = useState(null);

  useEffect(() => {
    api.get('/auth/privacidad-credencial')
      .then((r) => setDatos(r.data.data))
      .catch(() => setMensaje({ tipo: 'error', texto: 'No se pudo cargar esta sección. Revisa tu conexión y vuelve a entrar.' }));
  }, []);

  const guardar = async (clave, valor) => {
    setGuardando(true);
    setMensaje(null);
    try {
      const r = await api.patch('/auth/privacidad-credencial', { [clave]: valor, acepto_responsabilidad: valor ? true : undefined });
      setDatos(r.data.data);
      setMensaje({ tipo: 'ok', texto: valor ? '✅ Función encendida' : '✅ Función apagada' });
      setPorEncender(null);
      setAcepto(false);
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.response?.data?.error || 'No se pudo guardar el cambio. Intenta de nuevo.' });
    }
    setGuardando(false);
  };

  return (
    <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-3 mt-4">
      <div>
        <h3 className="text-sm font-bold text-white">🔒 Privacidad: credencial para votar</h3>
        <p className="text-xs text-slate-400 mt-1">
          La credencial es un dato personal delicado. Estas dos funciones vienen apagadas. Enciéndelas solo si tu campaña
          las necesita y tu aviso de privacidad las menciona. Si tienes duda, consulta a tu abogado.
        </p>
      </div>

      {!datos && !mensaje && <p className="text-xs text-slate-500">⏳ Cargando...</p>}

      {datos && FUNCIONES.map((f) => {
        const encendida = datos[f.clave] === true;
        return (
          <div key={f.clave} className="border border-slate-800 rounded-lg p-3 space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-bold text-white">{f.titulo}</div>
                <div className={`text-[11px] font-bold ${encendida ? 'text-amber-400' : 'text-slate-500'}`}>{encendida ? 'Encendida' : 'Apagada'}</div>
              </div>
              <button type="button" disabled={guardando}
                onClick={() => (encendida ? guardar(f.clave, false) : (setPorEncender(f.clave), setAcepto(false), setMensaje(null)))}
                className={`shrink-0 px-4 py-2.5 rounded-lg text-xs font-bold disabled:opacity-50 ${encendida ? 'bg-slate-700 text-white' : 'bg-indigo-600 text-white'}`}>
                {encendida ? 'Apagar' : 'Encender'}
              </button>
            </div>
            <p className="text-xs text-slate-400">{f.queHace}</p>
            <p className="text-xs text-amber-300/90">⚠️ {f.riesgo}</p>

            {porEncender === f.clave && !encendida && (
              <div className="bg-amber-500/10 border border-amber-500/30 rounded-lg p-3 space-y-3">
                <label className="flex items-start gap-2 text-xs text-slate-200 cursor-pointer">
                  <input type="checkbox" checked={acepto} onChange={(e) => setAcepto(e.target.checked)} className="mt-0.5 w-4 h-4" />
                  <span>Entiendo que mi campaña es la responsable de estos datos ante cada persona, y que debo pedirle su permiso antes de usar su credencial.</span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => { setPorEncender(null); setAcepto(false); }}
                    className="py-2.5 rounded-lg bg-slate-800 text-slate-300 text-xs font-bold">Cancelar</button>
                  <button type="button" disabled={!acepto || guardando} onClick={() => guardar(f.clave, true)}
                    className="py-2.5 rounded-lg bg-amber-600 text-white text-xs font-bold disabled:opacity-40">
                    {guardando ? 'Guardando...' : 'Sí, encender'}
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {datos?.cambiado_en && (
        <p className="text-[11px] text-slate-500">Último cambio: {new Date(datos.cambiado_en).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' })}</p>
      )}
      {mensaje && (
        <div className={`text-xs rounded-lg px-3 py-2 ${mensaje.tipo === 'ok' ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/30' : 'bg-red-500/10 text-red-300 border border-red-500/30'}`}>
          {mensaje.texto}
        </div>
      )}
    </div>
  );
}
