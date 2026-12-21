import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import Turnstile, { CAPTCHA_ACTIVO } from '../components/Turnstile';

const API_URL = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}/api` : '/api';
const mxn = (n) => (n == null ? '—' : `$${Math.round(n).toLocaleString('es-MX')}`);

// Respaldo por si no carga la lista de estados del servidor.
const ESTADOS_RESPALDO = ['Aguascalientes', 'Baja California', 'Baja California Sur', 'Campeche', 'Coahuila', 'Colima', 'Chiapas', 'Chihuahua', 'Ciudad de México', 'Durango', 'Guanajuato', 'Guerrero', 'Hidalgo', 'Jalisco', 'México', 'Michoacán', 'Morelos', 'Nayarit', 'Nuevo León', 'Oaxaca', 'Puebla', 'Querétaro', 'Quintana Roo', 'San Luis Potosí', 'Sinaloa', 'Sonora', 'Tabasco', 'Tamaulipas', 'Tlaxcala', 'Veracruz', 'Yucatán', 'Zacatecas']
  .map((nombre, i) => ({ id: i + 1, nombre }));

const TIPOS = [
  { id: 'ayuntamiento', label: '🏛️ Presidente Municipal' },
  { id: 'pres_comunidad', label: '🏠 Presidente de Comunidad' },
  { id: 'dip_local', label: '⚖️ Diputado Local' },
  { id: 'dip_federal', label: '🏢 Diputado Federal' },
  { id: 'senador', label: '🏦 Senador' },
  { id: 'gobernador', label: '🎖️ Gobernador' },
  { id: 'judicial', label: '⚖️ Juez / Magistrado (Judicial)' },
];

const CARACTERISTICAS = {
  basico: ['Mapa Electoral de tu territorio', 'CRM de Promovidos con control de calidad', 'Estructura de equipo', 'Agenda e incidencias', 'Funciona sin internet en campo'],
  premium: ['Todo lo del plan Básico', 'Reportes: estadística, priorización y ficha de sección', 'Marketing: WhatsApp segmentado y reparto entre voluntarios', 'Logística y Día de la Elección completo', 'Centro de mando', 'Jurídico, administración y respaldos', 'Soporte prioritario'],
};

export default function Cotizador() {
  const [paso, setPaso] = useState(1);
  const [tokenCaptcha, setTokenCaptcha] = useState('');
  const [reinicioCaptcha, setReinicioCaptcha] = useState(0);
  const [tipoEleccion, setTipoEleccion] = useState('');
  const [estados, setEstados] = useState(ESTADOS_RESPALDO);
  const [estadoId, setEstadoId] = useState('');
  const [municipios, setMunicipios] = useState([]);
  const [municipioId, setMunicipioId] = useState('');
  const [distritos, setDistritos] = useState([]);
  const [distrito, setDistrito] = useState('');
  const [electores, setElectores] = useState('');
  const [cargoJudicial, setCargoJudicial] = useState('juez');
  const [resultado, setResultado] = useState(null);
  const [planElegido, setPlanElegido] = useState('basico');
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');

  const [nombre, setNombre] = useState('');
  const [telefono, setTelefono] = useState('');
  const [email, setEmail] = useState('');
  const [generando, setGenerando] = useState(false);
  const [listo, setListo] = useState(null);
  const [copiado, setCopiado] = useState(false);

  const esMunicipal = tipoEleccion === 'ayuntamiento' || tipoEleccion === 'pres_comunidad';
  const esDistrital = tipoEleccion === 'dip_local' || tipoEleccion === 'dip_federal';
  const municipioElegido = municipios.find((m) => String(m.id) === String(municipioId));
  const municipioConDato = municipioElegido && municipioElegido.lista_nominal > 0;

  useEffect(() => {
    axios.get(`${API_URL}/publico/territorio/estados`).then((r) => { if (r.data?.data?.length) setEstados(r.data.data); }).catch(() => {});
  }, []);

  // Al elegir estado: cargar sus municipios y distritos (con los electores reales de la base).
  useEffect(() => {
    setMunicipios([]); setMunicipioId(''); setDistritos([]); setDistrito('');
    if (!estadoId) return;
    if (esMunicipal) axios.get(`${API_URL}/publico/territorio/municipios`, { params: { estado_id: estadoId } }).then((r) => setMunicipios(r.data.data || [])).catch(() => {});
    if (esDistrital) axios.get(`${API_URL}/publico/territorio/distritos`, { params: { estado_id: estadoId, tipo: tipoEleccion === 'dip_local' ? 'local' : 'federal' } }).then((r) => setDistritos(r.data.data || [])).catch(() => {});
  }, [estadoId, tipoEleccion]); // eslint-disable-line react-hooks/exhaustive-deps

  const cuerpo = () => ({
    tipo_eleccion: tipoEleccion, estado_id: estadoId ? Number(estadoId) : undefined,
    municipio_id: municipioId ? Number(municipioId) : undefined,
    distrito: distrito ? Number(distrito) : undefined,
    electores_aproximados: !municipioConDato && electores ? Number(electores) : undefined,
    cargo_judicial: cargoJudicial,
  });

  const calcular = async () => {
    setCargando(true); setError('');
    try {
      const { data } = await axios.post(`${API_URL}/publico/cotizar`, cuerpo());
      setResultado(data.data); setPaso(3);
    } catch (e) { setError(e.response?.data?.error || 'No se pudo calcular. Intenta de nuevo.'); }
    setCargando(false);
  };

  const generar = async () => {
    setGenerando(true); setError('');
    try {
      const { data } = await axios.post(`${API_URL}/publico/cotizacion`, { ...cuerpo(), nombre, telefono, email: email || undefined, plan: planElegido }, { headers: { 'x-turnstile-token': tokenCaptcha } });
      setListo(data.data);
    } catch (e) { setError(e.response?.data?.error || 'No se pudo generar tu cotización. Intenta de nuevo.'); setReinicioCaptcha((n) => n + 1); }
    setGenerando(false);
  };

  const copiar = async () => {
    try { await navigator.clipboard.writeText(listo.url_pagina); setCopiado(true); setTimeout(() => setCopiado(false), 2000); } catch { /* si no se puede copiar, queda la liga visible */ }
  };

  const puedeCalcular = estadoId && (!esMunicipal || municipioConDato || electores);
  const cmp = resultado?.comparativo;

  return (
    <div className="min-h-screen bg-gradient-to-br from-indigo-950 via-slate-950 to-purple-950 p-4 flex items-center justify-center">
      <div className="max-w-lg w-full space-y-4">
        <div className="text-center">
          <div className="text-3xl mb-1">🗳️</div>
          <h1 className="text-xl font-black text-white">Cotiza tu campaña con VotoTech</h1>
          <p className="text-xs text-slate-400 mt-1">Suscripción mensual — cancela cuando termine tu campaña</p>
        </div>

        <div className="bg-slate-900/80 border border-slate-700 rounded-2xl p-5 space-y-4">
          {error && <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-xs rounded-lg px-3 py-2">{error}</div>}

          {paso === 1 && (
            <>
              <label className="text-xs font-bold text-slate-400 uppercase">¿Para qué cargo es tu campaña?</label>
              <div className="space-y-1.5">
                {TIPOS.map((t) => (
                  <button key={t.id} onClick={() => { setTipoEleccion(t.id); setPaso(2); }}
                    className="w-full text-left px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-indigo-600/30 border border-slate-700 text-white text-sm font-bold transition-colors">
                    {t.label}
                  </button>
                ))}
              </div>
            </>
          )}

          {paso === 2 && (
            <>
              <label className="text-xs font-bold text-slate-400 uppercase block mb-1">¿En qué estado?</label>
              <select value={estadoId} onChange={(e) => setEstadoId(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white text-sm mb-3">
                <option value="">Elige tu estado...</option>
                {estados.map((e) => <option key={e.id} value={e.id}>{e.nombre}</option>)}
              </select>

              {esMunicipal && estadoId && (
                <>
                  <label className="text-xs font-bold text-slate-400 uppercase block mb-1">¿En qué municipio?</label>
                  {municipios.length > 0 ? (
                    <select value={municipioId} onChange={(e) => setMunicipioId(e.target.value)}
                      className="w-full px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white text-sm mb-2">
                      <option value="">Elige tu municipio...</option>
                      {municipios.map((m) => (
                        <option key={m.id} value={m.id}>{m.nombre}{m.lista_nominal > 0 ? ` — ${m.lista_nominal.toLocaleString('es-MX')} electores` : ''}</option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-[11px] text-slate-500 mb-2">Este estado todavía no está cargado en VotoTech; escribe el número de electores.</p>
                  )}
                  {municipioConDato ? (
                    <p className="text-[11px] text-emerald-400 mb-3">✓ Usamos los {municipioElegido.lista_nominal.toLocaleString('es-MX')} electores registrados de {municipioElegido.nombre}.</p>
                  ) : (
                    <>
                      <label className="text-xs font-bold text-slate-400 uppercase block mb-1">¿Cuántos electores tiene tu municipio? (lista nominal)</label>
                      <input type="number" placeholder="Ej: 28000" value={electores} onChange={(e) => setElectores(e.target.value)}
                        className="w-full px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white text-sm mb-1" />
                      <p className="text-[10px] text-slate-500 mb-3">Es un dato público del INE. Un aproximado también sirve.</p>
                    </>
                  )}
                </>
              )}

              {esDistrital && estadoId && distritos.length > 0 && (
                <>
                  <label className="text-xs font-bold text-slate-400 uppercase block mb-1">¿Qué distrito? (opcional)</label>
                  <select value={distrito} onChange={(e) => setDistrito(e.target.value)}
                    className="w-full px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white text-sm mb-3">
                    <option value="">Aún no sé / varios</option>
                    {distritos.map((d) => <option key={d.numero} value={d.numero}>Distrito {d.numero}{d.lista_nominal > 0 ? ` — ${d.lista_nominal.toLocaleString('es-MX')} electores` : ''}</option>)}
                  </select>
                </>
              )}

              {tipoEleccion === 'judicial' && (
                <>
                  <label className="text-xs font-bold text-slate-400 uppercase block mb-1">¿A qué cargo aspiras?</label>
                  <div className="flex gap-1.5 mb-3">
                    {[['juez', 'Juez'], ['magistrado', 'Magistrado'], ['ministro', 'Ministro/Nacional']].map(([id, label]) => (
                      <button key={id} onClick={() => setCargoJudicial(id)}
                        className={`flex-1 py-2 rounded-lg text-[11px] font-bold ${cargoJudicial === id ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                </>
              )}

              <div className="flex gap-2 pt-2">
                <button onClick={() => { setPaso(1); setError(''); }} className="flex-1 py-2.5 rounded-xl bg-slate-800 text-slate-300 font-bold text-sm">← Atrás</button>
                <button onClick={calcular} disabled={cargando || !puedeCalcular}
                  className="flex-[2] py-2.5 rounded-xl bg-indigo-600 text-white font-bold text-sm disabled:opacity-40">
                  {cargando ? '⏳...' : 'Ver mis planes →'}
                </button>
              </div>
            </>
          )}

          {paso === 3 && resultado && !listo && (
            <>
              <div className="text-center">
                <div className="text-sm font-black text-white">{resultado.territorio || 'Tu territorio'}</div>
                {resultado.electores > 0 && <div className="text-[11px] text-slate-400">{resultado.electores.toLocaleString('es-MX')} electores · {resultado.fuente === 'base_de_datos' ? 'dato cargado en VotoTech' : 'dato que escribiste'}</div>}
              </div>
              <p className="text-[11px] text-slate-400 bg-slate-800/60 rounded-lg p-3 text-center">{resultado.nota}</p>

              <div className="grid grid-cols-2 gap-2">
                {[['basico', 'Básico', resultado.basico, 'border-indigo-500 bg-indigo-500/10'], ['premium', '⭐ Premium', resultado.premium, 'border-purple-500 bg-purple-500/10']].map(([id, titulo, precio, clase]) => (
                  <button key={id} onClick={() => setPlanElegido(id)}
                    className={`rounded-xl p-3 border-2 text-left ${planElegido === id ? clase : 'border-slate-700 bg-slate-800/40'}`}>
                    <div className="text-[10px] font-bold text-slate-400 uppercase">{titulo}</div>
                    <div className="text-xl font-black text-white">{mxn(precio)}</div>
                    <div className="text-[9px] text-slate-500">al mes</div>
                  </button>
                ))}
              </div>

              {cmp && cmp.municipios_con_dato > 0 && (
                <div className="bg-indigo-500/10 border border-indigo-500/30 rounded-xl p-3 text-[11px] text-slate-300 space-y-1">
                  <div className="font-bold text-indigo-300">Todo el estado o cada municipio por separado</div>
                  <div>Plan estatal: {mxn(cmp.estatal_basico)} (Básico) · {mxn(cmp.estatal_premium)} (Premium)</div>
                  <div>Suma de {cmp.municipios_con_dato} municipios: {mxn(cmp.suma_basico)} (Básico) · {mxn(cmp.suma_premium)} (Premium)</div>
                  <div className="font-bold text-emerald-400">
                    {cmp.completo
                      ? `En Básico conviene ${cmp.mas_conveniente_basico === 'estatal' ? 'el plan estatal' : 'contratar por municipio'}: diferencia de ${mxn(Math.abs(cmp.diferencia_basico))} al mes.`
                      : `Comparativo parcial: faltan ${cmp.municipios_sin_dato} de ${cmp.municipios_total} municipios por confirmar.`}
                  </div>
                </div>
              )}

              <div className="bg-slate-800/40 rounded-xl p-3 space-y-1">
                {CARACTERISTICAS[planElegido].map((c) => (
                  <div key={c} className="text-[11px] text-slate-300 flex items-start gap-1.5"><span className="text-emerald-400">✓</span> {c}</div>
                ))}
              </div>

              {resultado.falta_electores ? (
                <button onClick={() => setPaso(2)} className="w-full py-3 rounded-xl bg-slate-700 text-white font-bold text-sm">← Falta el número de electores</button>
              ) : (
                <>
                  <p className="text-xs text-slate-300 text-center pt-1">Te armamos tu cotización en PDF con una liga para compartirla.</p>
                  <input placeholder="Tu nombre completo" value={nombre} onChange={(e) => setNombre(e.target.value)}
                    className="w-full px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white text-sm" />
                  <input placeholder="Tu WhatsApp (10 dígitos)" type="tel" value={telefono} onChange={(e) => setTelefono(e.target.value)}
                    className="w-full px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white text-sm" />
                  <input placeholder="Correo (para mandártela también ahí)" type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white text-sm" />
                  <Turnstile onToken={setTokenCaptcha} reinicio={reinicioCaptcha} />
                  <button onClick={generar} disabled={generando || !nombre || !telefono || (CAPTCHA_ACTIVO && !tokenCaptcha)}
                    className="w-full py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 text-white font-black text-sm disabled:opacity-40">
                    {generando ? '⏳ Generando...' : `📄 Generar mi cotización ${planElegido === 'basico' ? 'Básico' : 'Premium'}`}
                  </button>
                  <p className="text-[10px] text-slate-500 text-center">Al generarla, aceptas que te contactemos por WhatsApp. <Link to="/aviso-privacidad" className="underline">Aviso de privacidad</Link></p>
                </>
              )}
            </>
          )}

          {listo && (
            <div className="text-center py-2 space-y-3">
              <div className="text-4xl">🎉</div>
              <h2 className="text-lg font-black text-white">¡Listo, {nombre.split(' ')[0]}! Tu cotización está lista</h2>
              {listo.correo_enviado && <p className="text-xs text-emerald-400">También te la mandamos a tu correo.</p>}
              <a href={listo.url_pdf} target="_blank" rel="noreferrer" className="block w-full py-3 rounded-xl bg-indigo-600 text-white font-black text-sm">📄 Descargar PDF</a>
              <Link to={listo.url_pagina.replace(/^https?:\/\/[^/]+/, '')} className="block w-full py-2.5 rounded-xl bg-slate-800 text-slate-200 font-bold text-sm">Ver mi cotización en línea</Link>
              <div className="flex gap-2">
                <a href={listo.whatsapp_url} target="_blank" rel="noreferrer" className="flex-1 py-2.5 rounded-xl bg-emerald-700 text-white font-bold text-xs">📲 Compartir por WhatsApp</a>
                <button onClick={copiar} className="flex-1 py-2.5 rounded-xl bg-slate-800 text-slate-200 font-bold text-xs">{copiado ? '✓ Copiada' : '🔗 Copiar liga'}</button>
              </div>
              <p className="text-[10px] text-slate-500">La liga y el PDF funcionan por {15} días. Te contactaremos por WhatsApp.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
