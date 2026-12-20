import { useEffect, useState, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/authStore';
import api, { descargarArchivo } from '../lib/api';
import { guardarEnColaOffline } from '../lib/colaOffline';
import BuscadorCalle from '../components/BuscadorCalle';
import InsigniaPartido from '../components/InsigniaPartido';
import Papa from 'papaparse';
// XLSX (SheetJS) se importa DINÁMICAMENTE dentro de leerArchivo() —
// es una librería pesada que solo hace falta si alguien de verdad
// sube un archivo .xlsx/.xls, no en cada visita a Promovidos.
import AnaliticaPromovidos from '../components/AnaliticaPromovidos';
import TableroPromovidos from '../components/TableroPromovidos';
import PanelEncuestas from '../components/PanelEncuestas';
import PanelSeguimientoPersuadibles from '../components/PanelSeguimientoPersuadibles';

// 🆕 Ya no se usa "clasificación" (Base/Persuadible/Adversario) — un
// solo campo real: ¿va a votar por nosotros, sí o no?
const VA_A_VOTAR_ESTILO = {
  true:  { color: 'text-emerald-400', bg: 'bg-emerald-500/10', label: '✅ Sí va' },
  false: { color: 'text-slate-400', bg: 'bg-slate-500/10', label: '❌ No va' },
  null:  { color: 'text-slate-500', bg: 'bg-slate-900/40', label: '❔ Sin definir' },
};

/**
 * 🆕 Comprime la foto DIRECTO EN EL CELULAR antes de subirla —
 * las fotos de cámara pesan 8-20MB, y subir eso por datos móviles
 * puede tardar tanto que la petición se cae por tiempo antes de
 * llegar siquiera al servidor. Esto la reduce a ~200-400KB en el
 * propio navegador, sin depender de ninguna librería nueva (usa el
 * Canvas del navegador, ya viene incluido).
 */
function comprimirImagenEnNavegador(archivo, maxDimension = 1600, calidad = 0.85) {
  return new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > height && width > maxDimension) {
          height = Math.round((height * maxDimension) / width);
          width = maxDimension;
        } else if (height >= width && height > maxDimension) {
          width = Math.round((width * maxDimension) / height);
          height = maxDimension;
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob(
          (blob) => (blob ? resolve(new File([blob], 'credencial.jpg', { type: 'image/jpeg' })) : reject(new Error('No se pudo comprimir la imagen'))),
          'image/jpeg',
          calidad
        );
      };
      img.onerror = () => reject(new Error('No se pudo leer la imagen — intenta con otra foto'));
      img.src = e.target.result;
    };
    lector.onerror = () => reject(new Error('No se pudo abrir el archivo'));
    lector.readAsDataURL(archivo);
  });
}

export function ModalAgregar({ onCerrar, onGuardado, seccionInicial }) {
  const [form, setForm] = useState({
    nombre: '', telefono: '', seccion_numero: seccionInicial || '', partido: '', calle: '', lat: null, lng: null,
    comprometido: null, consentimiento: false,
    necesidad_principal: '', situacion_grave: '', genero: '', rango_edad: '',
  });
  // 🆕 SIMPLIFICADO — antes el formulario mostraba TODOS los campos
  // de un jalón (9+ cosas por llenar) y eso hacía lento capturar en
  // la calle. Ahora solo se ven los campos esenciales para registrar
  // rápido a alguien: nombre, teléfono, sección y si va a votar. Todo
  // lo demás (dirección exacta, partido, género/edad, encuesta) queda
  // oculto detrás de un botón "➕ Más detalles" — sigue estando ahí
  // para quien quiera capturarlo completo, solo que ya no estorba.
  const [masDetalles, setMasDetalles] = useState(false);
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  // 🛡️ Si la sección ya tiene tantos promovidos como electores, solo un mando puede registrar de todos modos.
  const [puedeForzarTope, setPuedeForzarTope] = useState(false);
  // 🆕 Info derivada de la sección (municipio, distritos) — se llena
  // sola al escribir el número, sin que la persona tenga que saberla.
  const [infoSeccion, setInfoSeccion] = useState(null);
  useEffect(() => {
    const numero = parseInt(form.seccion_numero);
    if (!numero || isNaN(numero)) { setInfoSeccion(null); return; }
    const temporizador = setTimeout(() => {
      api.get(`/secciones/${numero}/info`).then((r) => setInfoSeccion(r.data.data)).catch(() => setInfoSeccion(null));
    }, 400);
    return () => clearTimeout(temporizador);
  }, [form.seccion_numero]);
  // 🆕 Lectura de credencial INE con IA — solo extrae texto, la foto
  // nunca se guarda (ver ia.js: /leer-credencial usa memoria, no storage).
  const [leyendoCredencial, setLeyendoCredencial] = useState(false);
  const [avisoCredencial, setAvisoCredencial] = useState(null);
  const inputCredencial = useRef(null);
  // 🆕 El botón de leer credencial solo aparece si la campaña encendió
  // esa función en Administración → Configuración (apagada por defecto).
  const [lecturaIA, setLecturaIA] = useState(false);
  useEffect(() => {
    api.get('/auth/privacidad-credencial').then((r) => setLecturaIA(r.data?.data?.lectura_credencial_ia === true)).catch(() => setLecturaIA(false));
  }, []);

  const actualizar = (campo, valor) => setForm((f) => ({ ...f, [campo]: valor }));

  const leerCredencialConIA = async (archivo) => {
    if (!archivo) return;
    setLeyendoCredencial(true);
    setAvisoCredencial(null);
    try {
      const archivoComprimido = await comprimirImagenEnNavegador(archivo);
      const formData = new FormData();
      formData.append('foto', archivoComprimido);
      const { data } = await api.post('/ia/leer-credencial', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
      // SOLO se sugiere — el promotor revisa y corrige antes de guardar,
      // exactamente igual que si lo hubiera tecleado él mismo.
      // 🆕 Se arma el domicilio completo uniendo calle+número y colonia
      // por separado (la credencial los imprime en líneas distintas,
      // y antes se perdía la colonia al pedirlo todo junto).
      const domicilioCompleto = [data.data.calle_numero, data.data.colonia ? `Col. ${data.data.colonia}` : null]
        .filter(Boolean).join(', ');
      setForm((f) => ({
        ...f,
        nombre: data.data.nombre_completo || f.nombre,
        seccion_numero: data.data.seccion || f.seccion_numero,
        calle: domicilioCompleto || f.calle,
      }));
      setAvisoCredencial({
        confianza: data.data.confianza,
        advertencia: data.data.advertencia,
        distrito_federal: data.data.distrito_federal,
        distrito_local: data.data.distrito_local,
        municipio: data.data.municipio,
        colonia: data.data.colonia,
        codigo_postal: data.data.codigo_postal,
      });
    } catch (e) {
      setAvisoCredencial({ confianza: 'baja', advertencia: e.response?.data?.error || 'No se pudo leer la credencial, captúralo a mano.' });
    }
    setLeyendoCredencial(false);
    if (inputCredencial.current) inputCredencial.current.value = '';
  };

  const guardar = async (forzarTope = false) => {
    if (!form.consentimiento) { setError('Se requiere el consentimiento del ciudadano (LFPDPPP)'); return; }
    setGuardando(true);
    const datos = {
      ...form,
      seccion_numero: form.seccion_numero ? parseInt(form.seccion_numero) : undefined,
      // 🆕 lat/lng arrancan en null cuando no se ha elegido una
      // dirección real todavía — el backend espera un número o que
      // el campo ni siquiera venga, nunca "null" explícito (por
      // eso salía "Expected number, received null").
      lat: form.lat ?? undefined,
      lng: form.lng ?? undefined,
      encuesta: form.necesidad_principal ? { necesidad_principal: form.necesidad_principal } : undefined,
      forzar_tope: forzarTope === true ? true : undefined,
    };
    try {
      const { data } = await api.post('/promovidos', datos);
      // 🆕 Si la dirección buscada cae geográficamente en otra
      // sección distinta a la que se escribió, se avisa — no bloquea
      // el guardado, pero conviene revisarlo.
      if (data.alerta_seccion_no_coincide) alert(data.alerta_seccion_no_coincide);
      // 🛡️ Aviso de tope: la sección ya va por arriba del 60 % de sus electores.
      if (data.aviso_tope_seccion) alert(data.aviso_tope_seccion);
      onGuardado();
    } catch (err) {
      if (!err.response) {
        // 🆕 LA PIEZA QUE FALTABA — igual que ya protege a Día D e
        // Incidencias: sin señal real (no un error del servidor),
        // el promovido se guarda en el celular y se manda solo en
        // cuanto regrese la conexión, en vez de perderse.
        await guardarEnColaOffline('promovido', '/promovidos', datos);
        setError('');
        alert('📡 Sin señal — este promovido se guardó en tu celular y se enviará automáticamente en cuanto haya conexión.');
        onGuardado();
      } else {
        setPuedeForzarTope(err.response?.data?.tope_seccion === true && err.response?.data?.puede_forzar === true);
        setError(err.response?.data?.error || 'Error al guardar');
      }
    }
    setGuardando(false);
  };

  return (
    <div className="fixed inset-0 bg-black/70 flex items-end md:items-center justify-center z-50 p-0 md:p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-t-2xl md:rounded-2xl w-full max-w-md p-5 space-y-3 max-h-[90vh] overflow-y-auto">
        <h2 className="text-lg font-black text-white">🤝 Nuevo Promovido</h2>
        {error && <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-xs rounded-lg px-3 py-2">{error}</div>}
        {puedeForzarTope && (
          <button onClick={() => guardar(true)} disabled={guardando}
            className="w-full py-2 rounded-lg bg-amber-600 text-white text-xs font-bold disabled:opacity-50">
            Registrar de todos modos (queda en la bitácora)
          </button>
        )}

        {/* 🆕 Lectura de credencial INE — llena nombre, sección y
            domicilio de un jalón. La foto nunca se guarda, solo el
            texto que se lee de ella.
            🆕 Rediseñado para que se vea como un botón real — antes
            era texto con un fondo sutil, y la gente no se daba cuenta
            de que ahí se podía tocar. */}
        {lecturaIA && (<>
        <label className={`block rounded-xl p-4 cursor-pointer transition-transform active:scale-[0.98] ${leyendoCredencial ? 'bg-slate-700' : 'bg-gradient-to-r from-indigo-600 to-purple-600 shadow-lg shadow-indigo-500/30'}`}>
          <div className="flex items-center justify-center gap-3">
            <span className="text-3xl">{leyendoCredencial ? '⏳' : '📇'}</span>
            <div className="text-left">
              <div className="text-sm font-black text-white">{leyendoCredencial ? 'Leyendo credencial...' : 'Leer credencial INE'}</div>
              <div className="text-[10px] text-indigo-100">{leyendoCredencial ? 'Un momento...' : 'Toca aquí para llenar los datos solo, con una foto'}</div>
            </div>
          </div>
          <input ref={inputCredencial} type="file" accept="image/*" capture="environment" className="hidden"
            onChange={(e) => leerCredencialConIA(e.target.files[0])} disabled={leyendoCredencial} />
        </label>
        <p className="text-[9px] text-slate-500 text-center">La foto no se guarda: solo se lee el texto una vez. Pide permiso a la persona antes de tomarla.</p>
        </>)}
        {avisoCredencial && (
            <div className={`mt-2 text-[10px] rounded-lg px-2 py-1.5 ${avisoCredencial.confianza === 'alta' ? 'bg-emerald-500/10 text-emerald-300' : avisoCredencial.confianza === 'media' ? 'bg-amber-500/10 text-amber-300' : 'bg-red-500/10 text-red-300'}`}>
              {avisoCredencial.confianza === 'alta' ? '✅ Leída con buena claridad' : avisoCredencial.confianza === 'media' ? '⚠️ Revisa los datos, algo pudo no leerse bien' : `⚠️ ${avisoCredencial.advertencia || 'No se leyó bien, revisa o captura a mano'}`}
              {(avisoCredencial.distrito_federal || avisoCredencial.distrito_local || avisoCredencial.municipio || avisoCredencial.colonia) && (
                <div className="mt-1 text-slate-400">
                  {avisoCredencial.colonia && `Colonia: ${avisoCredencial.colonia} · `}
                  {avisoCredencial.municipio && `Municipio: ${avisoCredencial.municipio} · `}
                  {avisoCredencial.distrito_local && `Dist. Local ${avisoCredencial.distrito_local} · `}
                  {avisoCredencial.distrito_federal && `Dist. Federal ${avisoCredencial.distrito_federal}`}
                </div>
              )}
            </div>
          )}

        <input placeholder="Nombre completo *" value={form.nombre} onChange={(e) => actualizar('nombre', e.target.value)}
          className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
        <input placeholder="Teléfono" value={form.telefono} onChange={(e) => actualizar('telefono', e.target.value)}
          className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
        <input placeholder="Sección electoral" type="number" value={form.seccion_numero} onChange={(e) => actualizar('seccion_numero', e.target.value)}
          className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
        {/* 🆕 Se llena solo al escribir la sección — municipio y
            distritos, sin que nadie los tenga que saber de memoria. */}
        {infoSeccion && (
          <div className="text-[10px] text-indigo-300 bg-indigo-500/10 rounded-lg px-3 py-1.5 -mt-1">
            📍 {infoSeccion.municipio} · Dist. Local {infoSeccion.distrito_local} · Dist. Federal {infoSeccion.distrito_federal}
          </div>
        )}
        {/* 🆕 Un solo campo, simple y rápido — antes había 3 formas
            distintas de decir casi lo mismo (temperatura,
            clasificación, y esta casilla). El candidato solo quiere
            saber si va a votar por nosotros o no. */}
        <div>
          <p className="text-xs font-bold text-slate-300 mb-1.5">¿Va a votar por nosotros?</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => actualizar('comprometido', true)}
              className={`flex-1 py-3 rounded-xl text-sm font-bold border-2 ${form.comprometido === true ? 'bg-emerald-600 border-emerald-500 text-white' : 'border-slate-700 text-slate-400'}`}>
              ✅ Sí
            </button>
            <button type="button" onClick={() => actualizar('comprometido', false)}
              className={`flex-1 py-3 rounded-xl text-sm font-bold border-2 ${form.comprometido === false ? 'bg-slate-600 border-slate-500 text-white' : 'border-slate-700 text-slate-400'}`}>
              ❌ No
            </button>
          </div>
        </div>

        {/* 🆕 Botón "Más detalles" — dirección exacta, partido,
            género/edad y encuesta rápida quedan ocultos por default.
            Un promotor apurado en la calle solo necesita lo de
            arriba; quien sí quiera capturar todo lo abre con un toque. */}
        <button type="button" onClick={() => setMasDetalles((v) => !v)}
          className="w-full text-xs font-bold text-indigo-300 bg-indigo-500/10 border border-indigo-500/20 rounded-lg py-2.5 text-center active:scale-[0.98] transition-transform">
          {masDetalles ? '➖ Ocultar más detalles' : '➕ Más detalles (dirección, partido, encuesta...)'}
        </button>

        {masDetalles && (
          <div className="space-y-3">
            <BuscadorCalle
              valor={form.calle}
              seccionNumero={form.seccion_numero}
              onSeleccion={(datos) => setForm((f) => ({ ...f, calle: datos.calle, lat: datos.lat, lng: datos.lng }))}
            />

            <select value={form.partido} onChange={(e) => actualizar('partido', e.target.value)}
              className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm">
              <option value="">Partido de preferencia (opcional)</option>
              {['morena','pan','pri','prd','mc','pvem','pt','pac','somos','paz','independiente'].map(p => <option key={p} value={p}>{p.toUpperCase()}</option>)}
            </select>

            <div className="flex gap-2">
              <select value={form.genero} onChange={(e) => actualizar('genero', e.target.value)}
                className="flex-1 px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm">
                <option value="">Género (opcional)</option>
                <option value="hombre">Hombre</option>
                <option value="mujer">Mujer</option>
                <option value="otro">Otro</option>
              </select>
              <select value={form.rango_edad} onChange={(e) => actualizar('rango_edad', e.target.value)}
                className="flex-1 px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm">
                <option value="">Edad aprox. (opcional)</option>
                <option value="18-29">18-29 años</option>
                <option value="30-44">30-44 años</option>
                <option value="45-59">45-59 años</option>
                <option value="60+">60 años o más</option>
              </select>
            </div>
            <p className="text-[9px] text-slate-500">Estos 2 datos son opcionales — sirven para armar mejores estrategias de reuniones y mensajes con el tiempo. No preguntes ID, solo tu apreciación.</p>

            {/* 🗣️ Encuesta rápida — para que el candidato llegue informado
                y empático a cada sección, no solo a pedir el voto */}
            <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-lg p-2.5 space-y-2">
              <div className="text-[10px] font-bold text-indigo-300 uppercase">🗣️ Encuesta rápida (opcional)</div>
              <select value={form.necesidad_principal} onChange={(e) => actualizar('necesidad_principal', e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-white text-xs">
                <option value="">¿Cuál es su necesidad principal?</option>
                <option value="agua">💧 Agua</option>
                <option value="seguridad">🚨 Seguridad</option>
                <option value="empleo">💼 Empleo</option>
                <option value="salud">🏥 Salud</option>
                <option value="educacion">📚 Educación</option>
                <option value="vialidad">🛣️ Calles/Vialidad</option>
                <option value="otro">📌 Otro</option>
              </select>
              <textarea placeholder="¿Algo grave que el candidato deba saber antes de venir? (ej: enfermedad en la familia, conflicto reciente, denuncia pendiente...)"
                value={form.situacion_grave} onChange={(e) => actualizar('situacion_grave', e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-white text-xs min-h-14" />
            </div>
          </div>
        )}

        <label className="flex items-start gap-2 text-xs text-slate-300 bg-slate-800/50 p-2 rounded-lg">
          <input type="checkbox" checked={form.consentimiento} onChange={(e) => actualizar('consentimiento', e.target.checked)} className="mt-0.5" />
          <span>Cuento con el consentimiento de esta persona para registrar sus datos, conforme a la LFPDPPP *</span>
        </label>

        <div className="flex gap-2 pt-1">
          <button onClick={onCerrar} className="flex-1 py-2.5 rounded-lg bg-slate-800 text-slate-300 text-sm font-bold">Cancelar</button>
          <button onClick={guardar} disabled={guardando || !form.nombre}
            className="flex-[2] py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-bold disabled:opacity-40">
            {guardando ? 'Guardando...' : '✅ Guardar'}
          </button>
        </div>
      </div>
    </div>
  );
}

function ModalDetalle({ promovidoId, onCerrar, onActualizado }) {
  const [detalle, setDetalle] = useState(null);
  const [editando, setEditando] = useState(false);
  const [form, setForm] = useState(null);
  // 🆕 Historial de conversación — como no hay forma de leer un chat
  // de WhatsApp automáticamente, esto queda a mano, en 2 clics.
  const [interacciones, setInteracciones] = useState([]);
  const [notaNueva, setNotaNueva] = useState('');
  const [guardandoNota, setGuardandoNota] = useState(false);

  const cargar = () => api.get(`/promovidos/${promovidoId}`).then((r) => { setDetalle(r.data.data); setForm(r.data.data); });

  // 🆕 Baja de datos: borrar a la persona de la campaña (no se puede deshacer).
  const rolUsuario = useAuth((st) => st.usuario?.rol);
  const puedeBorrar = ['candidato', 'jefe_campana', 'coord_general'].includes(rolUsuario);
  const [bajaAbierta, setBajaAbierta] = useState(false);
  const [motivoBaja, setMotivoBaja] = useState('');
  const [borrando, setBorrando] = useState(false);
  const [errorBaja, setErrorBaja] = useState('');
  const borrarPersona = async () => {
    if (!motivoBaja) { setErrorBaja('Elige el motivo.'); return; }
    setBorrando(true); setErrorBaja('');
    try {
      const { data } = await api.delete(`/promovidos/${promovidoId}`, { data: { motivo: motivoBaja } });
      if (data?.data?.fotos_con_error > 0) alert(data.mensaje);
      onActualizado();
      onCerrar();
    } catch (e) {
      setErrorBaja(e.response?.data?.error || 'No se pudieron borrar los datos. Revisa tu conexión e intenta de nuevo.');
      setBorrando(false);
    }
  };
  const cargarInteracciones = () => api.get(`/promovidos/${promovidoId}/interacciones`).then((r) => setInteracciones(r.data.data)).catch(() => setInteracciones([]));
  useEffect(() => { cargar(); cargarInteracciones(); }, [promovidoId]);

  const agregarNota = async () => {
    if (notaNueva.trim().length < 2) return;
    setGuardandoNota(true);
    try {
      await api.post(`/promovidos/${promovidoId}/interacciones`, { nota: notaNueva.trim() });
      setNotaNueva('');
      cargarInteracciones();
    } catch (e) { alert(e.response?.data?.error || 'No se pudo guardar'); }
    setGuardandoNota(false);
  };

  const guardar = async () => {
    await api.patch(`/promovidos/${promovidoId}`, {
      nombre: form.nombre, telefono: form.telefono, partido: form.partido,
      comprometido: form.comprometido,
      // 🆕 Antes el formulario de edición no dejaba tocar estos
      // campos, aunque el backend siempre los aceptó — se corrige
      // aquí, mandándolos igual que al crear un promovido nuevo.
      curp: form.curp, seccion_numero: form.seccion_numero ? parseInt(form.seccion_numero) : undefined,
      calle: form.calle, genero: form.genero || undefined, rango_edad: form.rango_edad || undefined,
      lat: form.lat ?? undefined, lng: form.lng ?? undefined,
    });
    setEditando(false);
    cargar();
    onActualizado();
  };

  if (!detalle) return null;
  const est = VA_A_VOTAR_ESTILO[detalle.comprometido] || VA_A_VOTAR_ESTILO.null;
  const RESULTADO_ICONO = { positivo: '👍', neutral: '😐', negativo: '👎', sin_respuesta: '📵' };

  return (
    <div className="fixed inset-0 bg-black/70 flex items-end md:items-center justify-center z-50" onClick={onCerrar}>
      <div className="bg-slate-900 border border-slate-700 rounded-t-2xl md:rounded-2xl w-full max-w-md p-5 space-y-4 max-h-[85vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-black text-white">{detalle.nombre}</h2>
          <button onClick={onCerrar} className="text-slate-500">✕</button>
        </div>

        {!editando ? (
          <>
            <div className="flex items-center gap-2">
              <span className={`text-xs font-bold ${est.color}`}>{est.label}</span>
              {detalle.veces_intentado > 1 && (
                <span className="text-[10px] bg-amber-500/20 text-amber-400 px-2 py-0.5 rounded-full">⚠️ Intentado {detalle.veces_intentado}x</span>
              )}
            </div>
            <div className="text-xs text-slate-400 space-y-1">
              <div>📞 {detalle.telefono || 'Sin teléfono'}</div>
              <div>📍 {detalle.seccion_numero ? `Sección ${detalle.seccion_numero}` : 'Sin sección'} {detalle.calle && `· ${detalle.calle}`}</div>
              <div>🏛️ {detalle.partido?.toUpperCase() || 'Sin partido declarado'}</div>
              <div>{detalle.comprometido === true ? '✅ Va a votar por nosotros' : detalle.comprometido === false ? '❌ No va a votar por nosotros' : '❔ Sin definir'}</div>
              {detalle.curp && <div>🪪 CURP: {detalle.curp}</div>}
              {(detalle.genero || detalle.rango_edad) && <div>👤 {detalle.genero || ''} {detalle.rango_edad ? `· ${detalle.rango_edad} años` : ''}</div>}
              <div className="text-slate-500">Registrado por {detalle.registrado_por_nombre} el {new Date(detalle.creado_en).toLocaleDateString('es-MX')}</div>
            </div>

            <div>
              <div className="text-[10px] font-bold text-slate-500 uppercase mb-2">📋 Historial de contactos ({detalle.historial.length})</div>
              {detalle.historial.length === 0 ? (
                <div className="text-xs text-slate-500">Sin contactos registrados todavía</div>
              ) : (
                <div className="space-y-2">
                  {detalle.historial.map((h) => (
                    <div key={h.id} className="bg-slate-800/50 rounded-lg p-2 text-xs">
                      <div className="flex justify-between">
                        <span className="font-bold text-white">{RESULTADO_ICONO[h.resultado] || '📝'} {h.tipo}</span>
                        <span className="text-slate-500">{new Date(h.creado_en).toLocaleDateString('es-MX')}</span>
                      </div>
                      <div className="text-slate-400">{h.usuario_nombre}{h.notas && ` — ${h.notas}`}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <button onClick={() => setEditando(true)} className="w-full py-2.5 rounded-lg bg-indigo-600/80 text-white text-sm font-bold">✏️ Editar datos</button>
          </>
        ) : (
          <>
            <input value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })}
              className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
            <input value={form.telefono || ''} onChange={(e) => setForm({ ...form, telefono: e.target.value })} placeholder="Teléfono"
              className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
            {/* 🆕 Estos 4 campos no se podían editar antes — solo se
                capturaban al crear al promovido y ya no se tocaban. */}
            <input value={form.curp || ''} onChange={(e) => setForm({ ...form, curp: e.target.value.toUpperCase() })} placeholder="CURP"
              className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
            <input value={form.seccion_numero || ''} type="number" onChange={(e) => setForm({ ...form, seccion_numero: e.target.value })} placeholder="Sección electoral"
              className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
            <BuscadorCalle
              valor={form.calle}
              seccionNumero={form.seccion_numero}
              onSeleccion={(datos) => setForm({ ...form, calle: datos.calle, lat: datos.lat, lng: datos.lng })}
            />
            <div className="grid grid-cols-2 gap-2">
              <select value={form.genero || ''} onChange={(e) => setForm({ ...form, genero: e.target.value })}
                className="px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm">
                <option value="">Género</option>
                <option value="hombre">Hombre</option>
                <option value="mujer">Mujer</option>
                <option value="otro">Otro</option>
              </select>
              <select value={form.rango_edad || ''} onChange={(e) => setForm({ ...form, rango_edad: e.target.value })}
                className="px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm">
                <option value="">Rango de edad</option>
                <option value="18-29">18-29</option>
                <option value="30-44">30-44</option>
                <option value="45-59">45-59</option>
                <option value="60+">60+</option>
              </select>
            </div>
            <select value={form.partido || ''} onChange={(e) => setForm({ ...form, partido: e.target.value })}
              className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm">
              <option value="">Sin partido</option>
              {['morena','pan','pri','prd','mc','pvem','pt','pac','somos','paz','independiente'].map(p => <option key={p} value={p}>{p.toUpperCase()}</option>)}
            </select>
            <div>
              <p className="text-xs font-bold text-slate-300 mb-1.5">¿Va a votar por nosotros?</p>
              <div className="flex gap-2">
                <button type="button" onClick={() => setForm({ ...form, comprometido: true })}
                  className={`flex-1 py-2.5 rounded-xl text-sm font-bold border-2 ${form.comprometido === true ? 'bg-emerald-600 border-emerald-500 text-white' : 'border-slate-700 text-slate-400'}`}>
                  ✅ Sí
                </button>
                <button type="button" onClick={() => setForm({ ...form, comprometido: false })}
                  className={`flex-1 py-2.5 rounded-xl text-sm font-bold border-2 ${form.comprometido === false ? 'bg-slate-600 border-slate-500 text-white' : 'border-slate-700 text-slate-400'}`}>
                  ❌ No
                </button>
              </div>
            </div>
            <div className="flex gap-2">
              <button onClick={() => setEditando(false)} className="flex-1 py-2 rounded-lg bg-slate-800 text-slate-300 text-xs font-bold">Cancelar</button>
              <button onClick={guardar} className="flex-[2] py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold">Guardar cambios</button>
            </div>
          </>
        )}

        {/* 🆕 Historial de conversación — no hay forma de leer un
            chat de WhatsApp automáticamente, así que esto se anota a
            mano después de platicar con la persona. Queda visible
            aquí sin importar si se está editando o no. */}
        <div className="border-t border-slate-800 pt-3 space-y-2">
          <div className="text-[10px] font-bold text-slate-400 uppercase">💬 Historial de conversación</div>
          <div className="flex gap-1.5">
            <input placeholder="¿Qué se platicó? (ej: dice que sí va a votar)" value={notaNueva} onChange={(e) => setNotaNueva(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && agregarNota()}
              className="flex-1 px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-white text-xs" />
            <button onClick={agregarNota} disabled={guardandoNota || notaNueva.trim().length < 2}
              className="px-3 py-2 rounded-lg bg-indigo-600 text-white text-xs font-bold disabled:opacity-40">+</button>
          </div>
          {interacciones.length === 0 ? (
            <p className="text-[10px] text-slate-600">Sin conversaciones registradas todavía.</p>
          ) : (
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {interacciones.map((i) => (
                <div key={i.id} className="bg-slate-800/50 rounded-lg px-2.5 py-2">
                  <p className="text-xs text-slate-300">{i.nota}</p>
                  <p className="text-[9px] text-slate-500 mt-0.5">
                    {i.creado_por_nombre || 'Alguien de tu equipo'} · {new Date(i.creado_en).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 🆕 Baja de datos — solo mandos de campaña */}
        {puedeBorrar && (
          <div className="mt-4 pt-3 border-t border-slate-800">
            {!bajaAbierta ? (
              <button type="button" onClick={() => setBajaAbierta(true)} className="w-full py-2.5 rounded-lg border border-red-500/40 text-red-400 text-xs font-bold">
                🗑️ Borrar los datos de esta persona
              </button>
            ) : (
              <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3 space-y-2">
                <p className="text-xs text-slate-200"><strong>Esto no se puede deshacer.</strong> Se borran su registro, sus notas y las fotos de su credencial, si las hay.</p>
                <label className="block text-[11px] text-slate-400">Motivo</label>
                <select value={motivoBaja} onChange={(e) => setMotivoBaja(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-sm">
                  <option value="">Elige un motivo...</option>
                  <option value="solicitud_titular">La persona pidió que se borraran sus datos</option>
                  <option value="duplicado">Está duplicada</option>
                  <option value="error_captura">Se capturó por error</option>
                </select>
                {motivoBaja === 'solicitud_titular' && (
                  <p className="text-[11px] text-amber-300">Nadie del equipo podrá volver a registrar su teléfono. Solo ella misma, desde el enlace público.</p>
                )}
                {errorBaja && <p className="text-[11px] text-red-400">{errorBaja}</p>}
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => { setBajaAbierta(false); setMotivoBaja(''); setErrorBaja(''); }} disabled={borrando}
                    className="py-2.5 rounded-lg bg-slate-800 text-slate-300 text-xs font-bold">Cancelar</button>
                  <button type="button" onClick={borrarPersona} disabled={borrando || !motivoBaja}
                    className="py-2.5 rounded-lg bg-red-600 text-white text-xs font-bold disabled:opacity-40">
                    {borrando ? 'Borrando...' : 'Sí, borrar'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ModalImportar({ onCerrar, onImportado }) {
  const [archivo, setArchivo] = useState(null);
  const [encabezados, setEncabezados] = useState([]);
  const [filas, setFilas] = useState([]);
  const [mapeo, setMapeo] = useState({ nombre: '', telefono: '', seccion_numero: '', partido: '' });
  const [declaroConsentimiento, setDeclaroConsentimiento] = useState(false);
  const [importando, setImportando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [errorLectura, setErrorLectura] = useState('');

  const leerArchivo = (file) => {
    setArchivo(file);
    setErrorLectura('');
    const esExcel = /\.(xlsx|xls)$/i.test(file.name);

    const procesarFilas = (encabezadosDetectados, filasDetectadas) => {
      setEncabezados(encabezadosDetectados);
      setFilas(filasDetectadas);
      // Adivinar el mapeo automático por nombres de columna comunes
      const adivinar = (opciones) => encabezadosDetectados.find((f) => opciones.some((o) => f.toLowerCase().includes(o))) || '';
      setMapeo({
        nombre: adivinar(['nombre']),
        telefono: adivinar(['telefono', 'tel', 'celular']),
        seccion_numero: adivinar(['seccion', 'secc']),
        partido: adivinar(['partido']),
      });
    };

    if (esExcel) {
      // Antes esto se mandaba (por error) a PapaParse, que SOLO sabe
      // leer CSV — un archivo .xlsx real es binario, no texto, y se
      // interpretaba como basura, causando datos corruptos y el
      // error del servidor. Ahora si de verdad es Excel, se lee como
      // Excel (con SheetJS, cargado solo aquí), no como si fuera texto.
      const lector = new FileReader();
      lector.onload = async (e) => {
        try {
          const XLSX = await import('xlsx');
          const libro = XLSX.read(e.target.result, { type: 'array' });
          const hoja = libro.Sheets[libro.SheetNames[0]];
          const datos = XLSX.utils.sheet_to_json(hoja, { defval: '' });
          if (datos.length === 0) { setErrorLectura('El archivo Excel no tiene filas de datos.'); return; }
          procesarFilas(Object.keys(datos[0]), datos);
        } catch (err) {
          setErrorLectura('No se pudo leer el archivo Excel. Verifica que no esté dañado o protegido con contraseña.');
        }
      };
      lector.onerror = () => setErrorLectura('No se pudo abrir el archivo.');
      lector.readAsArrayBuffer(file);
    } else {
      Papa.parse(file, {
        header: true,
        skipEmptyLines: true,
        complete: (res) => {
          if (!res.data.length) { setErrorLectura('El archivo no tiene filas de datos, o el formato no se pudo leer.'); return; }
          procesarFilas(res.meta.fields || [], res.data);
        },
        error: () => setErrorLectura('No se pudo leer el archivo CSV.'),
      });
    }
  };

  const importar = async () => {
    setImportando(true);
    const filasMapeadas = filas.map((f) => {
      const seccionTexto = mapeo.seccion_numero ? String(f[mapeo.seccion_numero] || '').trim() : '';
      const seccionParseada = seccionTexto ? parseInt(seccionTexto) : NaN;
      return {
        nombre: f[mapeo.nombre]?.trim ? f[mapeo.nombre].trim() : f[mapeo.nombre],
        telefono: mapeo.telefono ? f[mapeo.telefono]?.trim?.() || f[mapeo.telefono] : undefined,
        seccion_numero: Number.isInteger(seccionParseada) ? seccionParseada : undefined,
        partido: mapeo.partido ? (f[mapeo.partido]?.trim?.() || f[mapeo.partido] || '').toLowerCase() || undefined : undefined,
      };
    }).filter((f) => f.nombre);

    try {
      const { data } = await api.post('/promovidos/importar', { filas: filasMapeadas, declaro_consentimiento: declaroConsentimiento });
      setResultado(data);
      onImportado();
    } catch (e) {
      setResultado({ error: e.response?.data?.error || 'Error al importar' });
    }
    setImportando(false);
  };

  return (
    <div className="fixed inset-0 bg-black/70 flex items-end md:items-center justify-center z-50">
      <div className="bg-slate-900 border border-slate-700 rounded-t-2xl md:rounded-2xl w-full max-w-lg p-5 space-y-3 max-h-[90vh] overflow-y-auto">
        <h2 className="text-lg font-black text-white">📤 Importar tu base de datos</h2>
        <p className="text-[10px] text-slate-500">
          Sube un Excel o CSV que TÚ ya tengas de contactos previos (no es el padrón oficial, es tu propia información).
        </p>

        {!archivo && (
          <label className="block rounded-xl p-4 cursor-pointer bg-gradient-to-r from-indigo-600 to-purple-600 shadow-lg shadow-indigo-500/30 transition-transform active:scale-[0.98]">
            <div className="flex items-center justify-center gap-3">
              <span className="text-3xl">📁</span>
              <div className="text-left">
                <div className="text-sm font-black text-white">Elegir archivo</div>
                <div className="text-[10px] text-indigo-100">Toca aquí para subir tu Excel o CSV</div>
              </div>
            </div>
            <input type="file" accept=".csv,.xlsx,.xls" onChange={(e) => leerArchivo(e.target.files[0])} className="hidden" />
          </label>
        )}
        {!archivo && <p className="text-[9px] text-slate-600 text-center">Formato CSV recomendado (exporta tu Excel como CSV desde Excel/Google Sheets)</p>}
        {errorLectura && (
          <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3 text-xs text-red-300">
            ⚠️ {errorLectura}
            <button onClick={() => { setArchivo(null); setErrorLectura(''); }} className="block underline font-bold mt-1">Intentar con otro archivo</button>
          </div>
        )}

        {archivo && !resultado && !errorLectura && (
          <>
            <div className="text-xs text-emerald-400">✅ {filas.length} filas detectadas en {archivo.name}</div>
            <div className="space-y-2">
              <div className="text-[10px] font-bold text-slate-400 uppercase">Indica qué columna es cada dato</div>
              {[['nombre', 'Nombre *'], ['telefono', 'Teléfono'], ['seccion_numero', 'Sección'], ['partido', 'Partido']].map(([campo, label]) => (
                <div key={campo} className="flex items-center gap-2">
                  <span className="text-xs text-slate-300 w-24">{label}</span>
                  <select value={mapeo[campo]} onChange={(e) => setMapeo({ ...mapeo, [campo]: e.target.value })}
                    className="flex-1 px-2 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-xs">
                    <option value="">No importar esta columna</option>
                    {encabezados.map((h) => <option key={h} value={h}>{h}</option>)}
                  </select>
                </div>
              ))}
            </div>

            <label className="flex items-start gap-2 text-xs text-slate-300 bg-slate-800/50 p-2 rounded-lg">
              <input type="checkbox" checked={declaroConsentimiento} onChange={(e) => setDeclaroConsentimiento(e.target.checked)} className="mt-0.5" />
              <span>Declaro que estos contactos son míos y que ya contaba con su consentimiento para tener sus datos, conforme a la LFPDPPP *</span>
            </label>

            <div className="flex gap-2">
              <button onClick={onCerrar} className="flex-1 py-2.5 rounded-lg bg-slate-800 text-slate-300 text-sm font-bold">Cancelar</button>
              <button onClick={importar} disabled={!mapeo.nombre || !declaroConsentimiento || importando}
                className="flex-[2] py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-bold disabled:opacity-40">
                {importando ? '⏳ Importando...' : `Importar ${filas.length} contactos`}
              </button>
            </div>
          </>
        )}

        {resultado && !resultado.error && (
          <div className="space-y-3">
            <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-3 text-sm text-emerald-300">
              ✅ {resultado.importados} importados · {resultado.duplicados} ya existían (se omitieron) · {resultado.errores} con error{resultado.bloqueados_tope > 0 ? ` · ${resultado.bloqueados_tope} no se subieron porque su sección ya tiene tantos promovidos como electores` : ''}{resultado.bloqueados > 0 ? ` · ${resultado.bloqueados} no se subieron porque pidieron que se borraran sus datos` : ''}
            </div>
            <button onClick={onCerrar} className="w-full py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-bold">Cerrar</button>
          </div>
        )}
        {resultado?.error && (
          <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3 text-sm text-red-300">⚠️ {resultado.error}</div>
        )}
      </div>
    </div>
  );
}

export default function Promovidos() {
  // 🆕 El promotor no debe ver "Ordenar por puntuación" — es una
  // herramienta de priorización para coordinadores, a un promotor en
  // campo no le sirve y solo le estorba en la pantalla.
  const esPromotor = useAuth((s) => s.usuario?.rol) === 'promotor';
  const usuario = useAuth((s) => s.usuario);
  const [params] = useSearchParams();
  const seccionFiltro = params.get('seccion') ? parseInt(params.get('seccion')) : null;
  const [lista, setLista] = useState([]);
  const [modoSeguimiento, setModoSeguimiento] = useState(params.get('filtro') === 'seguimiento');
  const [mostrarModal, setMostrarModal] = useState(params.get('agregar') === '1');
  const [cargando, setCargando] = useState(true);
  const [tab, setTab] = useState('lista');
  const [vista, setVista] = useState('lista'); // 'lista' | 'tablero'
  const [busqueda, setBusqueda] = useState('');
  // 🆕 Filtro simplificado — ahora por "va a votar sí/no", ya no por
  // temperatura (ese campo se quitó del sistema).
  const [filtroVaAVotar, setFiltroVaAVotar] = useState('todos');
  const [detalleId, setDetalleId] = useState(null);
  const [mostrarImportar, setMostrarImportar] = useState(false);
  const [ordenarPorPuntuacion, setOrdenarPorPuntuacion] = useState(false);

  const cargar = () => {
    setCargando(true);
    const ep = modoSeguimiento ? '/promovidos/seguimiento-prioritario' : '/promovidos';
    const parametro = !modoSeguimiento && ordenarPorPuntuacion ? '?orden=puntuacion' : '';
    api.get(ep + parametro).then((r) => { setLista(r.data.data); setCargando(false); });
  };

  useEffect(() => { cargar(); }, [modoSeguimiento, ordenarPorPuntuacion]);

  // Si se llegó desde el mapa con una sección específica (ej: /promovidos?seccion=12),
  // filtrar la lista para mostrar solo esa sección — así el botón "Ver promovidos
  // aquí" del mapa de verdad lleva a algo relevante y no a la lista completa.
  const listaFiltrada = lista
    .filter((p) => !seccionFiltro || p.seccion_numero === seccionFiltro)
    .filter((p) => filtroVaAVotar === 'todos' || (filtroVaAVotar === 'si' ? p.comprometido === true : p.comprometido === false))
    .filter((p) => !busqueda || p.nombre.toLowerCase().includes(busqueda.toLowerCase()) || p.telefono?.includes(busqueda));

  const registrarContacto = async (id, resultado) => {
    await api.post(`/promovidos/${id}/contacto`, { tipo: 'visita', resultado });
    cargar();
  };

  return (
    <>
    <div className="space-y-4">
        <div className="flex items-center justify-end">
          <div className="flex gap-2">
            <button onClick={() => descargarArchivo('/exportar/promovidos', 'promovidos.xlsx')}
              className="px-3 py-2.5 rounded-xl bg-emerald-700/50 text-emerald-300 text-sm font-bold" title="Descargar Excel">
              📥 Excel
            </button>
            {['candidato', 'jefe_campana', 'coord_general'].includes(usuario?.rol) && (
            <button onClick={() => setMostrarImportar(true)}
              className="px-3 py-2.5 rounded-xl bg-purple-700/50 text-purple-300 text-sm font-bold" title="Importar tu base propia">
              📤 Importar
            </button>
            )}
            <button onClick={() => setMostrarModal(true)} className="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-bold">
              + Agregar
            </button>
          </div>
        </div>

        {seccionFiltro && (
          <div className="flex items-center justify-between bg-indigo-500/10 border border-indigo-500/30 rounded-lg px-3 py-2">
            <span className="text-xs text-indigo-300">📍 Mostrando solo la sección {seccionFiltro} (llegaste desde el mapa)</span>
            <Link to="/promovidos" className="text-xs font-bold text-indigo-400">Ver todos ✕</Link>
          </div>
        )}

        <div className="flex gap-2 overflow-x-auto pb-1 -mx-4 px-4 md:mx-0 md:px-0" style={{ scrollbarWidth: 'thin' }}>
          <button onClick={() => { setModoSeguimiento(false); setTab('lista'); }}
            className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-bold ${!modoSeguimiento && tab === 'lista' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>
            Todos
          </button>
          <button onClick={() => { setModoSeguimiento(true); setTab('lista'); }}
            className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-bold ${modoSeguimiento && tab === 'lista' ? 'bg-amber-600 text-white' : 'bg-slate-800 text-slate-400'}`}>
            🎯 Seguimiento prioritario
          </button>
          <Link to="/marketing"
            className="flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-bold bg-purple-600/80 text-white flex items-center">
            📢 Enviar por Marketing →
          </Link>
          <button onClick={() => setTab('analitica')}
            className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-bold ${tab === 'analitica' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>
            📊 Analítica
          </button>
          <button onClick={() => setTab('encuestas')}
            className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-bold ${tab === 'encuestas' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>
            📋 Encuestas
          </button>
          <button onClick={() => setTab('seguimiento-persuadibles')}
            className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-bold ${tab === 'seguimiento-persuadibles' ? 'bg-amber-600 text-white' : 'bg-slate-800 text-slate-400'}`}>
            📅 Agenda de Persuadibles
          </button>
        </div>

        {tab === 'analitica' && <AnaliticaPromovidos />}
        {tab === 'encuestas' && <PanelEncuestas />}
        {tab === 'seguimiento-persuadibles' && <PanelSeguimientoPersuadibles />}

        {tab === 'lista' && (
          <div className="flex gap-2">
            <input placeholder="🔍 Buscar por nombre o teléfono..." value={busqueda} onChange={(e) => setBusqueda(e.target.value)}
              className="flex-1 px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-white text-xs" />
            <select value={filtroVaAVotar} onChange={(e) => setFiltroVaAVotar(e.target.value)}
              className="px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-white text-xs">
              <option value="todos">Todos</option>
              <option value="si">✅ Sí van a votar</option>
              <option value="no">❌ No van a votar</option>
            </select>
            {/* 🆕 Ordenar por puntuación — los más "ganados" primero.
                Oculto para el promotor (ver esPromotor arriba). */}
            {!esPromotor && (
              <button onClick={() => setOrdenarPorPuntuacion(!ordenarPorPuntuacion)}
                className={`px-3 py-2 rounded-lg text-xs font-bold whitespace-nowrap ${ordenarPorPuntuacion ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-400'}`}
                title="Ordena de mayor a menor puntuación (0-100)">
                📊 {ordenarPorPuntuacion ? 'Por puntuación' : 'Ordenar por puntuación'}
              </button>
            )}
          </div>
        )}

        {tab === 'lista' && (
          <div className="flex gap-1.5">
            <button onClick={() => setVista('lista')} className={`px-3 py-1 rounded-full text-[10px] font-bold ${vista === 'lista' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>📋 Lista</button>
            <button onClick={() => setVista('tablero')} className={`px-3 py-1 rounded-full text-[10px] font-bold ${vista === 'tablero' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>🗂️ Tablero</button>
          </div>
        )}


        {tab === 'lista' && vista === 'tablero' && (
          <TableroPromovidos lista={listaFiltrada} onActualizar={cargar} onVerDetalle={setDetalleId} />
        )}

        {tab === 'lista' && vista === 'lista' && (cargando ? (
          <div className="text-center text-slate-500 py-10">⏳ Cargando...</div>
        ) : listaFiltrada.length === 0 ? (
          <div className="text-center text-slate-500 py-10">{seccionFiltro ? `Sin promovidos todavía en la sección ${seccionFiltro}` : 'Sin registros todavía'}</div>
        ) : (
          <div className="space-y-2">
            {listaFiltrada.map((p) => {
              const est = VA_A_VOTAR_ESTILO[p.comprometido] || VA_A_VOTAR_ESTILO.null;
              return (
                <div key={p.id} className={`rounded-xl border border-slate-800 ${est.bg} p-4`}>
                  <div className="flex items-center justify-between cursor-pointer" onClick={() => setDetalleId(p.id)}>
                    <div>
                      <div className="text-sm font-bold text-white flex items-center gap-1.5">
                        {p.nombre}
                        {p.veces_intentado > 1 && <span className="text-[9px] bg-amber-500/20 text-amber-400 px-1.5 py-0.5 rounded-full">⚠️ {p.veces_intentado}x</span>}
                      </div>
                      <div className="text-[10px] text-slate-500 flex items-center gap-1.5 flex-wrap">
                        {p.seccion_numero ? `Sección ${String(p.seccion_numero).padStart(3,'0')}` : 'Sin sección'}
                        {p.partido ? <InsigniaPartido partido={p.partido} tamano="chico" /> : <span className="text-slate-600">Sin partido</span>}
                        {p.dias_sin_contacto != null && `· ${p.dias_sin_contacto} días sin contacto`}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {/* 🆕 Puntuación 0-100 — combina afinidad histórica de la
                          sección, si va a votar por nosotros, y qué
                          tan reciente fue el contacto en un solo número. */}
                      {p.puntuacion != null && (
                        <span className={`text-[10px] font-black px-2 py-1 rounded-lg ${p.puntuacion >= 70 ? 'bg-emerald-500/20 text-emerald-400' : p.puntuacion >= 40 ? 'bg-amber-500/20 text-amber-400' : 'bg-slate-700/50 text-slate-400'}`}>
                          {p.puntuacion}
                        </span>
                      )}
                      <span className={`text-[10px] font-bold ${est.color}`}>{est.label}</span>
                    </div>
                  </div>
                  {modoSeguimiento && (
                    <div className="flex gap-1.5 mt-3">
                      <button onClick={() => registrarContacto(p.id, 'positivo')} className="flex-1 py-1.5 rounded-lg bg-emerald-600/20 text-emerald-400 text-[10px] font-bold">👍 Positivo</button>
                      <button onClick={() => registrarContacto(p.id, 'neutral')} className="flex-1 py-1.5 rounded-lg bg-slate-700/50 text-slate-400 text-[10px] font-bold">😐 Neutral</button>
                      <button onClick={() => registrarContacto(p.id, 'sin_respuesta')} className="flex-1 py-1.5 rounded-lg bg-slate-700/50 text-slate-400 text-[10px] font-bold">📵 Sin resp.</button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {mostrarModal && <ModalAgregar seccionInicial={seccionFiltro} onCerrar={() => setMostrarModal(false)} onGuardado={() => { setMostrarModal(false); cargar(); }} />}
      {detalleId && <ModalDetalle promovidoId={detalleId} onCerrar={() => setDetalleId(null)} onActualizado={cargar} />}
      {mostrarImportar && <ModalImportar onCerrar={() => { setMostrarImportar(false); cargar(); }} onImportado={cargar} />}
    </>
  );
}
