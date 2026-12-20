import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import axios from 'axios';

const API_URL = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}/api` : '/api';

/**
 * Página PÚBLICA — sin cuenta ni contraseña. Es el enlace que le llega por
 * WhatsApp a una persona que fue registrada como promovida, para que
 * confirme que su registro es real. Solo se muestra su primer nombre y el
 * del promotor. NUNCA se pregunta por quién va a votar.
 */
export default function ConfirmarRegistro() {
  const { token } = useParams();
  const [estado, setEstado] = useState('cargando'); // cargando | listo | respondido | vencido | error
  const [datos, setDatos] = useState(null);
  const [respuesta, setRespuesta] = useState(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    axios.get(`${API_URL}/publico/confirmar-registro/${token}`)
      .then((r) => {
        setDatos(r.data.data);
        if (r.data.data.respuesta) {
          setRespuesta(r.data.data.respuesta === 'confirmado' ? 'si' : 'no');
          setEstado('respondido');
        } else setEstado('listo');
      })
      .catch((e) => setEstado(e.response?.status === 410 ? 'vencido' : 'error'));
  }, [token]);

  const responder = async (valor) => {
    setEnviando(true);
    try {
      await axios.post(`${API_URL}/publico/confirmar-registro/${token}`, { respuesta: valor });
      setRespuesta(valor);
      setEstado('respondido');
    } catch (e) {
      setEstado(e.response?.status === 410 ? 'vencido' : 'error');
    }
    setEnviando(false);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-indigo-950 to-purple-950 flex items-center justify-center p-6">
      <div className="bg-slate-900 border border-slate-700 rounded-2xl p-6 max-w-sm w-full text-center space-y-4">
        <div className="text-4xl">🤝</div>

        {estado === 'cargando' && <p className="text-slate-400 text-sm">Cargando...</p>}

        {estado === 'listo' && datos && (
          <>
            <h1 className="text-lg font-black text-white">Hola, {datos.nombre}</h1>
            <p className="text-sm text-slate-300">
              {datos.promotor ? `${datos.promotor} ` : 'Alguien del equipo '}
              te registró como simpatizante de la campaña de <b className="text-white">{datos.candidato}</b>.
            </p>
            <p className="text-sm text-slate-400">¿Es correcto?</p>
            <button onClick={() => responder('si')} disabled={enviando}
              className="w-full py-3 rounded-xl bg-emerald-600 text-white font-bold disabled:opacity-50">✅ Sí, es correcto</button>
            <button onClick={() => responder('no')} disabled={enviando}
              className="w-full py-3 rounded-xl bg-slate-700 text-white font-bold disabled:opacity-50">❌ No, yo no me registré</button>
            <p className="text-[10px] text-slate-500">
              Solo confirmamos que tu registro existe. Nunca preguntamos ni guardamos por quién vas a votar: eso es secreto.
              {' '}<Link to="/aviso-privacidad" className="underline">Aviso de privacidad</Link>
            </p>
          </>
        )}

        {estado === 'respondido' && (
          <>
            <h1 className={`text-lg font-black ${respuesta === 'si' ? 'text-emerald-400' : 'text-slate-200'}`}>
              {respuesta === 'si' ? '¡Gracias!' : 'Gracias por avisarnos'}
            </h1>
            <p className="text-sm text-slate-400">
              {respuesta === 'si'
                ? 'Tu registro quedó confirmado.'
                : 'Un coordinador va a revisar este registro. Si quieres que se borren tus datos, pídeselo a quien te contactó o consulta el aviso de privacidad.'}
            </p>
          </>
        )}

        {estado === 'vencido' && <p className="text-sm text-amber-400">Este enlace ya venció. Si quieres confirmar tu registro, pide uno nuevo a quien te contactó.</p>}
        {estado === 'error' && <p className="text-sm text-red-400">Este enlace no es válido.</p>}
      </div>
    </div>
  );
}
