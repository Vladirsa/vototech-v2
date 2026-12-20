import { useEffect, useState } from 'react';
import api from '../lib/api';

/**
 * 🛡️ CONTROL DE CALIDAD DE PROMOVIDOS (solo coordinadores y mandos)
 *
 * Tres vistas para saber si los promovidos son REALES:
 *  - Secciones: ¿hay más promovidos de los que caben en la sección?
 *  - Promotores: semáforo con las señales raras de cada quien (y su fórmula).
 *  - Verificación: confirmar con la propia persona (WhatsApp o llamada).
 * Un semáforo rojo no acusa a nadie: dice "conviene revisar".
 */

const COLOR = {
  rojo: 'bg-red-500/15 text-red-300 border-red-500/40',
  amarillo: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  verde: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  sin_datos: 'bg-slate-700/40 text-slate-400 border-slate-600',
};
const ICONO = { rojo: '🔴', amarillo: '🟡', verde: '🟢', sin_datos: '⚪' };
const NIVEL_SECCION = {
  tope: { t: 'Llena', c: COLOR.rojo }, aviso: { t: 'Muy alta', c: COLOR.amarillo },
  ok: { t: 'Normal', c: COLOR.verde }, sin_dato: { t: 'Sin lista nominal', c: COLOR.sin_datos },
};
const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);

function Chip({ n, texto, color }) {
  return (
    <div className={`rounded-xl border px-3 py-2 text-center ${color}`}>
      <div className="text-xl font-black">{n}</div>
      <div className="text-[10px]">{texto}</div>
    </div>
  );
}

function Secciones() {
  const [d, setD] = useState(null);
  useEffect(() => { api.get('/control-promovidos/secciones').then((r) => setD(r.data)).catch(() => setD({ data: [], resumen: {} })); }, []);
  if (!d) return <p className="text-xs text-slate-500">Cargando...</p>;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        <Chip n={d.resumen.en_tope || 0} texto="llenas (100 %)" color={COLOR.rojo} />
        <Chip n={d.resumen.en_aviso || 0} texto="muy altas (60 %)" color={COLOR.amarillo} />
        <Chip n={d.resumen.secciones || 0} texto="con promovidos" color={COLOR.sin_datos} />
      </div>
      <p className="text-[11px] text-slate-500">
        Compara los promovidos de cada sección con sus electores (lista nominal). No puede haber más promovidos que electores: al llegar al 100 % el sistema ya no deja registrar más.
      </p>
      {d.data.length === 0 && <p className="text-xs text-slate-500">Todavía no hay promovidos con sección.</p>}
      {d.data.map((s) => {
        const n = NIVEL_SECCION[s.nivel];
        return (
          <div key={s.numero} className="bg-slate-900/60 border border-slate-800 rounded-xl p-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-sm font-bold text-white">Sección {s.numero}</div>
                <div className="text-[10px] text-slate-500">{s.municipio} · {s.promotores} promotor(es)</div>
              </div>
              <span className={`text-[10px] font-bold px-2 py-1 rounded-full border ${n.c}`}>{n.t}</span>
            </div>
            <div className="mt-2 h-2 bg-slate-800 rounded-full overflow-hidden">
              <div className={`h-full ${s.nivel === 'tope' ? 'bg-red-500' : s.nivel === 'aviso' ? 'bg-amber-500' : 'bg-emerald-500'}`}
                style={{ width: `${Math.min(100, Math.round((s.porcentaje || 0) * 100))}%` }} />
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              {s.promovidos} promovidos de {s.listaNominal || '—'} electores ({pct(s.porcentaje)})
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Promotores({ onVerificar }) {
  const [d, setD] = useState(null);
  const [abierto, setAbierto] = useState(null);
  useEffect(() => { api.get('/control-promovidos/promotores').then((r) => setD(r.data)).catch(() => setD({ data: [], resumen: {} })); }, []);
  if (!d) return <p className="text-xs text-slate-500">Cargando...</p>;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-4 gap-2">
        <Chip n={d.resumen.rojo || 0} texto="🔴 revisar" color={COLOR.rojo} />
        <Chip n={d.resumen.amarillo || 0} texto="🟡 atención" color={COLOR.amarillo} />
        <Chip n={d.resumen.verde || 0} texto="🟢 normal" color={COLOR.verde} />
        <Chip n={d.resumen.sin_datos || 0} texto="⚪ pocos datos" color={COLOR.sin_datos} />
      </div>
      <p className="text-[11px] text-slate-500">
        El semáforo no acusa a nadie: marca a quién conviene revisar. Toca un promotor para ver por qué y cómo se calculó.
        {d.truncado && ' (Se analizaron los registros más recientes.)'}
      </p>
      {d.data.length === 0 && <p className="text-xs text-slate-500">Todavía no hay promotores con registros.</p>}
      {d.data.map((p) => (
        <div key={p.promotor_id} className={`border rounded-xl p-3 ${COLOR[p.semaforo]}`}>
          <button className="w-full text-left" onClick={() => setAbierto(abierto === p.promotor_id ? null : p.promotor_id)}>
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-bold text-white">{ICONO[p.semaforo]} {p.nombre}</div>
              <div className="text-[11px]">{p.total} registros · {p.dias_activos} día(s)</div>
            </div>
            <div className="text-[11px] mt-0.5">{p.resumen}</div>
          </button>
          {abierto === p.promotor_id && (
            <div className="mt-3 space-y-2">
              {p.indicadores.map((i) => (
                <div key={i.clave} className="bg-slate-950/60 rounded-lg p-2">
                  <div className="text-[11px] font-bold text-white">{ICONO[i.nivel]} {i.nombre}</div>
                  <div className="text-[11px] text-slate-300">{i.detalle}</div>
                  <div className="text-[10px] text-slate-500 mt-0.5">Cómo se calcula: {i.formula}</div>
                </div>
              ))}
              <button onClick={() => onVerificar(p.promotor_id, p.nombre)}
                className="w-full py-2 rounded-lg bg-indigo-600 text-white text-xs font-bold">
                📞 Verificar a sus promovidos
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

const ETIQUETA = { sin_verificar: 'Sin verificar', enviado: 'Enlace enviado', no_contesta: 'No contestó' };

function Verificacion({ filtro, onQuitarFiltro }) {
  const [resumen, setResumen] = useState(null);
  const [lista, setLista] = useState(null);
  const [modo, setModo] = useState('pendientes'); // pendientes | muestra
  const [llamando, setLlamando] = useState(null);
  const [aviso, setAviso] = useState('');

  const cargar = () => {
    api.get('/control-promovidos/verificacion/resumen').then((r) => setResumen(r.data.data)).catch(() => {});
    const ruta = modo === 'muestra'
      ? '/control-promovidos/verificacion/muestra?por_promotor=5'
      : `/control-promovidos/verificacion/cola?limite=100${filtro ? `&promotor_id=${filtro.id}` : ''}`;
    api.get(ruta).then((r) => setLista(r.data.data)).catch(() => setLista([]));
  };
  useEffect(cargar, [modo, filtro?.id]);

  const enviarWhatsApp = async (p) => {
    setAviso('');
    // Se abre la pestaña de inmediato (si no, el celular bloquea la ventana al esperar la respuesta).
    const ventana = window.open('', '_blank');
    try {
      const { data } = await api.post(`/control-promovidos/verificacion/${p.id}/enlace`);
      const enlace = `${window.location.origin}/confirmar-registro/${data.data.token}`;
      const digitos = String(data.data.telefono).replace(/\D/g, '').slice(-10);
      const primer = String(data.data.nombre).trim().split(/\s+/)[0];
      const texto = `Hola ${primer}. Te registraron como simpatizante en nuestra campaña y queremos confirmar que sea cierto. Entra aquí, toma 10 segundos: ${enlace}`;
      const url = `https://wa.me/52${digitos}?text=${encodeURIComponent(texto)}`;
      if (ventana) ventana.location.href = url; else window.location.href = url;
      cargar();
    } catch (e) {
      if (ventana) ventana.close();
      setAviso(e.response?.data?.error || 'No se pudo generar el enlace');
    }
  };

  const registrarLlamada = async (p, resultado) => {
    try {
      await api.post(`/control-promovidos/verificacion/${p.id}/resultado`, { resultado });
      setLlamando(null);
      cargar();
    } catch (e) { setAviso(e.response?.data?.error || 'No se pudo guardar'); }
  };

  return (
    <div className="space-y-3">
      {resumen && (
        <div className="grid grid-cols-4 gap-2">
          <Chip n={resumen.confirmado} texto="confirmaron" color={COLOR.verde} />
          <Chip n={resumen.negado} texto="dicen que NO" color={COLOR.rojo} />
          <Chip n={resumen.enviado + resumen.no_contesta} texto="sin respuesta" color={COLOR.amarillo} />
          <Chip n={resumen.sin_verificar} texto="sin verificar" color={COLOR.sin_datos} />
        </div>
      )}
      <p className="text-[11px] text-slate-500">
        Confirma con la propia persona que sí la registraron. Mándale el enlace por WhatsApp (se abre tu WhatsApp con el mensaje listo) o llámale y anota qué dijo.
        Revisar al menos 1 de cada 10 de cada promotor es la práctica recomendada.
      </p>
      <div className="flex gap-2 flex-wrap">
        <button onClick={() => setModo('pendientes')} className={`px-3 py-1.5 rounded-lg text-xs font-bold ${modo === 'pendientes' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>Pendientes</button>
        <button onClick={() => setModo('muestra')} className={`px-3 py-1.5 rounded-lg text-xs font-bold ${modo === 'muestra' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>🎲 Muestra al azar (5 por promotor)</button>
        {filtro && modo === 'pendientes' && (
          <button onClick={onQuitarFiltro} className="px-3 py-1.5 rounded-lg text-xs font-bold bg-amber-600/30 text-amber-200">Solo de {filtro.nombre} ✕</button>
        )}
      </div>
      {aviso && <div className="bg-red-500/10 border border-red-500/30 text-red-300 text-xs rounded-lg px-3 py-2">{aviso}</div>}
      {!lista && <p className="text-xs text-slate-500">Cargando...</p>}
      {lista && lista.length === 0 && <p className="text-xs text-slate-500">No hay promovidos pendientes de verificar.</p>}
      {(lista || []).map((p) => (
        <div key={p.id} className="bg-slate-900/60 border border-slate-800 rounded-xl p-3 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-sm font-bold text-white">{p.nombre}</div>
              <div className="text-[10px] text-slate-500">Lo registró {p.promotor_nombre}{p.seccion ? ` · sección ${p.seccion}` : ''}</div>
            </div>
            <span className="text-[10px] px-2 py-1 rounded-full bg-slate-800 text-slate-300 whitespace-nowrap">{ETIQUETA[p.verificacion_estado] || 'Sin verificar'}</span>
          </div>
          {llamando === p.id ? (
            <div className="space-y-1.5">
              <div className="text-[11px] text-slate-400">Llama al {p.telefono}. ¿Qué dijo?</div>
              <div className="grid grid-cols-3 gap-1.5">
                <button onClick={() => registrarLlamada(p, 'confirmado')} className="py-2 rounded-lg bg-emerald-600 text-white text-[11px] font-bold">✅ Sí lo registraron</button>
                <button onClick={() => registrarLlamada(p, 'negado')} className="py-2 rounded-lg bg-red-600 text-white text-[11px] font-bold">❌ No</button>
                <button onClick={() => registrarLlamada(p, 'no_contesta')} className="py-2 rounded-lg bg-slate-700 text-white text-[11px] font-bold">📵 No contestó</button>
              </div>
              <button onClick={() => setLlamando(null)} className="text-[10px] text-slate-500">Cancelar</button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => enviarWhatsApp(p)} className="py-2 rounded-lg bg-emerald-700 text-white text-xs font-bold">📲 Mandar por WhatsApp</button>
              <button onClick={() => setLlamando(p.id)} className="py-2 rounded-lg bg-slate-700 text-white text-xs font-bold">📞 Anotar llamada</button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export default function ControlCalidadPromovidos() {
  const [vista, setVista] = useState('secciones');
  const [filtro, setFiltro] = useState(null); // { id, nombre } del promotor a verificar
  const VISTAS = [
    { id: 'secciones', t: '📊 Secciones' },
    { id: 'promotores', t: '🚦 Promotores' },
    { id: 'verificacion', t: '✅ Verificación' },
  ];
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-black text-white">🛡️ Control de calidad de promovidos</h2>
        <p className="text-[11px] text-slate-500">Para que los promovidos que ve el candidato sean reales y no una lista inflada.</p>
      </div>
      <div className="flex gap-2 flex-wrap">
        {VISTAS.map((v) => (
          <button key={v.id} onClick={() => setVista(v.id)}
            className={`px-3 py-2 rounded-lg text-xs font-bold ${vista === v.id ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>{v.t}</button>
        ))}
      </div>
      {vista === 'secciones' && <Secciones />}
      {vista === 'promotores' && <Promotores onVerificar={(id, nombre) => { setFiltro({ id, nombre }); setVista('verificacion'); }} />}
      {vista === 'verificacion' && <Verificacion filtro={filtro} onQuitarFiltro={() => setFiltro(null)} />}
    </div>
  );
}
