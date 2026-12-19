import { useEffect, useState } from 'react';
import PrivacidadCredencial from '../components/PrivacidadCredencial';
import PurgaCiudadanos from '../components/PurgaCiudadanos';
import api from '../lib/api';
import { useAuth } from '../lib/authStore';

/**
 * 🆕 NUEVO — "Configuración de campaña", dentro de Administración y
 * Cumplimiento → pestaña "⚙️ Configuración".
 *
 * Antes no existía NINGÚN lugar en la app para poner la meta de
 * votos para ganar ni la fecha de la elección — el Dashboard ya las
 * usaba (el medidor "Avance hacia la meta electoral", el ritmo
 * diario necesario en Priorización), pero solo se podían cambiar
 * directo en la base de datos. Aquí el propio candidato o jefe de
 * campaña las pone y las actualiza cuando quiera.
 */
// 🆕 Partidos que se pueden marcar como parte de la coalición.
const PARTIDOS_COALICION = [
  { clave: 'morena', nombre: 'Morena' }, { clave: 'pan', nombre: 'PAN' }, { clave: 'pri', nombre: 'PRI' },
  { clave: 'pvem', nombre: 'PVEM' }, { clave: 'pt', nombre: 'PT' }, { clave: 'mc', nombre: 'MC' },
  { clave: 'prd', nombre: 'PRD' }, { clave: 'panalt', nombre: 'Nueva Alianza' },
  { clave: 'pchu', nombre: 'Chiapas Unido' }, { clave: 'pmch', nombre: 'Mover a Chiapas' },
  { clave: 'ppch', nombre: 'Popular Chiapaneco' }, { clave: 'pes', nombre: 'PES' },
  { clave: 'rsp', nombre: 'RSP' }, { clave: 'fxm', nombre: 'Fuerza por México' },
];

export default function ConfiguracionCampana() {
  const usuario = useAuth((s) => s.usuario);
  const puedeEditar = ['candidato', 'jefe_campana'].includes(usuario?.rol);

  const [campana, setCampana] = useState(null);
  const [metaVotos, setMetaVotos] = useState('');
  const [fechaEleccion, setFechaEleccion] = useState('');
  // 🆕 Estrategia: coalición, participación esperada y colchón
  const [coalicion, setCoalicion] = useState([]);
  const [coalicionRival, setCoalicionRival] = useState([]);
  const [participacion, setParticipacion] = useState('');
  const [colchon, setColchon] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [mensaje, setMensaje] = useState(null);

  useEffect(() => {
    api.get('/auth/mi-campana').then((r) => {
      const d = r.data.data;
      setCampana(d);
      setMetaVotos(d.meta_votos || '');
      setFechaEleccion(d.fecha_eleccion ? d.fecha_eleccion.slice(0, 10) : '');
      setCoalicion(Array.isArray(d.coalicion) ? d.coalicion : []);
      setCoalicionRival(Array.isArray(d.coalicion_rival) ? d.coalicion_rival : []);
      setParticipacion(d.participacion_esperada != null ? String(Number(d.participacion_esperada)) : '');
      setColchon(d.colchon_pct != null ? String(Number(d.colchon_pct)) : '');
    }).catch(() => {});
  }, []);

  const guardar = async () => {
    setGuardando(true);
    setMensaje(null);
    try {
      const cuerpo = {};
      if (metaVotos !== '') cuerpo.meta_votos = parseInt(metaVotos);
      if (fechaEleccion !== '') cuerpo.fecha_eleccion = fechaEleccion;
      cuerpo.coalicion = coalicion;
      // Un partido no puede estar en los dos lados: gana el propio.
      cuerpo.coalicion_rival = coalicionRival.filter((p) => p !== campana.partido && !coalicion.includes(p));
      cuerpo.participacion_esperada = participacion === '' ? null : parseFloat(participacion);
      cuerpo.colchon_pct = colchon === '' ? null : parseFloat(colchon);
      const r = await api.patch('/auth/mi-campana', cuerpo);
      setMensaje({ tipo: 'ok', texto: r.data.mensaje || '✅ Guardado' });
    } catch (e) {
      setMensaje({ tipo: 'error', texto: e.response?.data?.error || 'No se pudo guardar' });
    } finally {
      setGuardando(false);
    }
  };

  if (!campana) {
    return <div className="text-sm text-slate-500 text-center py-8">⏳ Cargando configuración...</div>;
  }

  if (!puedeEditar) {
    return (
      <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 text-sm text-slate-400">
        Solo el candidato o el jefe de campaña pueden cambiar la configuración de la campaña.
      </div>
    );
  }

  return (
    <div className="max-w-lg space-y-4">
      <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-4">
        <div>
          <label className="text-xs font-bold text-slate-400 uppercase">🎯 Meta de votos para ganar</label>
          <p className="text-[11px] text-slate-500 mb-1.5">Este número es el que se usa en el medidor "Avance hacia la meta electoral" del Dashboard y para calcular cuántos promovidos necesitas por día.</p>
          <input
            type="number"
            min="1"
            value={metaVotos}
            onChange={(e) => setMetaVotos(e.target.value)}
            placeholder="Ej. 15000"
            className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2.5 text-white text-sm"
          />
          {!campana.meta_votos && (
            <p className="text-[10px] text-amber-400 mt-1">⚠️ Todavía no has puesto una meta — mientras tanto, el sistema está usando un cálculo automático (35% de la lista nominal de tu territorio) solo como referencia.</p>
          )}
        </div>

        <div>
          <label className="text-xs font-bold text-slate-400 uppercase">📅 Fecha de la elección</label>
          <p className="text-[11px] text-slate-500 mb-1.5">Se usa para calcular los días restantes y el ritmo diario necesario.</p>
          <input
            type="date"
            value={fechaEleccion}
            onChange={(e) => setFechaEleccion(e.target.value)}
            className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2.5 text-white text-sm"
          />
        </div>

        {/* 🆕 ESTRATEGIA — alimenta el "número para ganar" de cada sección */}
        <div className="border-t border-slate-800 pt-4">
          <label className="text-xs font-bold text-slate-400 uppercase">🤝 Partidos que postulan al candidato</label>
          <p className="text-[11px] text-slate-500 mb-2">Si vas en coalición o candidatura común, marca a todos los partidos. Sus votos se suman como tuyos. Tu partido principal ({(campana.partido || '').toUpperCase()}) ya cuenta.</p>
          <div className="flex flex-wrap gap-2">
            {PARTIDOS_COALICION.filter((p) => p.clave !== campana.partido).map((p) => {
              const marcado = coalicion.includes(p.clave);
              return (
                <button key={p.clave} type="button"
                  onClick={() => setCoalicion(marcado ? coalicion.filter((x) => x !== p.clave) : [...coalicion, p.clave])}
                  aria-pressed={marcado}
                  className={`px-3 py-2 rounded-lg text-xs font-bold border ${marcado ? 'bg-indigo-600 border-indigo-500 text-white' : 'bg-slate-800 border-slate-700 text-slate-400'}`}>
                  {marcado ? '✓ ' : ''}{p.nombre}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <label className="text-xs font-bold text-slate-400 uppercase">⚔️ Partidos que postulan a tu rival principal</label>
          <p className="text-[11px] text-slate-500 mb-2">Opcional. Si tu rival también va en coalición, marca a sus partidos para sumar sus votos. Si no marcas ninguno, el sistema toma como rival al partido más votado que no esté contigo.</p>
          <div className="flex flex-wrap gap-2">
            {PARTIDOS_COALICION.filter((p) => p.clave !== campana.partido && !coalicion.includes(p.clave)).map((p) => {
              const marcado = coalicionRival.includes(p.clave);
              return (
                <button key={p.clave} type="button"
                  onClick={() => setCoalicionRival(marcado ? coalicionRival.filter((x) => x !== p.clave) : [...coalicionRival, p.clave])}
                  aria-pressed={marcado}
                  className={`px-3 py-2 rounded-lg text-xs font-bold border ${marcado ? 'bg-rose-700 border-rose-500 text-white' : 'bg-slate-800 border-slate-700 text-slate-400'}`}>
                  {marcado ? '✓ ' : ''}{p.nombre}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <label className="text-xs font-bold text-slate-400 uppercase">🗳️ Participación esperada (%)</label>
          <p className="text-[11px] text-slate-500 mb-1.5">Qué porcentaje de la lista nominal crees que saldrá a votar. Una elección intermedia (como 2027) suele tener menos votantes que una presidencial: en 2021 votó cerca de 53% a nivel nacional. Déjalo vacío para usar la misma participación de la última elección.</p>
          <input type="number" min="5" max="95" step="0.5" inputMode="decimal" value={participacion}
            onChange={(e) => setParticipacion(e.target.value)} placeholder="Ej. 52"
            className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2.5 text-white text-sm" />
        </div>

        <div>
          <label className="text-xs font-bold text-slate-400 uppercase">🛡️ Colchón sobre el rival (%)</label>
          <p className="text-[11px] text-slate-500 mb-1.5">Ventaja de seguridad: el número para ganar de cada sección son los votos esperados del rival más fuerte, más este porcentaje. Vacío = 5%.</p>
          <input type="number" min="0" max="50" step="1" inputMode="decimal" value={colchon}
            onChange={(e) => setColchon(e.target.value)} placeholder="5"
            className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2.5 text-white text-sm" />
        </div>

        {mensaje && (
          <div className={`text-xs rounded-lg px-3 py-2 ${mensaje.tipo === 'ok' ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/30' : 'bg-red-500/10 text-red-300 border border-red-500/30'}`}>
            {mensaje.texto}
          </div>
        )}

        <button
          onClick={guardar}
          disabled={guardando}
          className="w-full py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-bold"
        >
          {guardando ? 'Guardando...' : 'Guardar cambios'}
        </button>
      </div>

      {/* 🆕 Privacidad: funciones que tocan la credencial para votar */}
      <PrivacidadCredencial />

      {/* 🆕 Cierre de campaña: solo el candidato */}
      {usuario?.rol === 'candidato' && <PurgaCiudadanos />}
    </div>
  );
}
