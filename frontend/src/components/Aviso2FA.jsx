import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../lib/api';
import { useAuth } from '../lib/authStore';

// Quienes manejan la estructura completa: si les roban la contraseña, se llevan todo.
const ROLES_QUE_DEBEN_PROTEGERSE = ['candidato', 'jefe_campana', 'coord_general'];
const CLAVE = 'vototech_aviso_2fa_cerrado';

/**
 * Aviso para el mando que todavía no activó la verificación en dos pasos.
 * NO bloquea nada: solo recuerda, y se puede cerrar por hoy. Reaparece al
 * día siguiente hasta que la activen. Se ve en cualquier pantalla.
 */
export default function Aviso2FA() {
  const usuario = useAuth((s) => s.usuario);
  const [mostrar, setMostrar] = useState(false);

  useEffect(() => {
    if (!usuario || !ROLES_QUE_DEBEN_PROTEGERSE.includes(usuario.rol)) return;
    if (localStorage.getItem(CLAVE) === new Date().toDateString()) return;
    api.get('/auth/2fa/estado')
      .then((r) => { if (r.data.disponible && !r.data.activo) setMostrar(true); })
      .catch(() => {});
  }, [usuario]);

  if (!mostrar) return null;

  const cerrar = () => {
    localStorage.setItem(CLAVE, new Date().toDateString());
    setMostrar(false);
  };

  return (
    <div className="px-4 py-2 text-xs font-bold flex items-center justify-center gap-3 bg-indigo-700 text-white">
      <span>
        🔐 Protege tu cuenta: activa la verificación en dos pasos. Si alguien adivina tu contraseña,
        no podrá entrar sin tu celular.
      </span>
      <Link to="/dashboard" className="underline whitespace-nowrap">Activarla ahora</Link>
      <button onClick={cerrar} className="opacity-70 hover:opacity-100" aria-label="Cerrar aviso por hoy">✕</button>
    </div>
  );
}
