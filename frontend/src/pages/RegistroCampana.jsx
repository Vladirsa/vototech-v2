import { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import api from '../lib/api';
import Ayuda from '../components/Ayuda';
import Turnstile, { CAPTCHA_ACTIVO } from '../components/Turnstile';

const PARTIDOS_MEXICO = [
  { id: 'morena', label: 'MORENA' },
  { id: 'pan', label: 'PAN' },
  { id: 'pri', label: 'PRI' },
  { id: 'prd', label: 'PRD' },
  { id: 'mc', label: 'Movimiento Ciudadano' },
  { id: 'pvem', label: 'Verde (PVEM)' },
  { id: 'pt', label: 'PT' },
  { id: 'pac', label: 'PAC' },
  { id: 'rsp', label: 'RSP' },
  { id: 'panalt', label: 'Panal' },
  { id: 'fxm', label: 'Fuerza por México' },
  { id: 'independiente', label: 'Independiente / sin partido' },
];

const TIPOS_ELECCION = [
  { id: 'ayuntamiento', label: '🏛️ Presidente Municipal', desc: 'Un municipio completo' },
  { id: 'pres_comunidad', label: '🏠 Presidente de Comunidad', desc: 'Una localidad/sección' },
  { id: 'dip_local', label: '⚖️ Diputado Local', desc: 'Un distrito local' },
  { id: 'dip_federal', label: '🏢 Diputado Federal', desc: 'Un distrito federal' },
  { id: 'senador', label: '🏦 Senador', desc: 'Todo el estado (fórmula de mayoría)' },
  { id: 'gobernador', label: '🎖️ Gobernador', desc: 'Todo el estado' },
  // 🆕 Elección judicial (jueces, magistrados) — reforma judicial
  // 2024-2025. Reglas MUY distintas: sin partido, sin publicidad
  // pagada, campañas cortas (~60 días), solo redes orgánicas y
  // recorridos — coincide justo con el modo de Marketing que ya
  // tiene VotoTech (enlaces de WhatsApp, nunca anuncios pagados).
  { id: 'judicial', label: '⚖️ Juez / Magistrado (Judicial)', desc: 'Sin partido — solo campaña orgánica, por ley' },
];

export default function RegistroCampana() {
  const [paso, setPaso] = useState(1);
  const [tokenCaptcha, setTokenCaptcha] = useState('');
  const [reinicioCaptcha, setReinicioCaptcha] = useState(0);
  const [form, setForm] = useState({
    nombre_candidato: '', email: '', password: '', partido: 'morena', coalicion: [],
    tipo_eleccion: '', estado_id: 29, subdominio: '', codigo_acceso: '',
    territorio_tipo: '', territorio_id: '', acepta_terminos: false, nombre_firma: '',
    // Jornada de 2027 (6 de junio). Sin esta fecha no funciona el bloqueo de veda.
    fecha_eleccion: new Date() < new Date('2027-06-07') ? '2027-06-06' : '',
  });
  const [municipios, setMunicipios] = useState([]);
  // 🆕 Antes el estado siempre era Tlaxcala (29), fijo — sin forma de
  // elegir otro. Ahora se cargan los 32 estados desde el backend
  // (público, no requiere estar registrado) y el candidato elige el
  // suyo en el paso 3, antes de elegir municipio/distrito.
  const [estados, setEstados] = useState([]);
  const [error, setError] = useState('');
  const [cargando, setCargando] = useState(false);
  const [exito, setExito] = useState(null);
  const navigate = useNavigate();

  useEffect(() => {
    api.get('/geo/estados').then((r) => setEstados(r.data.data)).catch(() => {});
  }, []);

  // 🆕 Los municipios ahora se piden del estado que el candidato elija
  // (form.estado_id), no siempre de Tlaxcala — y si cambia de estado
  // después de haber elegido un municipio, ese municipio se borra para
  // no dejar seleccionado por accidente uno que ya no aplica.
  useEffect(() => {
    api.get(`/geo/municipios/${form.estado_id}`).then((r) => setMunicipios(r.data.data)).catch(() => {});
  }, [form.estado_id]);

  const actualizar = (campo, valor) => setForm((f) => ({ ...f, [campo]: valor }));

  const generarSubdominioSugerido = (nombre) => {
    return nombre.toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // quitar acentos
      .replace(/[^a-z0-9\s]/g, '')
      .trim().split(/\s+/).slice(0, 2).join('');
  };

  const enviar = async () => {
    setError('');
    setCargando(true);
    try {
      const { data } = await api.post('/auth/registrar-campana', {
        ...form,
        territorio_id: form.territorio_id ? parseInt(form.territorio_id) : undefined,
      }, { headers: { 'x-turnstile-token': tokenCaptcha } });
      if (data.ok) setExito(data);
    } catch (err) {
      setError(err.response?.data?.error || 'Error al crear la campaña');
      setReinicioCaptcha((n) => n + 1);
    }
    setCargando(false);
  };

  if (exito) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-950 via-amber-950 to-slate-950 p-4">
        <div className="max-w-md text-center">
          <div className="text-6xl mb-4">⏳</div>
          <h1 className="text-2xl font-black text-white mb-2">Registro recibido</h1>
          <p className="text-slate-400 text-sm mb-6">{exito.mensaje}</p>
          {exito.folio_firma && (
            <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3 mb-6">
              <p className="text-[10px] text-emerald-300 font-bold">✅ Contrato firmado electrónicamente</p>
              <p className="text-[10px] text-slate-400 mt-1">Folio de firma: <span className="font-mono text-emerald-400">{exito.folio_firma}</span></p>
              <p className="text-[9px] text-slate-500 mt-1">Guarda este folio — puedes descargar tu contrato completo con esta evidencia desde tu panel una vez que tu cuenta sea aprobada.</p>
            </div>
          )}
          <button
            onClick={() => navigate('/login')}
            className="px-6 py-3 rounded-xl bg-gradient-to-r from-amber-600 to-orange-600 text-white font-bold text-sm"
          >
            Ir a Iniciar Sesión →
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-950 p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-6">
          <div className="text-4xl mb-2">🗳️</div>
          <h1 className="text-xl font-black text-white">Registra tu Campaña</h1>
          <div className="flex items-center justify-center gap-1.5 mt-3">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className={`h-1.5 w-10 rounded-full transition ${n <= paso ? 'bg-indigo-500' : 'bg-slate-800'}`} />
            ))}
          </div>
        </div>

        <div className="bg-slate-900/60 backdrop-blur border border-slate-800 rounded-2xl p-6">
          {error && (
            <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-xs rounded-lg px-3 py-2 mb-4">
              ⚠️ {error}
            </div>
          )}

          {paso === 1 && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">Nombre completo del candidato</label>
                <input
                  value={form.nombre_candidato}
                  onChange={(e) => {
                    actualizar('nombre_candidato', e.target.value);
                    if (!form.subdominio) actualizar('subdominio', generarSubdominioSugerido(e.target.value));
                  }}
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-800/80 border border-slate-700 text-white text-sm focus:outline-none focus:border-indigo-500"
                  placeholder="Ej: Andrea Arenas Pozos"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">Partido con el que contiendes</label>
                {form.tipo_eleccion === 'judicial' ? (
                  <div className="px-4 py-2.5 rounded-xl bg-slate-800/40 border border-slate-700 text-slate-400 text-sm">
                    🔒 Sin partido — por ley, los candidatos judiciales no pueden tener uno
                  </div>
                ) : (
                  <select value={form.partido}
                    onChange={(e) => { actualizar('partido', e.target.value); actualizar('coalicion', form.coalicion.filter((x) => x !== e.target.value)); }}
                    className="w-full px-4 py-2.5 rounded-xl bg-slate-800/80 border border-slate-700 text-white text-sm focus:outline-none focus:border-indigo-500">
                    {PARTIDOS_MEXICO.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                )}
              </div>
              {/* 🆕 Coalición o candidatura común — el partido de arriba es el
                  principal; aquí se marcan los que van con él. Los votos de
                  todos cuentan para el candidato (así los suma la autoridad
                  electoral), y el sistema los suma en sus cálculos. */}
              {form.tipo_eleccion !== 'judicial' && form.partido !== 'independiente' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1">¿Vas en coalición o candidatura común? <span className="font-normal text-slate-500">(opcional)</span></label>
                  <p className="text-[11px] text-slate-500 mb-2">Marca a los partidos que también te postulan. Sus votos cuentan para ti. Lo puedes cambiar después en Configuración.</p>
                  <div className="flex flex-wrap gap-2">
                    {PARTIDOS_MEXICO.filter((p) => p.id !== form.partido && p.id !== 'independiente').map((p) => {
                      const marcado = form.coalicion.includes(p.id);
                      return (
                        <button key={p.id} type="button" aria-pressed={marcado}
                          onClick={() => actualizar('coalicion', marcado ? form.coalicion.filter((x) => x !== p.id) : [...form.coalicion, p.id])}
                          className={`px-3 py-2 rounded-lg text-xs font-bold border ${marcado ? 'bg-indigo-600 border-indigo-500 text-white' : 'bg-slate-800/80 border-slate-700 text-slate-400'}`}>
                          {marcado ? '✓ ' : ''}{p.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">Correo (será tu usuario)</label>
                <input type="email" value={form.email} onChange={(e) => actualizar('email', e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-800/80 border border-slate-700 text-white text-sm focus:outline-none focus:border-indigo-500" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">Contraseña (mínimo 8 caracteres)</label>
                <input type="password" value={form.password} onChange={(e) => actualizar('password', e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-800/80 border border-slate-700 text-white text-sm focus:outline-none focus:border-indigo-500" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">Código de acceso</label>
                <input value={form.codigo_acceso} onChange={(e) => actualizar('codigo_acceso', e.target.value.toUpperCase())}
                  placeholder="ACC-XXXXXXXX"
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-800/80 border border-amber-700/50 text-white text-sm font-mono focus:outline-none focus:border-amber-500" />
                <p className="text-[10px] text-slate-500 mt-1">¿No tienes uno? Contacta a VotoTech para obtenerlo.</p>
              </div>
              <button onClick={() => setPaso(2)} disabled={!form.nombre_candidato || !form.email || form.password.length < 8 || !form.codigo_acceso}
                className="w-full py-3 rounded-xl bg-indigo-600 text-white font-bold text-sm disabled:opacity-40">
                Siguiente →
              </button>
            </div>
          )}

          {paso === 2 && (
            <div className="space-y-4">
              <label className="block text-xs font-semibold text-slate-400 mb-1">¿Para qué cargo compites?</label>
              <div className="space-y-2">
                {TIPOS_ELECCION.map((t) => (
                  <button key={t.id} onClick={() => {
                    actualizar('tipo_eleccion', t.id);
                    const tt = t.id === 'dip_local' ? 'distrito_local' : t.id === 'dip_federal' ? 'distrito_federal'
                      : (t.id === 'gobernador' || t.id === 'senador' || t.id === 'judicial') ? 'estatal' : 'municipio';
                    actualizar('territorio_tipo', tt);
                    actualizar('territorio_id', '');
                    // 🆕 Por ley, los candidatos judiciales no pueden
                    // tener partido — se ajusta solo, sin depender de
                    // que alguien se acuerde de elegir "independiente"
                    // a mano en el paso siguiente.
                    if (t.id === 'judicial') actualizar('partido', 'independiente');
                  }}
                    className={`w-full text-left px-4 py-3 rounded-xl border transition ${
                      form.tipo_eleccion === t.id ? 'bg-indigo-500/20 border-indigo-500' : 'bg-slate-800/50 border-slate-700'
                    }`}>
                    <div className="text-sm font-bold text-white">{t.label}</div>
                    <div className="text-[10px] text-slate-400">{t.desc}</div>
                  </button>
                ))}
              </div>
              <div className="flex gap-2 pt-2">
                <button onClick={() => setPaso(1)} className="flex-1 py-3 rounded-xl bg-slate-800 text-slate-300 font-bold text-sm">← Atrás</button>
                <button onClick={() => setPaso(3)} disabled={!form.tipo_eleccion}
                  className="flex-[2] py-3 rounded-xl bg-indigo-600 text-white font-bold text-sm disabled:opacity-40">Siguiente →</button>
              </div>
            </div>
          )}

          {paso === 3 && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">¿En qué estado compites?</label>
                <select value={form.estado_id} onChange={(e) => {
                  actualizar('estado_id', parseInt(e.target.value));
                  actualizar('territorio_id', ''); // se borra: un municipio/distrito del estado anterior ya no aplica
                }}
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-800/80 border border-slate-700 text-white text-sm">
                  {estados.map((e) => <option key={e.id} value={e.id}>{e.nombre}</option>)}
                </select>
              </div>

              <label className="block text-xs font-semibold text-slate-400 mb-1">
                {form.territorio_tipo === 'estatal' ? 'Tu territorio' : form.territorio_tipo === 'municipio' ? '¿Cuál es tu municipio?' : '¿Cuál es tu distrito?'}
              </label>

              {form.territorio_tipo === 'estatal' ? (
                <div className="px-4 py-3 rounded-xl bg-slate-800/50 border border-slate-700 text-slate-300 text-sm">
                  🗺️ Todo el estado de {estados.find((e) => e.id === form.estado_id)?.nombre || 'tu estado'} — no necesitas elegir nada más aquí.
                </div>
              ) : form.territorio_tipo === 'municipio' ? (
                <select value={form.territorio_id} onChange={(e) => actualizar('territorio_id', e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-800/80 border border-slate-700 text-white text-sm">
                  <option value="">Selecciona tu municipio...</option>
                  {municipios.map((m) => <option key={m.clave_ine} value={m.clave_ine}>{m.nombre}</option>)}
                </select>
              ) : (
                <select value={form.territorio_id} onChange={(e) => actualizar('territorio_id', e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-800/80 border border-slate-700 text-white text-sm">
                  <option value="">Selecciona tu distrito...</option>
                  {Array.from({ length: form.territorio_tipo === 'distrito_federal' ? 3 : 19 }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>{form.territorio_tipo === 'distrito_federal' ? 'Distrito Federal' : 'Distrito Local'} {n}</option>
                  ))}
                </select>
              )}
              <p className="text-[10px] text-slate-500">Esto define qué secciones y datos verás en tu mapa — se puede ajustar después si hace falta.</p>

              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">Fecha de tu elección</label>
                <input type="date" value={form.fecha_eleccion} onChange={(e) => actualizar('fecha_eleccion', e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-800/80 border border-slate-700 text-white text-sm" />
                <p className="text-[10px] text-slate-500 mt-1">Con ella el sistema bloquea los envíos en veda. Cámbiala solo si tu elección es otro día.</p>
              </div>

              <div className="flex gap-2 pt-2">
                <button onClick={() => setPaso(2)} className="flex-1 py-3 rounded-xl bg-slate-800 text-slate-300 font-bold text-sm">← Atrás</button>
                <button onClick={() => setPaso(4)} disabled={(form.territorio_tipo !== 'estatal' && !form.territorio_id) || !form.fecha_eleccion}
                  className="flex-[2] py-3 rounded-xl bg-indigo-600 text-white font-bold text-sm disabled:opacity-40">Siguiente →</button>
              </div>
            </div>
          )}

          {paso === 4 && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1.5">Tu subdominio (dirección web)
                  <Ayuda texto="Es la palabra que usarás para entrar a tu sistema, por ejemplo si pones 'andrea2027' tu equipo entrará escribiendo eso al iniciar sesión. Elige algo corto y fácil de recordar para tu equipo." posicion="abajo" />
                </label>
                <div className="flex items-center rounded-xl bg-slate-800/80 border border-slate-700 overflow-hidden">
                  <input value={form.subdominio}
                    onChange={(e) => actualizar('subdominio', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                    className="flex-1 px-4 py-2.5 bg-transparent text-white text-sm focus:outline-none" placeholder="andrea" />
                  <span className="px-3 text-xs text-slate-500 font-mono">.vototech.mx</span>
                </div>
                <p className="text-[10px] text-slate-500 mt-1.5">Podrás conectar tu propio dominio después</p>
              </div>

              {/* 🆕 Firma electrónica real del Contrato de Prestación de
                  Servicios — antes solo era un checkbox de "acepto". */}
              <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 space-y-2">
                <p className="text-[10px] text-amber-300 leading-relaxed">
                  Este sistema está hecho con el fin de ayudar a la organización interna de tu campaña. La información capturada es utilizada con fines estadísticos y de organización territorial, conforme a los Términos y Condiciones y el Aviso de Privacidad.
                </p>
                <label className="flex items-start gap-2 text-[11px] text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={form.acepta_terminos} onChange={(e) => actualizar('acepta_terminos', e.target.checked)}
                    className="mt-0.5" />
                  <span>
                    He leído y acepto el{' '}
                    <a href="/contrato" target="_blank" rel="noreferrer" className="text-indigo-400 underline">Contrato de Prestación de Servicios</a>
                    {', los '}
                    <a href="/terminos" target="_blank" rel="noreferrer" className="text-indigo-400 underline">Términos y Condiciones</a>
                    {' y el '}
                    <a href="/aviso-privacidad" target="_blank" rel="noreferrer" className="text-indigo-400 underline">Aviso de Privacidad Integral</a>
                  </span>
                </label>
                {form.acepta_terminos && (
                  <div className="pt-1 space-y-1.5 border-t border-amber-500/20">
                    <label className="block text-[10px] font-semibold text-amber-300">
                      Escribe tu nombre completo para firmar electrónicamente el contrato:
                    </label>
                    <input value={form.nombre_firma} onChange={(e) => actualizar('nombre_firma', e.target.value)}
                      placeholder="Tu nombre completo, tal como lo escribirías al firmar"
                      className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-amber-500/40 text-white text-sm" />
                    <p className="text-[9px] text-slate-500">
                      Al escribir tu nombre y continuar, generas una firma electrónica simple con validez para este contrato (Art. 89-114 Código de Comercio). Se registra fecha, hora e IP como evidencia — no es la e.firma del SAT.
                    </p>
                  </div>
                )}
              </div>

              <Turnstile onToken={setTokenCaptcha} reinicio={reinicioCaptcha} />
              <div className="flex gap-2 pt-2">
                <button onClick={() => setPaso(3)} className="flex-1 py-3 rounded-xl bg-slate-800 text-slate-300 font-bold text-sm">← Atrás</button>
                <button onClick={enviar} disabled={cargando || (CAPTCHA_ACTIVO && !tokenCaptcha) || form.subdominio.length < 3 || !form.acepta_terminos || form.nombre_firma.trim().length < 3}
                  className="flex-[2] py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 text-white font-bold text-sm disabled:opacity-40">
                  {cargando ? '⏳ Creando...' : '🚀 Crear mi campaña'}
                </button>
              </div>
            </div>
          )}
        </div>

        <p className="text-center text-xs text-slate-500 mt-4">
          ¿Ya tienes cuenta? <Link to="/login" className="text-indigo-400">Inicia sesión</Link>
        </p>
      </div>
    </div>
  );
}
