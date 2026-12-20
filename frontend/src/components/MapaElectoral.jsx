import { useEffect, useState, useMemo, useRef } from 'react';
import { MapContainer, TileLayer, GeoJSON, Marker, Popup, Polyline, LayersControl, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
// NOTA: se probó importar 'leaflet/dist/leaflet.css' aquí, pero eso
// rompió la visualización del mapa en celular (dejaba de verse por
// completo, incluso en campañas que antes funcionaban bien). El
// proyecto ya trae sus propios estilos que cubren lo necesario — no
// volver a agregar ese import sin probar primero en un celular real.
import InsigniaPartido, { COLOR_PARTIDO as PARTIDOS } from './InsigniaPartido';
import 'leaflet.heat';
import axios from 'axios';
import { useNavigate } from 'react-router-dom';
import api from '../lib/api';

/**
 * 🔒 Convierte cualquier texto en texto "inofensivo" antes de pasarlo a
 * Leaflet (que lo interpreta como HTML). Así los nombres de personas u
 * otros datos capturados nunca pueden ejecutar código en el navegador.
 */
function escaparHTML(texto) {
  return String(texto ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
// 🆕 Corregido — antes coloreaba por "clasificación" (dato ya no
// confiable, se congela con la fecha de la última edición porque el
// campo que lo alimentaba se quitó). Ahora colorea por el campo
// real: ¿va a votar por nosotros?
const COLOR_VA_A_VOTAR = {
  true: '#10b981', false: '#64748b', null: '#94a3b8',
};
/**
 * 🆕 CORREGIDO — antes el zoom inicial era fijo (11) sin importar el
 * tamaño de pantalla. En una pantalla ancha ese zoom muestra todo el
 * estado; en un celular (mucho más angosto que alto), el MISMO zoom
 * muestra una porción más angosta del territorio — por eso se veía
 * "cortado" en móvil, aunque el mapa en sí funcionara bien.
 */
function calcularZoomResponsive(zoomBase) {
  if (typeof window === 'undefined') return zoomBase;
  const ancho = window.innerWidth;
  if (ancho < 480) return zoomBase - 2; // celulares chicos — se aleja más para que quepa el mismo territorio
  if (ancho < 768) return zoomBase - 1; // celulares grandes / tablets chicas
  return zoomBase;
}

/**
 * 🆕 NUEVO — arregla que en celular el mapa se viera "vacío" (sin
 * secciones ni colores), aunque en computadora sí funcionara.
 *
 * Por qué pasaba: Leaflet calcula la posición de todo lo que dibuja
 * (las secciones coloreadas, por ejemplo) según el TAMAÑO del
 * recuadro del mapa en el momento exacto en que se monta por primera
 * vez. En computadora, ese tamaño ya es el correcto desde el
 * principio. Pero en celular, el contenedor que envuelve al mapa
 * (MapaConCampana.jsx) cambia de altura un instante DESPUÉS de que
 * el mapa ya se montó (por el ajuste de "100dvh" que corrige la
 * barra de direcciones del navegador). Leaflet nunca se entera de
 * ese cambio de tamaño por sí solo — las capas de imagen (el mapa
 * base) se ven bien porque se van pidiendo por pedacitos conforme
 * uno se mueve, pero las secciones dibujadas como formas (polígonos)
 * se quedan calculadas con el tamaño VIEJO, y terminan invisibles o
 * fuera de lugar.
 *
 * La solución: vigilar el tamaño del recuadro del mapa todo el
 * tiempo (ResizeObserver) y, cada vez que cambie, avisarle a Leaflet
 * con "invalidateSize()" para que recalcule todo — esto es lo que
 * faltaba.
 */
function ObservadorTamano() {
  const map = useMap();
  useEffect(() => {
    const contenedor = map.getContainer();
    const observador = new ResizeObserver(() => {
      map.invalidateSize();
    });
    observador.observe(contenedor);
    return () => observador.disconnect();
  }, [map]);
  return null;
}
function ControlCentrarMapa({ centro, zoomInicial, centroReal }) {
  const map = useMap();
  const yaSeCentroSolo = useRef(false);
  useEffect(() => {
    if (centroReal && !yaSeCentroSolo.current) {
      map.setView(centroReal, zoomInicial);
      yaSeCentroSolo.current = true;
    }
  }, [centroReal, map, zoomInicial]);
  return (
    <div className="absolute top-16 right-2 z-[999] flex flex-col gap-1.5">
      <button onClick={() => map.flyTo(centroReal || centro, zoomInicial, { duration: 0.8 })}
        title="Centrar el mapa en tu territorio"
        className="w-9 h-9 rounded-lg bg-slate-900/95 backdrop-blur border border-slate-700 text-white text-base shadow-lg flex items-center justify-center hover:bg-slate-800">
        🎯
      </button>
      <button onClick={() => map.zoomIn()} title="Acercar"
        className="w-9 h-9 rounded-lg bg-slate-900/95 backdrop-blur border border-slate-700 text-white text-base font-bold shadow-lg flex items-center justify-center hover:bg-slate-800">
        +
      </button>
      <button onClick={() => map.zoomOut()} title="Alejar"
        className="w-9 h-9 rounded-lg bg-slate-900/95 backdrop-blur border border-slate-700 text-white text-base font-bold shadow-lg flex items-center justify-center hover:bg-slate-800">
        −
      </button>
    </div>
  );
}
function CapaCalor({ puntos, activa, colorPartido }) {
  const map = useMap();
  const capaRef = useRef(null);
  useEffect(() => {
    if (capaRef.current) { map.removeLayer(capaRef.current); capaRef.current = null; }
    if (activa && puntos.length > 0) {
      const gradiente = colorPartido
        ? { 0.3: '#1e1b4b', 0.6: colorPartido, 1: colorPartido }
        : { 0.2: '#312e81', 0.5: '#7c3aed', 0.8: '#ec4899', 1: '#f43f5e' };
      capaRef.current = L.heatLayer(puntos.map(p => [p.lat, p.lng, 1]), {
        radius: 38, blur: 26, maxZoom: 16, minOpacity: 0.45,
        gradient: gradiente,
      }).addTo(map);
    }
    return () => { if (capaRef.current) map.removeLayer(capaRef.current); };
  }, [activa, puntos, map, colorPartido]);
  return null;
}
function VueloCamara({ centro, zoom }) {
  const map = useMap();
  useEffect(() => {
    if (centro) map.flyTo(centro, zoom, { duration: 1.2 });
  }, [centro, zoom, map]);
  return null;
}
function CapturaClicMapa({ activo, onClick }) {
  useMapEvents({
    click: (e) => {
      if (activo) onClick(e.latlng.lat, e.latlng.lng);
    },
  });
  return null;
}
function CapturaTrazoCaminata({ activo, onAgregarPunto }) {
  useMapEvents({
    click: (e) => {
      if (activo) onAgregarPunto(e.latlng.lat, e.latlng.lng);
    },
  });
  return null;
}
function CapturarRefMapa({ mapRef }) {
  const map = useMap();
  useEffect(() => { mapRef.current = map; }, [map, mapRef]);
  return null;
}
const ANIOS_DISPONIBLES = {
  ayuntamiento: [2024, 2021],
  pres_comunidad: [2024, 2021],
  gobernador: [2021],
  dip_local: [2021],
  // 🆕 Faltaban por completo — por eso el mapa nunca coloreaba estos
  // tipos aunque los datos sí existían en la base (626 secciones cada
  // uno): sin año disponible, nunca se armaba la consulta correcta.
  dip_federal: [2024],
  senador: [2024],
};
// 🆕 NUEVO — nombre bonito en español para cada tipo de elección, usado
// en el título que ahora aparece arriba del mapa ("CAMPAÑA ELECTORAL
// (TIPO DE ELECCIÓN)") y también reutilizable donde se necesite.
const TIPO_ELECCION_LABEL = {
  ayuntamiento: 'Ayuntamiento',
  pres_comunidad: 'Presidencia de Comunidad',
  gobernador: 'Gobernador',
  dip_local: 'Diputación Local',
  dip_federal: 'Diputación Federal',
  senador: 'Senaduría',
};
function capasDeTerritorioDisponibles(territorioTipo) {
  if (territorioTipo === 'seccion') return ['secciones'];
  if (territorioTipo === 'municipio') return ['secciones', 'municipio'];
  if (territorioTipo === 'distrito_local') return ['secciones', 'municipio', 'distrito_local'];
  if (territorioTipo === 'distrito_federal') return ['secciones', 'municipio', 'distrito_local'];
  return ['secciones', 'municipio', 'distrito_local', 'distrito_federal', 'senaduria'];
}
// 🆕 Tipo de sección según TODAS las elecciones cargadas.
const NOMBRE_TIPO_COMPETENCIA = { bastion: '🟢 Bastión', ventaja: '🟡 Ventaja', disputa: '⚪ Disputa' };
function InsigniaCompetencia({ c }) {
  const nombre = (p) => PARTIDOS[p]?.nombre || p?.toUpperCase();
  return (
    <div className="bg-slate-800/60 rounded-lg p-2.5">
      <div className="text-[10px] font-bold text-slate-500 uppercase mb-1">🧭 Competencia histórica ({c.n} elecciones)</div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-black text-white">{NOMBRE_TIPO_COMPETENCIA[c.t] || c.t}</span>
        <span className="text-[10px] text-slate-400">margen promedio {c.m} pts</span>
      </div>
      <div className="text-[10px] text-slate-400 mt-0.5">Más votado: {c.s.map(nombre).join(' → ')}</div>
    </div>
  );
}

// 🆕 Perfil de la sección: Censo INEGI 2020 + lista nominal por sexo (INE).
// Solo muestra lo que venga en los datos; si falta un dato, no aparece.
function PerfilDemografico({ d }) {
  const pct = (a, b) => (Number.isFinite(a) && b > 0 ? `${Math.round((a / b) * 100)}%` : null);
  const ln = d.ln_total > 0 ? d.ln_total : null;
  const tarjetas = [
    ['Población (2020)', Number.isFinite(d.pobtot) ? d.pobtot.toLocaleString() : null],
    ['Jóvenes 18–24', pct(d.p_18a24, d.p_18ymas), 'de los adultos'],
    ['Adultos 60+', pct(d.p_60ymas, d.p_18ymas), 'de los adultos'],
    ['Mujeres en lista', ln ? pct(d.ln_mujeres, ln) : null, ln ? `${d.ln_mujeres.toLocaleString()} electoras` : ''],
    ['Escolaridad', Number.isFinite(d.graproes) ? `${d.graproes.toFixed(1)} años` : null, 'promedio'],
    ['Sin servicio de salud', pct(d.psinder, d.pobtot), 'de la población'],
    ['Hogares con internet', pct(d.vph_inter, d.tvivparhab)],
    ['Hogares con auto', pct(d.vph_autom, d.tvivparhab)],
    ['Desempleo', pct(d.pdesocup, d.pea), 'de quienes buscan trabajo'],
  ].filter((t) => t[1] != null);
  if (tarjetas.length === 0) return null;
  return (
    <div>
      <div className="text-[10px] font-bold text-slate-500 uppercase mb-2">🏘️ Perfil de la sección</div>
      <div className="grid grid-cols-3 gap-2">
        {tarjetas.map(([titulo, valor, nota]) => (
          <div key={titulo} className="bg-slate-800/60 rounded-lg p-2 text-center">
            <div className="text-sm font-black text-white">{valor}</div>
            <div className="text-[8px] text-slate-400 leading-tight">{titulo}</div>
            {nota ? <div className="text-[7px] text-slate-500 leading-tight">{nota}</div> : null}
          </div>
        ))}
      </div>
      <div className="text-[7px] text-slate-600 mt-1">Fuente: INEGI, Censo 2020 por sección · INE, lista nominal por sexo.</div>
    </div>
  );
}

// 🆕 Manzanas del INEGI: tono por AGEB y texto con población y viviendas.
const COLORES_AGEB = ['#a78bfa', '#38bdf8', '#34d399', '#fbbf24', '#f472b6', '#fb923c'];
function colorDeAgeb(ageb) {
  if (!ageb) return COLORES_AGEB[0];
  const n = parseInt(String(ageb).replace(/[^0-9a-z]/gi, ''), 36) || 0;
  return COLORES_AGEB[n % COLORES_AGEB.length];
}
function textoManzana(p) {
  const partes = [`Manzana ${p.manzana}`];
  if (p.poblacion != null) partes.push(`${Number(p.poblacion).toLocaleString('es-MX')} habitantes`);
  if (p.viviendas != null) partes.push(`${Number(p.viviendas).toLocaleString('es-MX')} viviendas`);
  if (p.ageb) partes.push(`AGEB ${p.ageb}`);
  return `${partes.join(' · ')} — toca para ver casas`;
}

export default function MapaElectoral({ campanaId, estadoId = 29, territorioTipo, territorioId, tipoEleccion = 'ayuntamiento', fechaEleccion }) {
  const anioCampana = fechaEleccion ? new Date(fechaEleccion).getFullYear() : null;
  const capasDisponibles = capasDeTerritorioDisponibles(territorioTipo);
  const navigate = useNavigate();
  const idMontajeMapa = useRef(`mapa-${Date.now()}-${Math.random().toString(36).slice(2)}`).current;
  // 🆕 Las elecciones con datos ahora se preguntan al servidor para el
  // estado de la campaña (antes los años estaban fijos para Tlaxcala y
  // en otros estados, como Edomex, no aparecía nada aunque ya se hubiera
  // cargado). Primero van las del tipo de la campaña, luego las demás.
  const [opcionesServidor, setOpcionesServidor] = useState(null);
  useEffect(() => {
    api.get('/resultados/disponibles', { params: estadoId ? { estado: estadoId } : {} })
      .then(r => setOpcionesServidor(Array.isArray(r.data.data) ? r.data.data : null))
      .catch(() => setOpcionesServidor(null));
  }, [estadoId]);
  const opcionesHistorico = useMemo(() => {
    const lista = opcionesServidor ?? (ANIOS_DISPONIBLES[tipoEleccion] || []).map(a => ({ tipo: tipoEleccion, anio: a }));
    return [...lista].sort((x, y) => (Number(y.tipo === tipoEleccion) - Number(x.tipo === tipoEleccion)) || (y.anio - x.anio));
  }, [opcionesServidor, tipoEleccion]);
  const [tipoVer, setTipoVer] = useState(tipoEleccion);
  const [anio, setAnio] = useState(null);
  useEffect(() => {
    const primera = opcionesHistorico[0];
    setTipoVer(primera ? primera.tipo : tipoEleccion);
    setAnio(primera ? primera.anio : null);
  }, [opcionesHistorico, tipoEleccion]);
  const ETIQUETA_CORTA = { ayuntamiento: 'Ayunt.', pres_comunidad: 'Pdte. Com.', gobernador: 'Gob.', dip_local: 'Dip. Loc.', dip_federal: 'Dip. Fed.', senador: 'Sen.', presidencial: 'Pres.' };
  const [esMobile, setEsMobile] = useState(window.innerWidth < 1024);
  useEffect(() => {
    const alRedimensionar = () => setEsMobile(window.innerWidth < 1024);
    window.addEventListener('resize', alRedimensionar);
    return () => window.removeEventListener('resize', alRedimensionar);
  }, []);
  const [menuMobileAbierto, setMenuMobileAbierto] = useState(false);
  // 🆕 DIAGNÓSTICO TEMPORAL — si la petición de secciones falla, se
  // muestra el error DIRECTO en la pantalla (celular o computadora),
  // sin necesitar herramientas de desarrollador para verlo. Se puede
  // quitar una vez que encontremos y resolvamos la causa real.
  const [errorDiagnostico, setErrorDiagnostico] = useState(null);
  const mapRef = useRef(null);
  const [geoSecciones, setGeoSecciones] = useState(null);
  const [resultados, setResultados] = useState({});
  const [manzanas, setManzanas] = useState(null);
  const [promovidos, setPromovidos] = useState([]);
  const [capaPromovidos, setCapaPromovidos] = useState(true);
  const [seccionActiva, setSeccionActiva] = useState(null);
  const [modoCapa, setModoCapa] = useState('secciones');
  const [intensidadTerritorial, setIntensidadTerritorial] = useState(0.55);
  const [territorioActivo, setTerritorioActivo] = useState(null);
  const [fichaTerritorio, setFichaTerritorio] = useState(null);
  const [cargandoFichaTerritorio, setCargandoFichaTerritorio] = useState(false);
  const [nombresMunicipios, setNombresMunicipios] = useState({});
  const [cabecerasDistritoFederal, setCabecerasDistritoFederal] = useState({});
  const [coloreadoActivo, setColoreadoActivo] = useState(true);
  const [capaCalor, setCapaCalor] = useState(false);
  const [buscarTexto, setBuscarTexto] = useState('');
  const [vueloDestino, setVueloDestino] = useState(null);
  const buscarSeccion = (valor) => {
    setBuscarTexto(valor);
    const numero = parseInt(valor);
    if (!numero || !centroidesSeccion[numero]) return;
    setSeccionActiva(numero);
    setVueloDestino({ centro: centroidesSeccion[numero], zoom: 16, key: Date.now() });
  };
  const [panelPos, setPanelPos] = useState({ x: 16, y: 190 });
  const arrastrando = useRef(false);
  const [panelCampanaPos, setPanelCampanaPos] = useState({ x: 16, y: window.innerHeight - 240 });
  const arrastrandoCampana = useRef(false);
  const centroidesSeccion = useMemo(() => {
    if (!geoSecciones) return {};
    const mapa = {};
    geoSecciones.features.forEach((f) => {
      const anillo = f.geometry.coordinates[0];
      let sumaLat = 0, sumaLng = 0;
      anillo.forEach(([lng, lat]) => { sumaLat += lat; sumaLng += lng; });
      mapa[f.properties.seccion] = [sumaLat / anillo.length, sumaLng / anillo.length];
    });
    return mapa;
  }, [geoSecciones]);
  const promovidosConPosicion = useMemo(() => {
    return promovidos
      .map((p) => {
        if (p.lat && p.lng) return { ...p, _lat: p.lat, _lng: p.lng };
        const centro = centroidesSeccion[p.seccion_numero];
        if (!centro) return null;
        const jitter = () => (Math.random() - 0.5) * 0.004;
        return { ...p, _lat: centro[0] + jitter(), _lng: centro[1] + jitter() };
      })
      .filter(Boolean);
  }, [promovidos, centroidesSeccion]);
  useEffect(() => {
    // 🆕 LA CORRECCIÓN REAL — antes estas dos peticiones estaban
    // fijas en "29" (Tlaxcala) sin importar de qué estado fuera la
    // campaña que entrara. Así, CUALQUIER campaña fuera de Tlaxcala
    // (como Baja California Sur) cargaba secciones y municipios de
    // Tlaxcala en vez de los suyos — con territorio_id de un estado
    // distinto, ninguna coincidía con nada, y el mapa se quedaba en
    // blanco (Leaflet sí cargaba, pero sin ningún polígono que
    // dibujar). Ahora usa el estado REAL de la campaña.
    // 🆕 VELOCIDAD — se pide solo el mapa del territorio de la campaña,
    // no el de todo el estado (ver /geo/secciones en el servidor).
    const soloMiTerritorio = territorioTipo && territorioTipo !== 'estatal' && territorioId ? { tipo: territorioTipo, id: territorioId } : {};
    api.get(`/geo/secciones/${estadoId}`, { params: soloMiTerritorio })
      .then(r => {
        setGeoSecciones(r.data.data);
        if (!r.data.data?.features || r.data.data.features.length === 0) {
          setErrorDiagnostico(`⚠️ La petición funcionó, pero llegó VACÍA — 0 secciones. Respuesta completa: ${JSON.stringify(r.data).slice(0, 300)}`);
        }
      })
      .catch(e => {
        setErrorDiagnostico(`❌ Falló la petición de secciones: ${e.response?.status || 'sin conexión'} — ${e.response?.data?.error || e.message}`);
      });
    api.get(`/geo/municipios/${estadoId}`).then(r => {
      const mapa = {};
      r.data.data.forEach(m => { mapa[m.clave_ine] = m.nombre; });
      setNombresMunicipios(mapa);
    }).catch(() => {});
    // 🆕 Esto sigue siendo solo de Tlaxcala (cabeceras de sus 3
    // distritos federales) — es un texto de apoyo para el tooltip de
    // Diputado Federal, no bloquea el mapa. Pendiente para cuando
    // vendas esa elección en otro estado.
    // 🔧 Estas cabeceras son de Tlaxcala: en otro estado no se muestran (antes salían en todos).
    setCabecerasDistritoFederal(Number(estadoId) === 29 ? { 1: 'Apizaco', 2: 'Tlaxcala de Xicohténcatl', 3: 'Zacatelco' } : {});
    // 🆕 VELOCIDAD — versión ligera: solo lo que el mapa dibuja (ver /promovidos/para-mapa).
    api.get('/promovidos/para-mapa')
      .then(r => setPromovidos(r.data.data))
      .catch(() => setPromovidos([]));
    api.get('/promovidos-analitica/concentrado-mapa').then(r => setConcentrado(r.data.data)).catch(() => setConcentrado(null));
  }, [estadoId, territorioTipo, territorioId]);
  useEffect(() => {
    if (!anio) { setResultados({}); return; }
    api.get(`/resultados/${tipoVer}/${anio}`, { params: estadoId ? { estado: estadoId } : {} })
      .then(r => setResultados(r.data.data))
      .catch(() => setResultados({}));
  }, [tipoVer, anio, estadoId]);
  const [manzanaActiva, setManzanaActiva] = useState(null);
  const [casas, setCasas] = useState([]);
  const [cargandoManzanas, setCargandoManzanas] = useState(false);
  // 🆕 Estado de la descarga de manzanas del INEGI (solo fuera de Tlaxcala):
  // { carga: 'cargando' | 'en_cola' | 'listo' | 'error', mensaje }
  const [cargaManzanas, setCargaManzanas] = useState(null);
  useEffect(() => {
    setManzanas(null);
    setManzanaActiva(null);
    setCasas([]);
    setCargaManzanas(null);
    if (!seccionActiva) return;
    let cancelado = false;
    let temporizador = null;
    let intentos = 0;
    // Se manda el estado: Tlaxcala usa su archivo propio y el resto del país
    // las manzanas del INEGI. La primera vez que se abre un municipio el
    // servidor las descarga (1–2 min) y esta pantalla vuelve a preguntar sola.
    const pedir = () => {
      api.get(`/geo/manzanas/${seccionActiva}`, { params: { estado: estadoId } })
        .then(r => {
          if (cancelado) return;
          const carga = r.data.carga || 'listo';
          setCargaManzanas({ carga, mensaje: r.data.mensaje || null });
          if (carga === 'cargando' || carga === 'en_cola') {
            intentos += 1;
            if (intentos < 60) temporizador = setTimeout(pedir, 6000);
            else setCargaManzanas({ carga: 'error', mensaje: 'Tardó demasiado. Vuelve a intentar en unos minutos.' });
          } else {
            setManzanas(r.data.data);
            setCargandoManzanas(false);
          }
        })
        .catch(() => {
          if (cancelado) return;
          setManzanas(null);
          setCargaManzanas({ carga: 'error', mensaje: 'No se pudo conectar con el servidor.' });
          setCargandoManzanas(false);
        });
    };
    setCargandoManzanas(true);
    pedir();
    return () => { cancelado = true; clearTimeout(temporizador); };
  }, [seccionActiva, estadoId]);
  useEffect(() => {
    if (!seccionActiva || !manzanaActiva) { setCasas([]); return; }
    api.get(`/casas/${seccionActiva}/${manzanaActiva}`)
      .then(r => setCasas(r.data.data))
      .catch(() => setCasas([]));
  }, [seccionActiva, manzanaActiva]);
  useEffect(() => {
    if (!territorioActivo) { setFichaTerritorio(null); return; }
    setCargandoFichaTerritorio(true);
    setFichaTerritorio(null);
    const url = territorioActivo.tipo === 'senaduria'
      ? '/reportes/ficha-territorio/senaduria/estado'
      : `/reportes/ficha-territorio/${territorioActivo.tipo}/${territorioActivo.numero}`;
    api.get(url)
      .then((r) => setFichaTerritorio(r.data.data))
      .catch(() => setFichaTerritorio(null))
      .finally(() => setCargandoFichaTerritorio(false));
  }, [territorioActivo]);
  const [fichaTecnica, setFichaTecnica] = useState(null);
  const [concentrado, setConcentrado] = useState(null);
  const [mostrarConcentrado, setMostrarConcentrado] = useState(false);
  const [cargandoFicha, setCargandoFicha] = useState(false);
  useEffect(() => {
    if (!seccionActiva) { setFichaTecnica(null); return; }
    setCargandoFicha(true);
    setFichaTecnica(null);
    // 🆕 LA CORRECCIÓN REAL — antes esta petición nunca mandaba el año
    // seleccionado, y ni siquiera se repetía cuando cambiabas de año
    // (faltaba "anio" en la lista de dependencias del efecto). Por
    // eso la ficha se quedaba pegada siempre en el año más reciente,
    // sin importar qué años eligieras arriba en el mapa.
    const parametroAnio = anio ? `?anio=${anio}&tipo=${tipoVer}` : '';
    api.get(`/priorizacion/seccion/${seccionActiva}${parametroAnio}`)
      .then(r => setFichaTecnica(r.data.data))
      .catch(() => setFichaTecnica(null))
      .finally(() => setCargandoFicha(false));
  }, [seccionActiva, anio, tipoVer]);
  const [mostrarResumenMunicipio, setMostrarResumenMunicipio] = useState(false);
  const [resumenMunicipio, setResumenMunicipio] = useState(null);
  const [cargandoResumen, setCargandoResumen] = useState(false);
  const abrirResumenMunicipio = () => {
    if (territorioTipo !== 'municipio' || !territorioId) return;
    setMostrarResumenMunicipio(true);
  };
  // 🆕 CORRECCIÓN — antes la ficha técnica del municipio se pedía UNA
  // sola vez al abrir el panel, sin mandar el año y sin volver a
  // pedirse si cambiabas de año con el panel ya abierto. Por eso
  // siempre se veía "RESULTADOS ACUMULADOS (2024)" aunque escogieras
  // 2021 arriba en el mapa. Ahora se vuelve a pedir cada vez que
  // cambia el año o el municipio, mientras el panel esté abierto.
  useEffect(() => {
    if (!mostrarResumenMunicipio || territorioTipo !== 'municipio' || !territorioId) return;
    setCargandoResumen(true);
    setResumenMunicipio(null);
    const parametroAnio = anio ? `?anio=${anio}&tipo=${tipoVer}` : '';
    api.get(`/priorizacion/municipio/${territorioId}${parametroAnio}`)
      .then(r => setResumenMunicipio(r.data.data))
      .catch(() => setResumenMunicipio(null))
      .finally(() => setCargandoResumen(false));
  }, [mostrarResumenMunicipio, territorioTipo, territorioId, anio, tipoVer]);
  const [filtroPartido, setFiltroPartido] = useState('todos');
  const promovidosFiltrados = useMemo(() => {
    if (filtroPartido === 'todos') return promovidosConPosicion;
    return promovidosConPosicion.filter((p) => p.partido === filtroPartido);
  }, [promovidosConPosicion, filtroPartido]);
  const [modoColoreado, setModoColoreado] = useState('partido');
  // 🆕 MAPA POR ESTRUCTURA — cada sección con el color de su responsable
  // (o de su rama). Se carga solo cuando se elige ese modo.
  const [nivelEstructura, setNivelEstructura] = useState('responsable'); // 'responsable' | 'rama'
  const [mapaEstructura, setMapaEstructura] = useState(null);
  const [errorEstructura, setErrorEstructura] = useState('');
  useEffect(() => {
    if (modoColoreado !== 'estructura') return;
    setErrorEstructura('');
    api.get('/estructura/mapa-por-estructura', { params: { nivel: nivelEstructura } })
      .then((r) => { setMapaEstructura(r.data.data); if (!r.data.data) setErrorEstructura('Esta vista es para coordinadores y mandos.'); })
      .catch(() => setErrorEstructura('No se pudo cargar. Revisa tu conexión.'));
  }, [modoColoreado, nivelEstructura]);
  const estructuraPorSeccion = mapaEstructura?.por_seccion || {};
  const [prioridadPorSeccion, setPrioridadPorSeccion] = useState({});
  // 🆕 Competencia histórica: cada sección clasificada con TODAS las
  // elecciones cargadas (bastión / ventaja / disputa). Se pide una vez.
  const [competencia, setCompetencia] = useState({});
  const [eleccionesCompetencia, setEleccionesCompetencia] = useState([]);
  useEffect(() => {
    api.get('/priorizacion/competencia')
      .then(r => { setCompetencia(r.data.data || {}); setEleccionesCompetencia(r.data.elecciones || []); })
      .catch(() => { setCompetencia({}); setEleccionesCompetencia([]); });
  }, [estadoId]);
  const [densidadPorSeccion, setDensidadPorSeccion] = useState({});
  // 🆕 Total real de promovidos — incluye a los que no tienen sección
  // vinculada. Antes, este panel sumaba SOLO lo que aparecía en
  // densidadPorSeccion (que por diseño excluye a quien no tiene
  // sección), y por eso mostraba un número más bajo que el
  // "Concentrado General" — no era un error de datos, dos cuentas
  // distintas nada más. Ahora ambos coinciden.
  const [totalRealPromovidos, setTotalRealPromovidos] = useState(null);
  const resumenCampana = useMemo(() => {
    const filas = Object.values(densidadPorSeccion);
    return {
      totalPromovidos: totalRealPromovidos ?? filas.reduce((s, f) => s + f.total, 0),
      si_va: filas.reduce((s, f) => s + f.si_va, 0),
      no_va: filas.reduce((s, f) => s + f.no_va, 0),
      sin_definir: filas.reduce((s, f) => s + f.sin_definir, 0),
      seccionesConTrabajo: Object.keys(densidadPorSeccion).length,
    };
  }, [densidadPorSeccion, totalRealPromovidos]);
  useEffect(() => {
    if (modoColoreado !== 'campana') return;
    api.get('/priorizacion/densidad-promovidos').then(r => {
      const mapa = {};
      r.data.data.forEach((f) => { mapa[f.seccion] = { total: parseInt(f.total), si_va: parseInt(f.si_va), no_va: parseInt(f.no_va), sin_definir: parseInt(f.sin_definir) }; });
      setDensidadPorSeccion(mapa);
      setTotalRealPromovidos(r.data.total_real ?? null);
    }).catch(() => { setDensidadPorSeccion({}); setTotalRealPromovidos(null); });
  }, [modoColoreado]);
  useEffect(() => {
    if (modoColoreado !== 'prioridad') return;
    api.get('/priorizacion').then(r => {
      const mapa = {};
      r.data.data.forEach((f) => { mapa[f.seccion] = f; });
      setPrioridadPorSeccion(mapa);
    }).catch(() => setPrioridadPorSeccion({}));
  }, [modoColoreado]);
  const COLOR_PRIORIDAD = {
    critica: '#dc2626', recuperable: '#f97316', disputa: '#eab308', consolidar: '#10b981', perdida: '#475569',
  };
  const LABEL_PRIORIDAD = {
    critica: '🔴 Crítica', recuperable: '🟠 Recuperable', disputa: '🟡 Disputa', consolidar: '🟢 Consolidar', perdida: '⚫ Sin esperanza',
  };
  const [mostrarCobertura, setMostrarCobertura] = useState(false);
  // 🆕 Antes solo guardaba "cubiertas o no" (binario, solo cambiaba
  // el borde) — ahora guarda la clasificación completa de 4 colores
  // del endpoint dedicado (verde/amarillo/rojo/gris).
  const [coberturaClasificacion, setCoberturaClasificacion] = useState({});
  useEffect(() => {
    if (!mostrarCobertura) return;
    api.get('/estructura/cobertura-mapa').then(r => setCoberturaClasificacion(r.data.data)).catch(() => setCoberturaClasificacion({}));
  }, [mostrarCobertura]);
  const [activos, setActivos] = useState([]);
  const [conteoActivos, setConteoActivos] = useState(0);
  const [capaActivos, setCapaActivos] = useState(false);
  useEffect(() => {
    // 🆕 Ya no se cargan activos tipo "ine_representante" en esta capa
    // — esa figura ahora vive únicamente como representante/suplente
    // de cada Casilla, no como un punto de Activos separado y
    // duplicado. Los que ya existían de antes simplemente no se
    // muestran más aquí (los datos siguen intactos en tu base, por
    // si algún día se necesitan).
    api.get('/activos?contar=1').then(r => setConteoActivos(r.data.total)).catch(() => {});
  }, []);
  // 🆕 LA CORRECCIÓN REAL — antes se pedían TODOS los activos
  // completos (con foto, ubicación, historial) nada más para mostrar
  // un número junto al checkbox, aunque casi nadie prende esta capa.
  // Ahora arriba solo se pide el conteo (rápido), y aquí se cargan
  // los datos completos SOLO la primera vez que de verdad se activa.
  useEffect(() => {
    if (!capaActivos || activos.length > 0) return;
    api.get('/activos').then(r => setActivos(r.data.data.filter(a => a.lat && a.lng && a.tipo !== 'ine_representante'))).catch(() => setActivos([]));
  }, [capaActivos]);
  const ICONO_ACTIVO = { espectacular: '📺', barda: '🧱', manta: '🎏', utilitario: '👕' };
  const iconoActivo = (tipo) => new L.DivIcon({
    className: '',
    html: `<div style="font-size:18px;filter:drop-shadow(0 1px 3px rgba(0,0,0,.7))">${ICONO_ACTIVO[tipo] || '📍'}</div>`,
    iconSize: [22, 22],
  });
  const [incidencias, setIncidencias] = useState([]);
  const [capaIncidencias, setCapaIncidencias] = useState(false);
  const [conteoIncidencias, setConteoIncidencias] = useState(0);
  useEffect(() => {
    api.get('/incidencias?contar=1').then(r => setConteoIncidencias(r.data.total)).catch(() => {});
  }, []);
  useEffect(() => {
    if (!capaIncidencias || incidencias.length > 0) return;
    api.get('/incidencias').then(r => setIncidencias(r.data.data.filter(i => i.lat && i.lng && i.estado === 'activa'))).catch(() => setIncidencias([]));
  }, [capaIncidencias]);
  const ICONO_URGENCIA = { urgente: '#dc2626', alta: '#f97316', media: '#eab308', baja: '#64748b' };
  const iconoIncidencia = (urgencia) => new L.DivIcon({
    className: '',
    html: `<div style="width:16px;height:16px;background:${ICONO_URGENCIA[urgencia]};border:2px solid white;border-radius:50% 50% 50% 0;transform:rotate(-45deg);box-shadow:0 1px 4px rgba(0,0,0,.6)"></div>`,
    iconSize: [16, 16],

  });
  const [caceria, setCaceria] = useState([]);
  const [capaCaceria, setCapaCaceria] = useState(false);
  useEffect(() => {
    if (!capaCaceria) return;
    api.get('/dia-eleccion/caceria').then(r => setCaceria(r.data.data)).catch(() => setCaceria([]));
  }, [capaCaceria]);
  const caceriaConPosicion = useMemo(() => {
    return caceria.map((p) => {
      const centro = centroidesSeccion[p.seccion_numero];
      if (!centro) return null;
      const jitter = () => (Math.random() - 0.5) * 0.003;
      return { ...p, _lat: centro[0] + jitter(), _lng: centro[1] + jitter() };
    }).filter(Boolean);
  }, [caceria, centroidesSeccion]);
  const iconoCaceria = new L.DivIcon({
    className: '',
    html: `<div style="width:12px;height:12px;background:#dc2626;border:2px solid white;border-radius:50%;box-shadow:0 0 0 4px rgba(220,38,38,.3)"></div>`,
    iconSize: [12, 12],
  });
  const [confirmados, setConfirmados] = useState([]);
  const [capaConfirmados, setCapaConfirmados] = useState(false);
  useEffect(() => {
    if (!capaConfirmados) return;
    api.get('/dia-eleccion/confirmados').then(r => setConfirmados(r.data.data)).catch(() => setConfirmados([]));
  }, [capaConfirmados]);
  const confirmadosConPosicion = useMemo(() => {
    return confirmados.map((p) => {
      const centro = centroidesSeccion[p.seccion_numero];
      if (!centro) return null;
      const jitter = () => (Math.random() - 0.5) * 0.003;
      return { ...p, _lat: centro[0] + jitter(), _lng: centro[1] + jitter() };
    }).filter(Boolean);
  }, [confirmados, centroidesSeccion]);
  const iconoConfirmado = new L.DivIcon({
    className: '',
    html: `<div style="width:12px;height:12px;background:#22c55e;border:2px solid white;border-radius:50%;box-shadow:0 0 0 4px rgba(34,197,94,.3)"></div>`,
    iconSize: [12, 12],
  });
  const [casillas, setCasillas] = useState([]);
  const [conteoCasillas, setConteoCasillas] = useState(0);
  const [capaCasillas, setCapaCasillas] = useState(false);
  const [encuestasDisponibles, setEncuestasDisponibles] = useState([]);
  const [encuestaSeleccionada, setEncuestaSeleccionada] = useState('');
  const [respuestasEncuesta, setRespuestasEncuesta] = useState([]);
  const [capaEncuestas, setCapaEncuestas] = useState(false);
  useEffect(() => {
    if (!capaEncuestas) return;
    api.get('/encuestas').then(r => {
      setEncuestasDisponibles(r.data.data);
      if (!encuestaSeleccionada && r.data.data[0]) setEncuestaSeleccionada(r.data.data[0].id);
    });
  }, [capaEncuestas]);
  useEffect(() => {
    if (!capaEncuestas || !encuestaSeleccionada) return;
    api.get(`/encuestas/${encuestaSeleccionada}/mapa`).then(r => setRespuestasEncuesta(r.data.data)).catch(() => setRespuestasEncuesta([]));
  }, [capaEncuestas, encuestaSeleccionada]);
  const iconoRespuestaEncuesta = new L.DivIcon({
    className: '', html: `<div style="font-size:16px;filter:drop-shadow(0 1px 2px rgba(0,0,0,.7))">📋</div>`, iconSize: [18, 18],
  });
  useEffect(() => {
    api.get('/dia-eleccion/casillas?contar=1').then(r => setConteoCasillas(r.data.total)).catch(() => {});
  }, []);
  const cargarCasillas = () => api.get('/dia-eleccion/casillas').then(r => setCasillas(r.data.data.filter(c => c.lat && c.lng))).catch(() => setCasillas([]));
  // 🆕 Mismo patrón — datos completos solo la primera vez que se
  // activa la capa, no desde que abres el mapa.
  useEffect(() => {
    if (!capaCasillas || casillas.length > 0) return;
    cargarCasillas();
  }, [capaCasillas]);
  // 🆕 Al arrastrar el pin de una casilla, se guarda su nueva
  // ubicación real — endpoint dedicado, así nunca arriesga borrar al
  // representante/suplente ya asignados por moverla de lugar.
  const moverCasilla = async (id, lat, lng) => {
    await api.patch(`/dia-eleccion/casillas/${id}/posicion`, { lat, lng });
    cargarCasillas();
  };
  const iconoCasilla = (conRepresentante) => new L.DivIcon({
    className: '',
    html: `<div style="font-size:18px;filter:drop-shadow(0 1px 3px rgba(0,0,0,.7));cursor:grab">${conRepresentante ? '🗳️' : '❗'}</div>`,
    iconSize: [22, 22],
  });
  const [capaPulso, setCapaPulso] = useState(false);
  const [seccionesActivas7d, setSeccionesActivas7d] = useState(new Set());
  useEffect(() => {
    if (!capaPulso) return;
    // 🆕 VELOCIDAD — ya no se vuelve a descargar la lista: se usa la que
    // el mapa ya tiene en memoria.
    const haceUnaSemana = Date.now() - 7 * 86400000;
    const activas = new Set();
    promovidos.forEach((p) => {
      const fechaRef = p.ultimo_contacto || p.creado_en;
      if (fechaRef && new Date(fechaRef).getTime() > haceUnaSemana && p.seccion_numero) {
        activas.add(p.seccion_numero);
      }
    });
    setSeccionesActivas7d(activas);
  }, [capaPulso, promovidos]);
  const [eventosAgenda, setEventosAgenda] = useState([]);
  const [conteoAgenda, setConteoAgenda] = useState(0);
  const [capaAgenda, setCapaAgenda] = useState(false);
  useEffect(() => {
    api.get('/agenda?contar=1').then(r => setConteoAgenda(r.data.total)).catch(() => {});
  }, []);
  // 🆕 Mismo patrón — datos completos solo cuando se activa la capa.
  useEffect(() => {
    if (!capaAgenda || eventosAgenda.length > 0) return;
    api.get('/agenda').then(r => setEventosAgenda(r.data.data.filter(e => e.lat && e.lng))).catch(() => setEventosAgenda([]));
  }, [capaAgenda]);
  const ICONO_EVENTO = { evento: '🎪', reunion: '👥', recorrido: '🚶', entrevista: '🎤' };
  const iconoEvento = (tipo) => new L.DivIcon({
    className: '',
    html: `<div style="font-size:18px;filter:drop-shadow(0 1px 3px rgba(0,0,0,.7))">${ICONO_EVENTO[tipo] || '📅'}</div>`,
    iconSize: [22, 22],
  });
  // 🆕 Capa "Promotores en campo" — la última ubicación GPS conocida
  // de cada promotor (reusa el dato de verificación de campo, ya
  // capturado al guardar un promovido — no pide nada nuevo). Es un
  // dato ligero de por sí (máximo 1 fila por promotor), así que se
  // carga directo, sin el patrón de "conteo primero" de las capas
  // pesadas de arriba.
  const [promotoresUbicacion, setPromotoresUbicacion] = useState([]);
  const [capaPromotores, setCapaPromotores] = useState(false);
  useEffect(() => {
    api.get('/promovidos/ubicaciones-promotores').then(r => setPromotoresUbicacion(r.data.data)).catch(() => setPromotoresUbicacion([]));
  }, []);
  const iconoPromotor = () => new L.DivIcon({
    className: '',
    html: `<div style="font-size:18px;filter:drop-shadow(0 1px 3px rgba(0,0,0,.7))">🧍</div>`,
    iconSize: [20, 20],
  });
  // 🆕 CORRECCIÓN — esta línea se había borrado por accidente al
  // agregar la capa de promotores en un mensaje anterior. Sin ella,
  // el botón "➕" del mapa (para agregar puntos) tronaba la pantalla
  // completa, porque usaba una variable que ya no existía.
  const [menuAgregarAbierto, setMenuAgregarAbierto] = useState(false);
  const [tipoColocando, setTipoColocando] = useState(null);
  const [puntoNuevo, setPuntoNuevo] = useState(null);
  const [posicionConfirmada, setPosicionConfirmada] = useState(false);
  const [formPunto, setFormPunto] = useState({});
  const TIPOS_PUNTO = [
    { id: 'barda', ic: '🧱', label: 'Barda' },
    { id: 'espectacular', ic: '📺', label: 'Espectacular' },
    { id: 'manta', ic: '🎏', label: 'Manta/Lona' },
    { id: 'utilitario', ic: '👕', label: 'Material (playeras, etc)' },
    { id: 'evento', ic: '📅', label: 'Evento/Reunión' },
    { id: 'promovido', ic: '🤝', label: 'Promovido' },
    { id: 'casilla', ic: '🗳️', label: 'Ubicación de casilla' },
  ];
  const iniciarColocacion = (tipo) => {
    setTipoColocando(tipo);
    setMenuAgregarAbierto(false);
    setFormPunto({});
    const centro = mapRef.current?.getCenter();
    setPuntoNuevo(centro ? { lat: centro.lat, lng: centro.lng } : { lat: 19.32, lng: -98.24 });
  };
  const cancelarColocacion = () => {
    setTipoColocando(null);
    setPuntoNuevo(null);
    setPosicionConfirmada(false);
    setFormPunto({});
  };
  const guardarPunto = async () => {
    if (!puntoNuevo) return;
    try {
      if (tipoColocando === 'evento') {
        await api.post('/agenda', {
          titulo: formPunto.titulo, tipo: formPunto.tipoEvento || 'evento',
          fecha_inicio: formPunto.fecha_inicio, lugar: formPunto.lugar || '',
          lat: puntoNuevo.lat, lng: puntoNuevo.lng,
        });
        api.get('/agenda').then(r => setEventosAgenda(r.data.data.filter(e => e.lat && e.lng)));
      } else if (tipoColocando === 'casilla') {
        await api.post('/dia-eleccion/casillas', {
          seccion_numero: parseInt(formPunto.seccion_numero), numero: formPunto.numero_casilla || 'B',
          direccion: formPunto.direccion || '', lat: puntoNuevo.lat, lng: puntoNuevo.lng,
        });
        api.get('/dia-eleccion/casillas').then(r => setCasillas(r.data.data.filter(c => c.lat && c.lng)));
      } else if (tipoColocando === 'promovido') {
        await api.post('/promovidos', {
          nombre: formPunto.nombre, telefono: formPunto.telefono,
          lat: puntoNuevo.lat, lng: puntoNuevo.lng, consentimiento: true,
        });
        api.get('/promovidos/para-mapa').then(r => setPromovidos(r.data.data));
      } else {
        await api.post('/activos', {
          tipo: tipoColocando, direccion: formPunto.direccion || '',
          empresa: formPunto.empresa, costo: formPunto.costo ? parseFloat(formPunto.costo) : undefined,
          cantidad: formPunto.cantidad ? parseInt(formPunto.cantidad) : undefined,
          nombre_rep: formPunto.nombre_rep, telefono_rep: formPunto.telefono_rep,
          lat: puntoNuevo.lat, lng: puntoNuevo.lng,
        });
        api.get('/activos').then(r => setActivos(r.data.data.filter(a => a.lat && a.lng)));
      }
      cancelarColocacion();
    } catch (e) {
      alert('Error al guardar: ' + (e.response?.data?.error || e.message));
    }
  };
  const [caminatas, setCaminatas] = useState([]);
  const [capaCaminatas, setCapaCaminatas] = useState(true);
  const [dibujandoCaminata, setDibujandoCaminata] = useState(false);
  const [puntosCaminata, setPuntosCaminata] = useState([]);
  const [formCaminataAbierto, setFormCaminataAbierto] = useState(false);
  const [guardandoCaminata, setGuardandoCaminata] = useState(false);
  const [formCaminata, setFormCaminata] = useState({
    titulo: '', calle_inicio: '', calle_fin: '', calles_intermedias: '', acompanantes: '', fecha: '', agregar_a_agenda: true,
  });
  const [caminataActiva, setCaminataActiva] = useState(null);
  const cargarCaminatas = () => api.get('/caminatas').then((r) => setCaminatas(r.data.data)).catch(() => setCaminatas([]));
  useEffect(() => { cargarCaminatas(); }, []);
  const iniciarTrazoCaminata = () => {
    setDibujandoCaminata(true);
    setPuntosCaminata([]);
    setMenuAgregarAbierto(false);
  };
  const agregarPuntoCaminata = (lat, lng) => {
    setPuntosCaminata((prev) => [...prev, { lat, lng }]);
  };
  const deshacerUltimoPuntoCaminata = () => {
    setPuntosCaminata((prev) => prev.slice(0, -1));
  };
  const cancelarTrazoCaminata = () => {
    setDibujandoCaminata(false);
    setPuntosCaminata([]);
    setFormCaminataAbierto(false);
    setFormCaminata({ titulo: '', calle_inicio: '', calle_fin: '', calles_intermedias: '', acompanantes: '', fecha: '', agregar_a_agenda: true });
  };
  const finalizarTrazoCaminata = () => {
    if (puntosCaminata.length < 2) return;
    setDibujandoCaminata(false);
    setFormCaminataAbierto(true);
  };
  const guardarCaminata = async () => {
    setGuardandoCaminata(true);
    try {
      const { data } = await api.post('/caminatas', {
        ...formCaminata,
        seccion_id: seccionActiva || undefined,
        puntos: puntosCaminata,
        fecha: formCaminata.fecha || undefined,
      });
      if (data.pegado_a_calles === false) {
        alert('⚠️ La ruta se guardó, pero no se pudo conectar con el servicio de calles — se usó una línea recta entre tus puntos. Verifica que la llave de OpenRouteService esté bien configurada en el servidor.');
      }
      cancelarTrazoCaminata();
      cargarCaminatas();
    } catch (e) {
      alert('Error al guardar la caminata: ' + (e.response?.data?.error || e.message));
    }
    setGuardandoCaminata(false);
  };
  const borrarCaminata = async (id) => {
    if (!confirm('¿Borrar esta caminata? Si se agregó a la Agenda, también se quita de ahí.')) return;
    await api.delete(`/caminatas/${id}`);
    setCaminataActiva(null);
    cargarCaminatas();
  };
  const coordenadasParaPolyline = (geojson) => {
    if (!geojson?.coordinates) return [];
    return geojson.coordinates.map(([lng, lat]) => [lat, lng]);
  };
  const [modoSectorizacion, setModoSectorizacion] = useState(false);
  const [seccionesSeleccionadas, setSeccionesSeleccionadas] = useState(new Set());
  const [coordinadores, setCoordinadores] = useState([]);
  const [zonasAsignadas, setZonasAsignadas] = useState([]);
  useEffect(() => {
    if (!modoSectorizacion) return;
    api.get('/estructura').then(r => setCoordinadores(r.data.data.filter(u => u.rol !== 'promotor')));
    api.get('/zonas').then(r => setZonasAsignadas(r.data.data));
  }, [modoSectorizacion]);
  const alClickSeccion = (numero) => {
    if (!modoSectorizacion) { setSeccionActiva(numero); return; }
    setSeccionesSeleccionadas((prev) => {
      const nuevo = new Set(prev);
      nuevo.has(numero) ? nuevo.delete(numero) : nuevo.add(numero);
      return nuevo;
    });
  };
  const asignarZona = async (usuarioId) => {
    if (seccionesSeleccionadas.size === 0) return;
    const { data } = await api.post('/zonas/asignar', { usuario_id: usuarioId, secciones: [...seccionesSeleccionadas] });
    alert(`✅ ${data.asignadas} secciones asignadas`);
    setSeccionesSeleccionadas(new Set());
    api.get('/zonas').then(r => setZonasAsignadas(r.data.data));
  };
  const seccionAsignadaA = useMemo(() => {
    const mapa = {};
    zonasAsignadas.forEach((z) => { mapa[z.seccion_numero] = z.usuario_nombre; });
    return mapa;
  }, [zonasAsignadas]);
  const ESTADO_CASA_COLOR = {
    sin_visitar: '#64748b', visitado: '#3b82f6', promovido: '#10b981', competencia: '#ef4444', no_toco: '#f59e0b',
  };
  const ESTADO_CASA_LABEL = {
    sin_visitar: 'Sin visitar', visitado: 'Visitada', promovido: '✅ Promovido', competencia: '🚩 Competencia', no_toco: 'No tocó',
  };
  const cicloEstado = async (casa) => {
    const orden = ['sin_visitar', 'visitado', 'promovido', 'competencia', 'no_toco'];
    const siguiente = orden[(orden.indexOf(casa.estado) + 1) % orden.length];
    const body = siguiente === 'competencia'
      ? { estado: siguiente, partido_competencia: prompt('¿De qué partido es esta casa? (ej: pan, pri, morena)') || 'otro' }
      : { estado: siguiente };
    const { data } = await api.patch(`/casas/${casa.id}`, body);
    setCasas((prev) => prev.map((c) => (c.id === casa.id ? data.data : c)));
  };
  const iconoCasa = (estado) => new L.DivIcon({
    className: '',
    html: `<div style="width:10px;height:10px;background:${ESTADO_CASA_COLOR[estado]};border:1.5px solid white;box-shadow:0 1px 3px rgba(0,0,0,.6);border-radius:2px"></div>`,
    iconSize: [10, 10],
  });
  const iniciarArrastre = (e) => {
    arrastrando.current = { startX: e.clientX - panelPos.x, startY: e.clientY - panelPos.y };
    const mover = (ev) => {
      setPanelPos({ x: ev.clientX - arrastrando.current.startX, y: ev.clientY - arrastrando.current.startY });
    };
    const soltar = () => {
      document.removeEventListener('mousemove', mover);
      document.removeEventListener('mouseup', soltar);
    };
    document.addEventListener('mousemove', mover);
    document.addEventListener('mouseup', soltar);
  };
  const iniciarArrastreCampana = (e) => {
    arrastrandoCampana.current = { startX: e.clientX - panelCampanaPos.x, startY: e.clientY - panelCampanaPos.y };
    const mover = (ev) => {
      setPanelCampanaPos({ x: ev.clientX - arrastrandoCampana.current.startX, y: ev.clientY - arrastrandoCampana.current.startY });
    };
    const soltar = () => {
      document.removeEventListener('mousemove', mover);
      document.removeEventListener('mouseup', soltar);
    };
    document.addEventListener('mousemove', mover);
    document.addEventListener('mouseup', soltar);
  };
  const seccionesFiltradas = useMemo(() => {
    if (!geoSecciones) return null;
    if (!territorioTipo || territorioTipo === 'estatal') return geoSecciones;

    // 🆕 SOLUCIÓN DEFINITIVA — el filtro ahora funciona sin importar
    // en qué forma lleguen los datos:
    //  · Si el municipio llega como NÚMERO (13) — compara números.
    //  · Si llega como TEXTO ("13") — también compara bien.
    //  · Si llega como NOMBRE ("Huamantla") — lo resuelve contra el
    //    catálogo de municipios que ya se carga en esta pantalla.
    // Esto evita depender de que el servidor mande exactamente un
    // formato — que fue justo lo que rompió el mapa en celular,
    // mientras en computadora seguía funcionando.
    const nombreDelTerritorio = nombresMunicipios?.[territorioId];

    const coincide = (valorEnLosDatos, valorBuscado) => {
      if (valorEnLosDatos === null || valorEnLosDatos === undefined) return false;
      // Comparación numérica (cubre 13 y "13" por igual)
      if (Number(valorEnLosDatos) === Number(valorBuscado)) return true;
      // Comparación por nombre (cubre "Huamantla" contra el nombre real de ese municipio)
      if (nombreDelTerritorio && String(valorEnLosDatos).trim().toLowerCase() === String(nombreDelTerritorio).trim().toLowerCase()) return true;
      return false;
    };

    const filtradas = geoSecciones.features.filter(f => {
      if (territorioTipo === 'municipio') return coincide(f.properties.municipio, territorioId);
      if (territorioTipo === 'seccion') return coincide(f.properties.seccion, territorioId);
      if (territorioTipo === 'distrito_local') return coincide(f.properties.distrito_local, territorioId);
      if (territorioTipo === 'distrito_federal') return coincide(f.properties.distrito_federal, territorioId);
      return true;
    });

    // Respaldo de seguridad — si aun así el filtro deja 0 secciones,
    // es preferible mostrar TODO el estado que dejar el mapa en
    // blanco (que fue exactamente lo que pasó en la presentación).
    if (filtradas.length === 0 && geoSecciones.features.length > 0) {
      console.warn('⚠️ El filtro de territorio no encontró coincidencias — mostrando el estado completo como respaldo.');
      return geoSecciones;
    }
    return { ...geoSecciones, features: filtradas };
  }, [geoSecciones, territorioTipo, territorioId, nombresMunicipios]);

  // 🆕 Centro real de TU territorio — antes el mapa siempre abría
  // centrado en el mismo punto fijo de Apizaco, sin importar el
  // municipio o distrito real de la campaña, obligando a buscarlo a
  // mano cada vez. Ahora se calcula el centro promedio de las
  // secciones que ya filtramos arriba (las propias de tu campaña).
  const centroCampana = useMemo(() => {
    if (!seccionesFiltradas || seccionesFiltradas.features.length === 0) return null;
    let sumaLat = 0, sumaLng = 0, totalPuntos = 0;
    seccionesFiltradas.features.forEach((f) => {
      const anillo = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates[0]?.[0];
      if (!anillo) return;
      anillo.forEach(([lng, lat]) => { sumaLat += lat; sumaLng += lng; totalPuntos++; });
    });
    if (totalPuntos === 0) return null;
    return [sumaLat / totalPuntos, sumaLng / totalPuntos];
  }, [seccionesFiltradas]);

  // 🆕 Leyenda del mapa por estructura: quién es cada color y cuánto cubre.
  const leyendaEstructura = (
    <div className="p-3 pt-2 space-y-2">
      <div className="grid grid-cols-2 gap-1.5">
        {[['responsable', 'Por responsable'], ['rama', 'Por rama']].map(([clave, texto]) => (
          <button key={clave} type="button" onClick={() => setNivelEstructura(clave)} aria-pressed={nivelEstructura === clave}
            className={`py-2 rounded-lg text-[11px] font-bold ${nivelEstructura === clave ? 'bg-slate-600 text-white' : 'bg-slate-800 text-slate-400'}`}>{texto}</button>
        ))}
      </div>
      {errorEstructura && <p className="text-[11px] text-amber-300">{errorEstructura}</p>}
      {!mapaEstructura && !errorEstructura && <p className="text-[11px] text-slate-500">⏳ Cargando...</p>}
      {mapaEstructura && (
        <>
          <div className="text-[11px] text-slate-300">
            <strong className="text-white">{mapaEstructura.con_responsable}</strong> de {mapaEstructura.total_secciones} secciones con responsable ({mapaEstructura.cobertura_pct}%)
            {mapaEstructura.sin_responsable > 0 && <span className="text-red-400"> · {mapaEstructura.sin_responsable} sin nadie</span>}
          </div>
          {mapaEstructura.leyenda.length === 0 ? (
            <p className="text-[11px] text-slate-500">Todavía no hay secciones asignadas. Asígnalas con "Sectorización" en este mapa o desde Estructura.</p>
          ) : (
            <div className="space-y-1 max-h-48 overflow-y-auto">
              {mapaEstructura.leyenda.map((l) => (
                <div key={l.id} className="flex items-center gap-1.5 text-[11px] text-slate-200">
                  <span className="w-3.5 h-3.5 rounded flex-shrink-0" style={{ background: l.color }} />
                  <span className="min-w-0 truncate flex-1">{l.nombre}</span>
                  <span className="text-slate-400 flex-shrink-0">{l.secciones}</span>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <span className="w-3.5 h-3.5 rounded flex-shrink-0 border border-slate-600" style={{ background: '#475569', opacity: 0.5 }} />
            Sin responsable
          </div>
          {mapaEstructura.colores_repetidos && <p className="text-[10px] text-slate-500">Hay más personas que colores: algunos se repiten. Pasa el dedo o el cursor sobre la sección para ver el nombre.</p>}
        </>
      )}
    </div>
  );

  const estiloSeccion = (feature) => {
    const num = feature.properties.seccion;
    const resultado = resultados[num];
    const esSeleccionada = seccionActiva === num;
    let colorRelleno = '#3730a3';
    let opacidad = 0.35;
    let colorBorde = null;
    let grosorBorde = null;
    if (modoCapa === 'senaduria') {
      const esActivo = territorioActivo?.tipo === 'senaduria';
      colorBorde = esActivo ? '#ffffff' : '#7c3aed';
      grosorBorde = esActivo ? 2.5 : 1.2;
      colorRelleno = '#7c3aed';
      opacidad = esActivo ? Math.min(0.95, intensidadTerritorial + 0.25) : intensidadTerritorial;
    } else if (modoCapa !== 'secciones') {
      const numTerritorio = feature.properties[modoCapa];
      const hue = numTerritorio != null ? (numTerritorio * 47) % 360 : 0;
      const esTerritorioActivo = territorioActivo?.tipo === modoCapa && territorioActivo?.numero === numTerritorio;
      colorBorde = esTerritorioActivo ? '#ffffff' : `hsl(${hue}, 70%, 55%)`;
      grosorBorde = esTerritorioActivo ? 3 : 1.2;
      colorRelleno = `hsl(${hue}, 75%, 50%)`;
      opacidad = esTerritorioActivo ? Math.min(0.95, intensidadTerritorial + 0.25) : intensidadTerritorial;
    }
    if (modoCapa === 'secciones') {
      if (coloreadoActivo && modoColoreado === 'competencia') {
        const c = competencia[num];
        if (c) {
          if (c.t === 'disputa') { colorRelleno = '#cbd5e1'; opacidad = 0.7; }
          else { colorRelleno = PARTIDOS[c.g]?.color || '#64748b'; opacidad = c.t === 'bastion' ? 0.8 : 0.35; }
        } else { opacidad = 0.08; }
      } else if (coloreadoActivo && modoColoreado === 'prioridad') {
        const prio = prioridadPorSeccion[num];
        if (prio) { colorRelleno = COLOR_PRIORIDAD[prio.prioridad] || colorRelleno; opacidad = 0.55; }
      } else if (coloreadoActivo && modoColoreado === 'campana') {
        const densidad = densidadPorSeccion[num];
        const total = densidad?.total || 0;
        if (total === 0) {
          colorRelleno = '#334155'; opacidad = 0.35;
        } else {
          const intensidad = Math.min(total / 15, 1);
          colorRelleno = `hsl(160, 70%, ${45 - intensidad * 20}%)`;
          opacidad = 0.4 + intensidad * 0.4;
        }
      } else if (coloreadoActivo && modoColoreado === 'estructura') {
        // Color de la persona responsable; gris tenue si la sección no tiene a nadie.
        const dueno = estructuraPorSeccion[num];
        if (dueno) { colorRelleno = dueno.color; opacidad = 0.65; }
        else { colorRelleno = '#475569'; opacidad = 0.18; }
      } else if (coloreadoActivo && resultado?.ganador) {
        colorRelleno = PARTIDOS[resultado.ganador]?.color || colorRelleno;
        opacidad = 0.55;
      }
    }
    if (capaPulso) {
      colorRelleno = seccionesActivas7d.has(num) ? '#22c55e' : '#3f3f46';
      opacidad = seccionesActivas7d.has(num) ? 0.5 : 0.6;
    }
    // 🆕 Cobertura de estructura — 4 colores completos, no solo
    // borde rojo binario. GRIS (sin dato) se deja como el color base
    // sin tocar, ya que "gris" significa "no se puede evaluar", no
    // "se pinta gris forzado" (evita inventar información).
    const COLOR_COBERTURA = { verde: '#22c55e', amarillo: '#f59e0b', rojo: '#ef4444' };
    if (mostrarCobertura) {
      const clase = coberturaClasificacion[num];
      if (clase && COLOR_COBERTURA[clase]) {
        colorRelleno = COLOR_COBERTURA[clase];
        opacidad = 0.55;
      }
    }
    const sinCobertura = mostrarCobertura && coberturaClasificacion[num] === 'rojo';
    const seleccionadaParaZona = modoSectorizacion && seccionesSeleccionadas.has(num);
    const yaAsignada = modoSectorizacion && seccionAsignadaA[num];
    if (seleccionadaParaZona) {
      return { fillColor: '#a855f7', fillOpacity: 0.6, color: '#c084fc', weight: 3, opacity: 1 };
    }
    if (yaAsignada) {
      return { fillColor: '#0ea5e9', fillOpacity: 0.25, color: '#38bdf8', weight: 1.5, opacity: 0.8 };
    }
    return {
      fillColor: colorRelleno,
      fillOpacity: opacidad,
      color: colorBorde ?? (esSeleccionada ? '#fbbf24' : sinCobertura ? '#ef4444' : '#ffffff'),
      weight: colorBorde ? grosorBorde : (esSeleccionada ? 3 : sinCobertura ? 2 : 1),
      opacity: colorBorde ? 1 : (esSeleccionada ? 1 : sinCobertura ? 0.9 : 0.4),
      dashArray: !colorBorde && sinCobertura && !esSeleccionada ? '4,3' : null,
    };
  };
  const refEstiloSeccion = useRef(estiloSeccion);
  refEstiloSeccion.current = estiloSeccion;
  // 🆕 CORREGIDO — LA CAUSA REAL de "cambio el año de 2024 a 2021
  // (o de cualquier otro selector de color) y el mapa se queda
  // pintado igual". React-Leaflet dibuja el polígono de cada sección
  // UNA sola vez cuando se monta la capa <GeoJSON>; después de eso,
  // aunque la función `estiloSeccion` cambie en cada render (porque
  // `resultados`, `anio`, `modoColoreado`, etc. cambiaron), Leaflet
  // NO vuelve a preguntarle su color a cada polígono por sí solo —
  // hay que decírselo explícitamente con `.setStyle(...)`.
  // La capa de secciones ya se "remonta" completa (pierde y vuelve a
  // dibujar los ~626 polígonos) cuando cambian modoSectorizacion /
  // modoCapa / zonasAsignadas / territorioId (ver `key` de abajo) —
  // pero el AÑO y el modo de coloreado (Partido/Prioridad/Campaña)
  // nunca estaban en esa lista, así que nunca disparaban ese
  // remontaje ni ningún otro repintado.
  // La solución: en vez de forzar un remontaje completo (lento con
  // 626 polígonos — se notaría como un parpadeo cada vez que tocas
  // un año), se guarda una referencia directa a la capa dibujada y,
  // cada vez que algo que afecta el color cambia, se recorre
  // `eachLayer` y se le vuelve a aplicar su estilo actual a cada
  // polígono — instantáneo, sin redibujar geometría.
  const capaSeccionesRef = useRef(null);
  useEffect(() => {
    const capa = capaSeccionesRef.current;
    if (!capa || typeof capa.eachLayer !== 'function') return;
    capa.eachLayer((l) => {
      if (l.feature) l.setStyle(refEstiloSeccion.current(l.feature));
    });
  }, [
    anio, resultados, modoColoreado, coloreadoActivo, mapaEstructura,
    prioridadPorSeccion, densidadPorSeccion, competencia,
    mostrarCobertura, coberturaClasificacion,
    capaPulso, seccionesActivas7d, seccionActiva,
    modoSectorizacion, seccionesSeleccionadas, seccionAsignadaA,
  ]);
  // 🆕 LA CORRECCIÓN REAL — el manejador de clic de cada sección se
  // "graba" UNA sola vez cuando el mapa carga (Leaflet no lo vuelve a
  // ejecutar después). Sin esta referencia, el clic siempre recordaba
  // el valor de dibujandoCaminata de ESE momento (false) — por eso mi
  // corrección anterior no funcionaba en la práctica, aunque estaba
  // bien escrita. Con la referencia, siempre lee el valor actual.
  const refDibujandoCaminata = useRef(dibujandoCaminata);
  refDibujandoCaminata.current = dibujandoCaminata;
  const alPasarMouse = (feature, capa) => {
    capa.on({
      mouseover: (e) => {
        const estiloBase = refEstiloSeccion.current(feature);
        e.target.setStyle({
          ...estiloBase,
          weight: 2.5,
          fillOpacity: Math.min(0.9, estiloBase.fillOpacity + 0.2),
        });
        e.target.bringToFront();
      },
      mouseout: (e) => {
        e.target.setStyle(refEstiloSeccion.current(feature));
      },
      click: () => {
        // 🆕 Mientras se está trazando una caminata, el clic en el mapa
        // es SOLO para agregar el punto de la ruta (lo captura
        // CapturaTrazoCaminata) — antes, el polígono de la sección
        // debajo también abría su propia ficha técnica al mismo
        // tiempo, y esa interrupción hacía que pareciera que la ruta
        // "se perdía" a medio trazo.
        if (refDibujandoCaminata.current) return;
        if (modoCapa === 'secciones') { alClickSeccion(feature.properties.seccion); return; }
        if (modoCapa === 'senaduria') { setTerritorioActivo({ tipo: 'senaduria', numero: null }); return; }
        const numero = feature.properties[modoCapa];
        if (numero != null) setTerritorioActivo({ tipo: modoCapa, numero });
      },
    });
    const numero = feature.properties.seccion;
    const asignadaA = seccionAsignadaA[numero];
    let textoTooltip;
    if (modoCapa === 'senaduria') {
      textoTooltip = '🏅 Senaduría — todo el estado';
    } else if (modoCapa === 'municipio') {
      const numMuni = feature.properties.municipio;
      textoTooltip = `🏘️ ${nombresMunicipios[numMuni] || `Municipio ${numMuni}`}`;
    } else if (modoCapa === 'distrito_federal') {
      const numDF = feature.properties.distrito_federal;
      const cabecera = cabecerasDistritoFederal[numDF];
      textoTooltip = `🏛️ Distrito Federal ${numDF}${cabecera ? ` — ${cabecera}` : ''}`;
    } else if (modoCapa === 'distrito_local') {
      textoTooltip = `🏢 Distrito Local ${feature.properties.distrito_local}`;
    } else if (modoSectorizacion) {
      textoTooltip = asignadaA ? `Sección ${String(numero).padStart(3, '0')} — ya es de ${asignadaA}` : `Sección ${String(numero).padStart(3, '0')} — sin asignar`;
    } else if (modoColoreado === 'estructura' && coloreadoActivo) {
      const dueno = estructuraPorSeccion[numero];
      const etiqueta = String(numero).padStart(3, '0');
      if (!dueno) textoTooltip = `${etiqueta} — sin responsable`;
      else if (nivelEstructura === 'rama' && dueno.responsable !== dueno.nombre) textoTooltip = `${etiqueta} — ${dueno.responsable} (rama de ${dueno.nombre})`;
      else textoTooltip = `${etiqueta} — ${dueno.nombre}${dueno.responsables > 1 ? ` y ${dueno.responsables - 1} más` : ''}`;
    } else {
      textoTooltip = String(numero).padStart(3, '0');
    }
    // 🔒 Leaflet pinta el tooltip como HTML: se escapa el texto para que
    // un nombre con código escondido (ej. "<img onerror=...>") se vea
    // como texto y nunca se ejecute.
    capa.bindTooltip(escaparHTML(textoTooltip), {
      permanent: false, direction: 'center', className: 'etiqueta-seccion',
    });
  };
  const iconoPromovido = (partido, comprometido) => {
    const colorPartido = PARTIDOS[partido]?.color || '#94a3b8';
    const colorAnillo = COLOR_VA_A_VOTAR[comprometido] || COLOR_VA_A_VOTAR.null;
    return new L.DivIcon({
      className: '',
      html: `<div style="width:14px;height:14px;border-radius:50%;background:${colorPartido};border:2.5px solid ${colorAnillo};box-shadow:0 1px 4px rgba(0,0,0,.6)"></div>`,
      iconSize: [14, 14],
    });
  };
  const centroTlaxcala = [19.32, -98.24];
  return (
    <div className="relative w-full h-full bg-slate-950 overflow-hidden">
      {/* 🆕 DIAGNÓSTICO TEMPORAL — banner visible si algo falla, se
          puede leer directo desde el celular sin herramientas de
          desarrollador. Se quita una vez resuelta la causa real. */}
      {errorDiagnostico && (
        <div className="absolute top-0 left-0 right-0 z-[3000] bg-red-600 text-white text-[11px] p-3 break-words">
          {errorDiagnostico}
        </div>
      )}
      <MapContainer key={idMontajeMapa} center={centroTlaxcala} zoom={calcularZoomResponsive(11)} className="w-full h-full" zoomControl={false}>
        <ObservadorTamano />
        <LayersControl position="bottomleft">
          <LayersControl.BaseLayer name="🌙 Oscuro (recomendado de noche)">
            <TileLayer
              url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
              attribution='&copy; OpenStreetMap &copy; CARTO'
            />
          </LayersControl.BaseLayer>
          <LayersControl.BaseLayer checked name="🗺️ Calles (con nombres)">
            <TileLayer
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              attribution='&copy; OpenStreetMap'
            />
          </LayersControl.BaseLayer>
          <LayersControl.BaseLayer name="🛰️ Satelital">
            <TileLayer
              url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
              attribution='Tiles &copy; Esri'
            />
          </LayersControl.BaseLayer>
        </LayersControl>
        {seccionesFiltradas && (
          <GeoJSON
            ref={capaSeccionesRef}
            key={`${territorioId}-${modoSectorizacion}-${modoCapa}-${zonasAsignadas.length}-${modoColoreado === 'estructura' && coloreadoActivo ? `est-${nivelEstructura}-${mapaEstructura ? Object.keys(estructuraPorSeccion).length : 'x'}` : ''}`}
            data={seccionesFiltradas}
            style={estiloSeccion}
            onEachFeature={alPasarMouse}
          />
        )}
        {manzanas && manzanas.features.length > 0 && (
          <GeoJSON
            key={`manzanas-${seccionActiva}`}
            data={manzanas}
            style={(feat) => {
              // Cada AGEB (zona de varias manzanas) lleva un tono distinto.
              const color = colorDeAgeb(feat.properties.ageb);
              return {
                color: feat.properties.manzana === manzanaActiva ? '#fbbf24' : color,
                weight: feat.properties.manzana === manzanaActiva ? 2.5 : 1,
                fillColor: color, fillOpacity: feat.properties.manzana === manzanaActiva ? 0.03 : 0.12,
              };
            }}
            onEachFeature={(feat, capa) => {
              capa.on({ click: () => setManzanaActiva(feat.properties.manzana) });
              capa.bindTooltip(escaparHTML(textoManzana(feat.properties)), { direction: 'center' });
            }}
          />
        )}
        {casas.map((c) => (
          <Marker key={c.id} position={[c.lat, c.lng]} icon={iconoCasa(c.estado)}
            eventHandlers={{ click: () => cicloEstado(c) }}>
            <Popup>
              <div style={{ fontSize: 12 }}>
                <strong>{ESTADO_CASA_LABEL[c.estado]}</strong><br />
                {c.partido_competencia && <>Partido: {c.partido_competencia.toUpperCase()}<br /></>}
                {c.promovido_nombre && <>👤 {c.promovido_nombre}<br /></>}
                <em style={{ fontSize: 10, color: '#888' }}>Toca el punto para cambiar su estado</em>
              </div>
            </Popup>
          </Marker>
        ))}
        {capaAgenda && eventosAgenda.map((e) => (
          <Marker key={e.id} position={[e.lat, e.lng]} icon={iconoEvento(e.tipo)}>
            <Popup>
              <div style={{ fontSize: 12, minWidth: 160 }}>
                <strong>{ICONO_EVENTO[e.tipo]} {e.titulo}</strong><br />
                📅 {new Date(e.fecha_inicio).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' })}<br />
                {e.lugar && <>📍 {e.lugar}<br /></>}
                {e.seccion_numero && <>🗳️ Sección {e.seccion_numero}<br /></>}
                {e.descripcion && <span style={{ color: '#888' }}>{e.descripcion}<br /></span>}
                <span style={{ fontSize: 10, color: e.realizado ? '#10b981' : '#f59e0b', fontWeight: 'bold' }}>
                  {e.realizado ? '✅ Ya realizado' : '⏳ Pendiente'}
                </span>
              </div>
            </Popup>
          </Marker>
        ))}
        {capaPromotores && promotoresUbicacion.map((p) => (
          <Marker key={p.promotor_id} position={[p.lat, p.lng]} icon={iconoPromotor()}>
            <Popup>
              <div style={{ fontSize: 12, minWidth: 160 }}>
                <strong>🧍 {p.promotor_nombre}</strong><br />
                <span style={{ fontSize: 10, color: '#888' }}>
                  Última captura: {new Date(p.ultima_captura).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' })}
                </span>
              </div>
            </Popup>
          </Marker>
        ))}
        {capaIncidencias && incidencias.map((inc) => (
          <Marker key={inc.id} position={[inc.lat, inc.lng]} icon={iconoIncidencia(inc.urgencia)}>
            <Popup>
              <div style={{ fontSize: 12 }}>
                <strong>{inc.urgencia === 'urgente' ? '🚨' : '⚠️'} {inc.tipo.replace('_', ' ')}</strong><br />
                {inc.descripcion}<br />
                <em style={{ fontSize: 10, color: '#888' }}>{inc.reportado_por_nombre}</em>
              </div>
            </Popup>
          </Marker>
        ))}
        {capaCaceria && caceriaConPosicion.map((p) => (
          <Marker key={p.id} position={[p._lat, p._lng]} icon={iconoCaceria}>
            <Popup>
              <div style={{ fontSize: 12 }}>
                <strong>🎯 {p.nombre}</strong><br />
                Sección {p.seccion_numero}{p.telefono && ` · ${p.telefono}`}<br />
                <em style={{ fontSize: 10, color: '#888' }}>Confirmado, aún no ha votado</em>
              </div>
            </Popup>
          </Marker>
        ))}
        {capaConfirmados && confirmadosConPosicion.map((p) => (
          <Marker key={p.id} position={[p._lat, p._lng]} icon={iconoConfirmado}>
            <Popup>
              <div style={{ fontSize: 12 }}>
                <strong>✅ {p.nombre}</strong><br />
                Sección {p.seccion_numero}<br />
                <em style={{ fontSize: 10, color: '#888' }}>Ya votó{p.hora_voto && ` · ${new Date(p.hora_voto).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}`}</em>
              </div>
            </Popup>
          </Marker>
        ))}
        {capaEncuestas && respuestasEncuesta.map((r) => (
          <Marker key={r.id} position={[r.lat, r.lng]} icon={iconoRespuestaEncuesta}>
            <Popup>
              <div style={{ fontSize: 12 }}>
                📋 Respuesta {r.seccion_numero ? `· Sección ${r.seccion_numero}` : ''}<br />
                <em style={{ fontSize: 10, color: '#888' }}>{new Date(r.creado_en).toLocaleDateString('es-MX')}</em>
              </div>
            </Popup>
          </Marker>
        ))}
        {capaCasillas && casillas.map((c) => (
          <Marker key={c.id} position={[c.lat, c.lng]} icon={iconoCasilla(!!c.representante_id)}
            draggable={true}
            eventHandlers={{
              dragend: (e) => {
                const { lat, lng } = e.target.getLatLng();
                moverCasilla(c.id, lat, lng);
              },
            }}>
            <Popup>
              <div style={{ fontSize: 12, minWidth: 180 }}>
                <strong>🗳️ Sección {c.seccion_numero} · Casilla {c.numero}</strong><br />
                {c.direccion && <>📍 {c.direccion}<br /></>}
                {c.personas_esperadas && <>👥 ~{c.personas_esperadas.toLocaleString()} personas esperadas<br /></>}
                {c.representante_nombre
                  ? <>👤 Rep: {c.representante_nombre} {c.confirmado_asistencia ? '✅' : '⏳'}{c.representante_telefono && ` · ${c.representante_telefono}`}<br /></>
                  : <span style={{ color: '#dc2626' }}>❗ Sin representante asignado<br /></span>}
                {c.suplente_nombre
                  ? <>🔁 Suplente: {c.suplente_nombre}{c.suplente_telefono && ` · ${c.suplente_telefono}`}<br /></>
                  : <span style={{ color: '#f59e0b' }}>⚠️ Sin suplente<br /></span>}
                <em style={{ fontSize: 10, color: '#888' }}>Arrastra el pin para ajustar la ubicación real</em>
              </div>
            </Popup>
          </Marker>
        ))}
        {capaActivos && activos.map((a) => (
          <Marker key={a.id} position={[a.lat, a.lng]} icon={iconoActivo(a.tipo)}>
            <Popup>
              <div style={{ fontSize: 12 }}>
                <strong>{ICONO_ACTIVO[a.tipo]} {a.direccion}</strong><br />
                {a.empresa && <>Empresa: {a.empresa}<br /></>}
                Estado: {a.estado}
              </div>
            </Popup>
          </Marker>
        ))}
        {capaPromovidos && !capaCalor && promovidosFiltrados.map((p) => (
          <Marker key={p.id} position={[p._lat, p._lng]} icon={iconoPromovido(p.partido, p.comprometido)}>
            <Popup>
              <strong>{p.nombre}</strong><br />
              {p.comprometido === true ? '✅ Sí va a votar' : p.comprometido === false ? '❌ No va a votar' : '❔ Sin definir'}<br />
              {p.partido && `Partido: ${p.partido.toUpperCase()}`}
              {!p.lat && <><br /><em style={{ fontSize: 10, color: '#888' }}>Posición aproximada (sin dirección exacta registrada)</em></>}
            </Popup>
          </Marker>
        ))}
        {/* 🆕 Se ven más ahora: cada caminata se dibuja con 2 líneas
            encimadas — una gruesa oscura por debajo (el "contorno",
            técnica que usan los mapas de verdad) y una delgada de
            color brillante por encima. Así resalta sin importar si
            el mapa base es claro, oscuro o satelital. */}
        {capaCaminatas && caminatas.map((c) => (
          <Polyline key={`${c.id}-contorno`} positions={coordenadasParaPolyline(c.ruta_geojson)}
            pathOptions={{ color: '#000000', weight: 9, opacity: 0.45, lineCap: 'round', lineJoin: 'round' }}
            eventHandlers={{ click: () => setCaminataActiva(c) }} />
        ))}
        {capaCaminatas && caminatas.map((c) => (
          <Polyline key={c.id} positions={coordenadasParaPolyline(c.ruta_geojson)}
            pathOptions={{ color: '#fbbf24', weight: 5, opacity: 1, lineCap: 'round', lineJoin: 'round' }}
            eventHandlers={{ click: () => setCaminataActiva(c) }} />
        ))}
        {puntosCaminata.length > 0 && (
          <Polyline positions={puntosCaminata.map((p) => [p.lat, p.lng])}
            pathOptions={{ color: '#000000', weight: 8, opacity: 0.4, lineCap: 'round' }} />
        )}
        {puntosCaminata.length > 0 && (
          <Polyline positions={puntosCaminata.map((p) => [p.lat, p.lng])}
            pathOptions={{ color: '#4ade80', weight: 4, dashArray: '10,7', lineCap: 'round' }} />
        )}
        {puntosCaminata.map((p, i) => (
          <Marker key={i} position={[p.lat, p.lng]}
            icon={new L.DivIcon({
              className: '',
              html: `<div style="width:14px;height:14px;background:${i === 0 ? '#22c55e' : '#fbbf24'};border:2.5px solid white;border-radius:50%;box-shadow:0 1px 5px rgba(0,0,0,.8)"></div>`,
              iconSize: [14, 14],
            })} />
        ))}
        <ControlCentrarMapa centro={centroTlaxcala} zoomInicial={calcularZoomResponsive(11)} centroReal={centroCampana} />
        <CapaCalor
          puntos={promovidosFiltrados.map(p => ({ lat: p._lat, lng: p._lng }))}
          activa={capaCalor}
          colorPartido={filtroPartido !== 'todos' && filtroPartido !== 'independiente' ? PARTIDOS[filtroPartido]?.color : null}
        />
        {vueloDestino && <VueloCamara key={vueloDestino.key} centro={vueloDestino.centro} zoom={vueloDestino.zoom} />}
        <CapturarRefMapa mapRef={mapRef} />
        <CapturaClicMapa activo={!!tipoColocando} onClick={(lat, lng) => setPuntoNuevo({ lat, lng })} />
        <CapturaTrazoCaminata activo={dibujandoCaminata} onAgregarPunto={agregarPuntoCaminata} />
        {puntoNuevo && (
          <Marker
            position={[puntoNuevo.lat, puntoNuevo.lng]}
            draggable={true}
            eventHandlers={{
              dragend: (e) => {
                const { lat, lng } = e.target.getLatLng();
                setPuntoNuevo({ lat, lng });
              },
            }}
            icon={new L.DivIcon({
              className: '',
              html: `<div style="font-size:30px;filter:drop-shadow(0 3px 4px rgba(0,0,0,.6));cursor:grab">📍</div>`,
              iconSize: [34, 34], iconAnchor: [17, 34],
            })}
          />
        )}
      </MapContainer>
      {/* 🆕 QUITADO a pedido — la etiqueta "Campaña Electoral (tipo)"
          quedaba pegada arriba del buscador de sección y se veía como
          un elemento sobrando detrás de él. Se elimina por completo. */}
      {concentrado && (
        <button onClick={() => setMostrarConcentrado(true)}
          className="absolute top-2 right-2 z-[1000] bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl shadow-xl px-3 py-2 flex items-center gap-2">
          <span className="text-lg">📊</span>
          <div className="text-left">
            <div className="text-sm font-black leading-none">{concentrado.total_promovidos}</div>
            <div className="text-[8px] opacity-80 leading-none mt-0.5">promovidos · ver todo</div>
          </div>
        </button>
      )}
      {mostrarConcentrado && concentrado && (
        <div className="fixed inset-0 bg-black/70 z-[2000] flex items-center justify-center p-4" onClick={() => setMostrarConcentrado(false)}>
          <div className="bg-slate-950 border border-slate-700 rounded-2xl max-w-md w-full p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-center">
              <h2 className="text-lg font-black text-white">📊 Concentrado General de Campaña</h2>
              <button onClick={() => setMostrarConcentrado(false)} className="text-slate-500 text-xl">✕</button>
            </div>
            <p className="text-[9px] text-slate-500 -mt-2">Este total incluye a TODOS tus promovidos, aunque no todos tengan ubicación exacta para verse como punto en el mapa — por eso puede ser mayor al número que ves en la capa "Con ubicación en el mapa".</p>
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-indigo-950/60 border border-indigo-700/30 rounded-xl p-4 text-center">
                <div className="text-3xl font-black text-white">{concentrado.total_promovidos}</div>
                <div className="text-[10px] text-slate-400 mt-1">Promovidos totales</div>
              </div>
              <div className="bg-emerald-950/60 border border-emerald-700/30 rounded-xl p-4 text-center">
                <div className="text-3xl font-black text-emerald-400">{concentrado.total_comprometidos}</div>
                <div className="text-[10px] text-slate-400 mt-1">Comprometidos a votar</div>
              </div>
              <div className="bg-slate-900/60 border border-slate-700/30 rounded-xl p-4 text-center col-span-2">
                <div className="text-2xl font-black text-white">{concentrado.secciones_cubiertas} <span className="text-slate-500 text-base">de {concentrado.secciones_total}</span></div>
                <div className="text-[10px] text-slate-400 mt-1">Secciones de tu territorio con al menos 1 promovido</div>
                <div className="h-2 bg-slate-800 rounded-full overflow-hidden mt-2">
                  <div className="h-full bg-indigo-500" style={{ width: `${concentrado.secciones_total > 0 ? Math.round(concentrado.secciones_cubiertas / concentrado.secciones_total * 100) : 0}%` }} />
                </div>
              </div>
            </div>
            <div>
              <div className="text-xs font-bold text-slate-400 uppercase mb-2">Promovidos por partido</div>
              <div className="space-y-2">
                {concentrado.por_partido.map((p) => {
                  const pct = concentrado.total_promovidos > 0 ? Math.round(p.total / concentrado.total_promovidos * 100) : 0;
                  const esPropio = p.partido === concentrado.partido_campana;
                  return (
                    <div key={p.partido}>
                      <div className="flex justify-between text-xs mb-0.5">
                        <span className={`font-bold flex items-center gap-1 ${esPropio ? 'text-white' : 'text-slate-400'}`}>
                          {esPropio && '⭐'} {p.partido.toUpperCase()}
                        </span>
                        <span className="text-slate-300">{p.total} ({pct}%)</span>
                      </div>
                      <div className="h-2 bg-slate-800 rounded-full overflow-hidden">
                        <div className="h-full" style={{ width: `${pct}%`, background: PARTIDOS[p.partido]?.color || '#64748b' }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
      {territorioActivo && (
        <div className="fixed inset-0 bg-black/70 z-[2000] flex items-center justify-center p-4" onClick={() => setTerritorioActivo(null)}>
          <div className="bg-slate-950 border border-slate-700 rounded-2xl max-w-md w-full p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-center">
              <h2 className="text-lg font-black text-white">
                🗺️ {territorioActivo.tipo === 'senaduria' ? '🏅 Senaduría — Todo el Estado' : territorioActivo.tipo === 'municipio' ? (nombresMunicipios[territorioActivo.numero] || `Municipio ${territorioActivo.numero}`) : territorioActivo.tipo === 'distrito_federal' ? `Distrito Federal ${territorioActivo.numero}${cabecerasDistritoFederal[territorioActivo.numero] ? ` — ${cabecerasDistritoFederal[territorioActivo.numero]}` : ''}` : `Distrito Local ${territorioActivo.numero}`}
              </h2>
              <button onClick={() => setTerritorioActivo(null)} className="text-slate-500 text-xl">✕</button>
            </div>
            {cargandoFichaTerritorio ? (
              <div className="text-center text-slate-500 py-8">⏳ Cargando...</div>
            ) : !fichaTerritorio?.existe ? (
              <div className="text-center text-slate-500 py-8">Sin datos para este territorio</div>
            ) : (
              <>
                {fichaTerritorio.nombre_municipio && <p className="text-sm text-slate-300 font-bold">{fichaTerritorio.nombre_municipio}</p>}
                <div className="grid grid-cols-3 gap-2">
                  <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-3 text-center">
                    <div className="text-xl font-black text-white">{fichaTerritorio.total_secciones}</div>
                    <div className="text-[9px] text-slate-500">Secciones</div>
                  </div>
                  <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-3 text-center">
                    <div className="text-xl font-black text-white">{fichaTerritorio.total_lista_nominal.toLocaleString()}</div>
                    <div className="text-[9px] text-slate-500">Lista nominal</div>
                  </div>
                  <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-3 text-center">
                    <div className="text-xl font-black text-white">{fichaTerritorio.municipios_incluidos}</div>
                    <div className="text-[9px] text-slate-500">Municipio(s)</div>
                  </div>
                </div>
                {fichaTerritorio.historico ? (
                  <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4">
                    <div className="text-xs font-bold text-slate-400 uppercase mb-2">Resultado {fichaTerritorio.historico.anio} — cabecera {fichaTerritorio.historico.cabecera}</div>
                    <div className="space-y-2">
                      {fichaTerritorio.historico.resultados.map((r, i) => (
                        <div key={i}>
                          <div className="flex justify-between text-xs mb-0.5">
                            <span className={`font-bold ${r.gano ? 'text-white' : 'text-slate-400'}`}>{r.gano && '👑 '}{r.partido.toUpperCase()}</span>
                            <span className="text-slate-300">{parseInt(r.votos).toLocaleString()} · {r.porcentaje}%</span>
                          </div>
                          <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                            <div className={`h-full ${r.gano ? 'bg-emerald-500' : 'bg-slate-600'}`} style={{ width: `${r.porcentaje}%` }} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-amber-400 bg-amber-500/10 rounded-lg px-3 py-2">⚠️ Sin histórico cargado todavía para este territorio</p>
                )}
                <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 mt-3">
                  <div className="flex justify-between items-center mb-2">
                    <span className="text-xs font-bold text-slate-400 uppercase">👥 Equipo y cumplimiento</span>
                    <span className="text-[10px] text-slate-500">{fichaTerritorio.secciones_cubiertas}/{fichaTerritorio.total_secciones} secc. con alguien asignado</span>
                  </div>
                  {fichaTerritorio.equipo?.length > 0 ? (
                    <div className="space-y-2">
                      {fichaTerritorio.equipo.map((m, i) => (
                        <div key={i} className="flex items-center justify-between text-[11px] bg-slate-800/60 rounded-lg px-2.5 py-2">
                          <div>
                            <div className="text-slate-200 font-bold">{m.nombre}</div>
                            <div className="text-slate-500 text-[9px] capitalize">{m.rol.replace(/_/g, ' ')} {m.nivel === 'responsable_directo' ? '· responsable del territorio' : ''}</div>
                          </div>
                          <div className="text-right">
                            <div className="text-white font-bold">{m.promovidos_reales} <span className="text-slate-500 font-normal">promovidos</span></div>
                            {m.cumplimiento_pct != null ? (
                              <div className={`text-[9px] font-bold ${m.cumplimiento_pct >= 90 ? 'text-emerald-400' : m.cumplimiento_pct >= 50 ? 'text-amber-400' : 'text-red-400'}`}>
                                {m.cumplimiento_pct}% de su meta
                              </div>
                            ) : (
                              <div className="text-[9px] text-slate-500">sin meta asignada</div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[10px] text-red-400">⚠️ Nadie asignado directo a este territorio todavía</p>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {coloreadoActivo && modoColoreado === 'partido' && (
        <div className="absolute top-2 left-1/2 -translate-x-1/2 z-[1000] bg-slate-900/95 backdrop-blur border border-slate-700 rounded-xl shadow-xl px-3 py-2 flex flex-col items-center gap-1.5 max-w-[92%]">
          {opcionesHistorico.length > 0 ? (
            <div className="flex items-center gap-1.5">
              <span className="text-[7px] md:text-[9px] text-slate-500 font-bold uppercase">Ver:</span>
              <div className="flex flex-wrap gap-1 justify-center">
                {opcionesHistorico.map((o) => {
                  const activa = anio === o.anio && tipoVer === o.tipo;
                  return (
                    <button key={`${o.tipo}-${o.anio}`} onClick={() => { setTipoVer(o.tipo); setAnio(o.anio); }}
                      className={`px-1.5 md:px-2.5 py-0.5 md:py-1 rounded-full text-[8px] md:text-[10px] font-bold ${activa ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>
                      {o.tipo === tipoEleccion ? o.anio : `${ETIQUETA_CORTA[o.tipo] || o.tipo} ${o.anio}`}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <span className="text-[8px] md:text-[9px] text-amber-400 font-bold">⚠️ Sin datos históricos para este tipo de elección</span>
          )}
          <div className="flex flex-wrap gap-x-1 md:gap-x-2 gap-y-1 justify-center max-w-[280px] md:max-w-none">
            {Object.entries(PARTIDOS).map(([id]) => <InsigniaPartido key={id} partido={id} tamano="mini" />)}
          </div>
        </div>
      )}
      {!esMobile && (
      <div
        className="absolute bg-slate-900/95 backdrop-blur border border-indigo-500/30 rounded-2xl shadow-2xl select-none z-[1000] flex flex-col resize overflow-hidden"
        style={{ left: panelPos.x, top: panelPos.y, width: 256, height: 480, minWidth: 220, minHeight: 180, maxWidth: '90vw', maxHeight: 'calc(100vh - 100px)' }}
      >
        <div
          className="flex items-center justify-between px-4 py-3 cursor-move border-b border-slate-700 flex-shrink-0"
          onMouseDown={iniciarArrastre}
        >
          <div className="flex items-center gap-2">
            <span className="text-lg">🎨</span>
            <div>
              <div className="text-sm font-bold text-white">Coloreado del mapa</div>
              {/* 🆕 Se puede agrandar/achicar jalando la esquina
                  inferior derecha del panel — ancho y alto, a tu gusto. */}
              <div className="text-[10px] text-indigo-400">⠿ Arrastra para mover · ⤡ jala la esquina para el tamaño</div>
            </div>
          </div>
          <button
            onClick={() => setColoreadoActivo(v => !v)}
            className={`w-10 h-5 rounded-full transition-colors ${coloreadoActivo ? 'bg-indigo-500' : 'bg-slate-700'}`}
          >
            <div className={`w-4 h-4 bg-white rounded-full transition-transform ${coloreadoActivo ? 'translate-x-5' : 'translate-x-0.5'}`} />
          </button>
        </div>
        <div className="overflow-y-auto flex-1">
        {coloreadoActivo && (
          <div className="grid grid-cols-3 gap-1 p-3 pb-0">
            <button onClick={() => setModoColoreado('partido')}
              className={`flex-1 py-1.5 rounded-lg text-[10px] font-bold ${modoColoreado === 'partido' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>
              🏛️ Por partido
            </button>
            <button onClick={() => setModoColoreado('prioridad')}
              className={`flex-1 py-1.5 rounded-lg text-[10px] font-bold ${modoColoreado === 'prioridad' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>
              🎯 Por prioridad
            </button>
            <button onClick={() => setModoColoreado('competencia')}
              className={`flex-1 py-1.5 rounded-lg text-[10px] font-bold ${modoColoreado === 'competencia' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>
              🧭 Competencia
            </button>
            <button onClick={() => setModoColoreado('campana')}
              className={`flex-1 py-1.5 rounded-lg text-[10px] font-bold ${modoColoreado === 'campana' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>
              🗳️ Campaña {anioCampana || ''}
            </button>
            <button onClick={() => setModoColoreado('estructura')}
              className={`flex-1 py-1.5 rounded-lg text-[10px] font-bold ${modoColoreado === 'estructura' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>
              👥 Estructura
            </button>
          </div>
        )}
        {coloreadoActivo && modoColoreado === 'estructura' && leyendaEstructura}
        <div className="p-3 border-t border-slate-800">
          <p className="text-[10px] text-slate-500 font-bold uppercase mb-1.5">🗺️ Ver por territorio</p>
          <div className="grid grid-cols-2 gap-1.5">
            <button onClick={() => { setModoCapa('secciones'); setTerritorioActivo(null); }}
              className={`py-1.5 rounded-lg text-[10px] font-bold ${modoCapa === 'secciones' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>Secciones</button>
            {capasDisponibles.includes('distrito_federal') && (
              <button onClick={() => { setModoCapa('distrito_federal'); setTerritorioActivo(null); }}
                className={`py-1.5 rounded-lg text-[10px] font-bold ${modoCapa === 'distrito_federal' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>Dist. Federal</button>
            )}
            {capasDisponibles.includes('distrito_local') && (
              <button onClick={() => { setModoCapa('distrito_local'); setTerritorioActivo(null); }}
                className={`py-1.5 rounded-lg text-[10px] font-bold ${modoCapa === 'distrito_local' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>Dist. Local</button>
            )}
            {capasDisponibles.includes('municipio') && (
              <button onClick={() => { setModoCapa('municipio'); setTerritorioActivo(null); }}
                className={`py-1.5 rounded-lg text-[10px] font-bold ${modoCapa === 'municipio' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>Municipio</button>
            )}
            {capasDisponibles.includes('senaduria') && (
              <button onClick={() => { setModoCapa('senaduria'); setTerritorioActivo(null); }}
                className={`py-1.5 rounded-lg text-[10px] font-bold col-span-2 ${modoCapa === 'senaduria' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>🏅 Senaduría (todo el estado)</button>
            )}
          </div>
          {modoCapa !== 'secciones' && (
            <>
              <p className="text-[9px] text-slate-500 mt-1.5">Toca cualquier sección para ver la ficha completa de su {modoCapa === 'municipio' ? 'municipio' : modoCapa === 'distrito_federal' ? 'distrito federal' : modoCapa === 'senaduria' ? 'territorio' : 'distrito local'}.</p>
              <div className="mt-2">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[9px] text-slate-500 font-bold uppercase">🎨 Intensidad del color</span>
                  <span className="text-[9px] text-slate-400">{Math.round(intensidadTerritorial * 100)}%</span>
                </div>
                <input type="range" min="0.15" max="0.9" step="0.05" value={intensidadTerritorial}
                  onChange={(e) => setIntensidadTerritorial(parseFloat(e.target.value))}
                  className="w-full accent-indigo-500" />
              </div>
            </>
          )}
        </div>
        <div className="p-3 space-y-2">
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={capaPromovidos} onChange={e => setCapaPromovidos(e.target.checked)} />
            🤝 Con ubicación en el mapa ({promovidosFiltrados.length})
          </label>
          {capaPromovidos && (
            <select value={filtroPartido} onChange={(e) => setFiltroPartido(e.target.value)}
              className="w-full px-2 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-[10px]">
              <option value="todos">Todos los partidos</option>
              {Object.keys(PARTIDOS).map((p) => <option key={p} value={p}>Solo {p.toUpperCase()}</option>)}
              <option value="independiente">Solo independientes</option>
            </select>
          )}
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={capaCalor} onChange={e => setCapaCalor(e.target.checked)} />
            🔥 Mapa de calor (densidad de promovidos)
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={capaActivos} onChange={e => setCapaActivos(e.target.checked)} />
            📺 Activos ({capaActivos ? activos.length : conteoActivos}: bardas, espectaculares...)
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={capaAgenda} onChange={e => setCapaAgenda(e.target.checked)} />
            📅 Agenda con ubicación ({capaAgenda ? eventosAgenda.length : conteoAgenda})
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={capaPromotores} onChange={e => setCapaPromotores(e.target.checked)} />
            🧍 Promotores en campo ({promotoresUbicacion.length})
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={capaIncidencias} onChange={e => setCapaIncidencias(e.target.checked)} />
            🚨 Incidencias activas ({capaIncidencias ? incidencias.length : conteoIncidencias})
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={capaCaceria} onChange={e => setCapaCaceria(e.target.checked)} />
            🎯 Lista de cacería (Día D)
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={capaConfirmados} onChange={e => setCapaConfirmados(e.target.checked)} />
            ✅ Ya votaron (Día D)
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={capaCasillas} onChange={e => setCapaCasillas(e.target.checked)} />
            🗳️ Ubicación de casillas ({capaCasillas ? casillas.length : conteoCasillas})
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={capaEncuestas} onChange={e => setCapaEncuestas(e.target.checked)} />
            📋 Respuestas de encuestas
          </label>
          {capaEncuestas && encuestasDisponibles.length > 0 && (
            <select value={encuestaSeleccionada} onChange={(e) => setEncuestaSeleccionada(e.target.value)}
              className="w-full px-2 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-[10px] ml-5" style={{ width: 'calc(100% - 20px)' }}>
              {encuestasDisponibles.map((e) => <option key={e.id} value={e.id}>{e.titulo}</option>)}
            </select>
          )}
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={capaCaminatas} onChange={e => setCapaCaminatas(e.target.checked)} />
            🚶 Caminatas trazadas ({caminatas.length})
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer border-t border-slate-800 pt-2">
            <input type="checkbox" checked={capaPulso} onChange={e => setCapaPulso(e.target.checked)} />
            💓 Pulso de actividad (últimos 7 días)
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer border-t border-slate-800 pt-2">
            <input type="checkbox" checked={mostrarCobertura} onChange={e => setMostrarCobertura(e.target.checked)} />
            🗂️ Cobertura de estructura
          </label>
          {/* 🆕 Leyenda de los 4 colores — solo aparece si la capa está activa */}
          {mostrarCobertura && (
            <div className="px-3 pb-2 pt-1 flex gap-3 text-[10px] text-slate-400 flex-wrap">
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-emerald-500" /> Con responsable + actividad</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-amber-500" /> Con responsable, sin actividad</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-red-500" /> Sin responsable</span>
            </div>
          )}
        </div>
        {coloreadoActivo && modoColoreado === 'competencia' && (
          <div className="p-3 pt-0 space-y-1.5">
            <p className="text-[9px] text-slate-500">Con {eleccionesCompetencia.length || 'todas las'} elecciones cargadas{eleccionesCompetencia.length ? `: ${eleccionesCompetencia.join(', ')}` : ''}.</p>
            <div className="flex items-center gap-1.5 text-[10px] text-slate-300 font-semibold"><span className="w-4 h-4 rounded-full flex-shrink-0 shadow" style={{ background: '#8B0000' }} />Bastión: mismo partido en todas, margen 15+ pts (color fuerte)</div>
            <div className="flex items-center gap-1.5 text-[10px] text-slate-300 font-semibold"><span className="w-4 h-4 rounded-full flex-shrink-0 shadow opacity-40" style={{ background: '#8B0000' }} />Ventaja: mismo partido, margen 5–15 pts (color claro)</div>
            <div className="flex items-center gap-1.5 text-[10px] text-slate-300 font-semibold"><span className="w-4 h-4 rounded-full flex-shrink-0 shadow" style={{ background: '#cbd5e1' }} />Disputa: cambió de partido o margen menor a 5 pts</div>
            <p className="text-[9px] text-slate-500">El color es el del partido más votado en esa sección.</p>
            <a href={`/diagnostico${territorioTipo === 'municipio' && territorioId ? `/${territorioId}` : ''}`} target="_blank" rel="noreferrer"
              className="block text-center mt-1 py-1.5 rounded-lg bg-indigo-600 text-white text-[10px] font-bold">📄 Diagnóstico electoral (PDF)</a>
          </div>
        )}
        {coloreadoActivo && modoColoreado === 'prioridad' && (
          <div className="p-3 pt-0 space-y-1.5">
            {Object.entries(LABEL_PRIORIDAD).map(([k, label]) => (
              <div key={k} className="flex items-center gap-1.5 text-[10px] text-slate-300 font-semibold">
                <span className="w-4 h-4 rounded-full flex-shrink-0 shadow" style={{ background: COLOR_PRIORIDAD[k] }} />
                {label}
              </div>
            ))}
          </div>
        )}
        {coloreadoActivo && modoColoreado === 'campana' && (
          <div className="p-3 pt-0 space-y-1.5">
            <p className="text-[9px] text-slate-500 mb-1">Solo tu trabajo real — sin históricos. Entre más oscuro, más promovidos.</p>
            <div className="flex items-center gap-1.5 text-[10px] text-slate-300 font-semibold">
              <span className="w-4 h-4 rounded-full flex-shrink-0 shadow" style={{ background: '#334155' }} />
              Sin trabajar (0 promovidos)
            </div>
            <div className="flex items-center gap-1.5 text-[10px] text-slate-300 font-semibold">
              <span className="w-4 h-4 rounded-full flex-shrink-0 shadow" style={{ background: 'hsl(160, 70%, 40%)' }} />
              Poco trabajo
            </div>
            <div className="flex items-center gap-1.5 text-[10px] text-slate-300 font-semibold">
              <span className="w-4 h-4 rounded-full flex-shrink-0 shadow" style={{ background: 'hsl(160, 70%, 25%)' }} />
              Mucho trabajo (15+)
            </div>
          </div>
        )}
        </div>
      </div>
      )}
      {modoColoreado === 'campana' && (
        <div className="absolute z-[1000] bg-slate-900/95 backdrop-blur border border-emerald-700/40 rounded-xl text-xs w-48 select-none"
          style={{ left: panelCampanaPos.x, top: panelCampanaPos.y }}>
          <div className="flex items-center justify-between px-3 py-2 cursor-move border-b border-emerald-700/30"
            onMouseDown={iniciarArrastreCampana}>
            <span className="text-[10px] text-emerald-400 font-bold uppercase">🗳️ Campaña {anioCampana || ''}</span>
            <span className="text-emerald-600 text-[10px]">⠿</span>
          </div>
          <div className="p-3">
            <div className="grid grid-cols-2 gap-2 mb-2">
              <div className="bg-slate-800/60 rounded-lg p-2 text-center">
                <div className="text-lg font-black text-white">{resumenCampana.totalPromovidos}</div>
                <div className="text-[8px] text-slate-500">Promovidos</div>
              </div>
              <div className="bg-slate-800/60 rounded-lg p-2 text-center">
                <div className="text-lg font-black text-white">{resumenCampana.seccionesConTrabajo}</div>
                <div className="text-[8px] text-slate-500">Secc. trabajadas</div>
              </div>
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-[10px]"><span className="text-emerald-400">● Sí van a votar</span><span className="text-white font-bold">{resumenCampana.si_va}</span></div>
              <div className="flex justify-between text-[10px]"><span className="text-slate-500">● Sin definir</span><span className="text-white font-bold">{resumenCampana.sin_definir}</span></div>
              <div className="flex justify-between text-[10px]"><span className="text-red-400">● No van a votar</span><span className="text-white font-bold">{resumenCampana.no_va}</span></div>
            </div>
          </div>
        </div>
      )}
      {manzanaActiva && (
        <div className="absolute top-4 right-4 z-[1000] bg-slate-900/95 backdrop-blur border border-slate-700 rounded-xl p-3 text-xs">
          <div className="flex items-center justify-between mb-2">
            <span className="font-bold text-white">🏠 Manzana {manzanaActiva}</span>
            <button onClick={() => setManzanaActiva(null)} className="text-slate-500 text-xs">✕</button>
          </div>
          {Object.entries(ESTADO_CASA_LABEL).map(([k, label]) => (
            <div key={k} className="flex items-center gap-1.5 text-slate-300 mb-1">
              <span className="w-2.5 h-2.5 rounded-sm" style={{ background: ESTADO_CASA_COLOR[k] }} />
              {label}
            </div>
          ))}
          <div className="text-[9px] text-slate-500 mt-1">Toca un punto para cambiar su estado</div>
        </div>
      )}
      {seccionActiva && (
        <div className="absolute bottom-4 right-4 left-4 md:left-auto z-[1000] md:w-80 bg-slate-900/95 backdrop-blur border border-slate-700 rounded-2xl p-4 max-h-[60vh] overflow-y-auto">
          <div className="flex items-center justify-between mb-2">
            <span className="font-black text-white text-sm">📋 Sección {String(seccionActiva).padStart(3, '0')}</span>
            <button onClick={() => setSeccionActiva(null)} className="text-slate-500 hover:text-white text-sm">✕</button>
          </div>
          {!manzanaActiva && (cargandoManzanas || cargaManzanas?.carga === 'cargando' || cargaManzanas?.carga === 'en_cola' || cargaManzanas?.carga === 'error' || (cargaManzanas?.carga === 'listo' && cargaManzanas.mensaje)) && (
            <div className="mb-2 bg-slate-800/80 border border-slate-700 rounded-lg px-3 py-2 text-[11px] text-slate-300">
              {cargaManzanas?.carga === 'cargando' && '⏳ Descargando las manzanas de este municipio desde el INEGI. Es solo la primera vez y tarda de 1 a 2 minutos; se dibujan solas.'}
              {cargaManzanas?.carga === 'en_cola' && '⏳ Hay otra descarga de manzanas en curso. Esta empieza al terminar, sola.'}
              {cargaManzanas?.carga === 'error' && `⚠️ No se pudieron cargar las manzanas. ${cargaManzanas.mensaje || ''}`}
              {cargaManzanas?.carga === 'listo' && cargaManzanas.mensaje}
              {!cargaManzanas && '⏳ Cargando manzanas de la sección...'}
            </div>
          )}
          {cargandoFicha && <div className="text-xs text-slate-500 py-4 text-center">⏳ Cargando datos reales...</div>}
          {!cargandoFicha && fichaTecnica && (
            <div className="space-y-3 text-xs">
              <div className="text-slate-400">{fichaTecnica.municipio} · Distrito Local {fichaTecnica.distrito_local} · Distrito Federal {fichaTecnica.distrito_federal}</div>
              <div>
                <div className="text-[10px] font-bold text-slate-500 uppercase mb-2">👥 Padrón electoral</div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="bg-slate-800/60 rounded-lg p-2.5 text-center"><div className="text-base font-black text-white">{fichaTecnica.lista_nominal?.toLocaleString() || 'N/D'}</div><div className="text-[8px] text-slate-500">Lista nominal</div></div>
                  <div className="bg-slate-800/60 rounded-lg p-2.5 text-center"><div className="text-base font-black text-white">{fichaTecnica.casillas || 'N/D'}</div><div className="text-[8px] text-slate-500">Casillas</div></div>
                  <div className="bg-slate-800/60 rounded-lg p-2.5 text-center"><div className="text-base font-black text-indigo-400">{fichaTecnica.participacion_pct != null ? `${fichaTecnica.participacion_pct}%` : 'N/D'}</div><div className="text-[8px] text-slate-500">Participación</div></div>
                </div>
              </div>
              {competencia[fichaTecnica.seccion] && <InsigniaCompetencia c={competencia[fichaTecnica.seccion]} />}
              {fichaTecnica.demografia && <PerfilDemografico d={fichaTecnica.demografia} />}
              {fichaTecnica.anio_historico && modoColoreado !== 'campana' ? (
                <div className="bg-slate-800/60 rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-500 uppercase font-bold mb-1.5">Resultados históricos {fichaTecnica.anio_historico}</div>
                  <div className="space-y-1">
                    {Object.entries(fichaTecnica.votos_historicos).sort((a, b) => b[1] - a[1]).map(([p, v]) => {
                      const esTuPartido = p === fichaTecnica.partido_campana;
                      const esGanador = p === fichaTecnica.ganador_historico;
                      return (
                        <div key={p} className={`flex items-center justify-between rounded px-1.5 py-0.5 ${esTuPartido ? 'bg-indigo-500/20 ring-1 ring-indigo-500/40' : ''}`}>
                          <span className={`font-bold ${esGanador ? 'text-amber-400' : esTuPartido ? 'text-indigo-300' : 'text-slate-400'}`}>
                            {esGanador && '👑 '}{esTuPartido && !esGanador && '⭐ '}{p.toUpperCase()}
                          </span>
                          <span className="text-white">{v.toLocaleString()} ({fichaTecnica.total_votos_historico ? Math.round(v / fichaTecnica.total_votos_historico * 100) : 0}%)</span>
                        </div>
                      );
                    })}
                  </div>
                  {fichaTecnica.partido_campana && fichaTecnica.ganador_historico && fichaTecnica.partido_campana !== fichaTecnica.ganador_historico && (
                    <div className="mt-2 pt-2 border-t border-slate-700 text-[10px] text-slate-300">
                      Vas <strong className="text-red-400">
                        {((fichaTecnica.votos_historicos[fichaTecnica.ganador_historico] || 0) - (fichaTecnica.votos_historicos[fichaTecnica.partido_campana] || 0)).toLocaleString()} votos abajo
                      </strong> de {fichaTecnica.ganador_historico.toUpperCase()} (quien gobierna actualmente)
                    </div>
                  )}
                </div>
              ) : modoColoreado === 'campana' ? null : (
                <div className="text-[10px] text-amber-400 bg-amber-500/10 rounded-lg p-2">⚠️ Sin datos históricos cargados para este tipo de elección</div>
              )}
              <div className="bg-slate-800/60 rounded-lg p-2.5">
                <div className="text-[10px] text-slate-500 uppercase font-bold mb-1.5">Tu avance en esta sección</div>
                <div className="grid grid-cols-3 gap-2 text-center mb-2">
                  <div><div className="text-emerald-400 font-black">{fichaTecnica.promovidos.si_va}</div><div className="text-[9px] text-slate-500">Sí van</div></div>
                  <div><div className="text-slate-500 font-black">{fichaTecnica.promovidos.sin_definir}</div><div className="text-[9px] text-slate-500">Sin def.</div></div>
                  <div><div className="text-red-400 font-black">{fichaTecnica.promovidos.no_va}</div><div className="text-[9px] text-slate-500">No van</div></div>
                </div>
                {modoColoreado !== 'campana' && (fichaTecnica.deficit_votos > 0 ? (
                  <div className="text-[10px] text-slate-300 border-t border-slate-700 pt-2">
                    Faltan <strong className="text-white">{fichaTecnica.deficit_votos.toLocaleString()}</strong> votos para ganar ·
                    necesitas <strong className="text-white">{fichaTecnica.promovidos_necesarios.toLocaleString()}</strong> promovidos más
                    {fichaTecnica.ritmo_diario && <> (<strong className="text-amber-400">{fichaTecnica.ritmo_diario}/día</strong>)</>}
                  </div>
                ) : fichaTecnica.total_votos_historico > 0 ? (
                  <div className="text-[10px] text-emerald-400 border-t border-slate-700 pt-2">✅ Meta cubierta con tus promovidos actuales</div>
                ) : null)}
                {fichaTecnica.duplicados > 0 && (
                  <div className="text-[10px] text-amber-400 border-t border-slate-700 pt-2 mt-2">⚠️ {fichaTecnica.duplicados} registro(s) duplicado(s) detectado(s) en esta sección</div>
                )}
              </div>
              <div className="bg-slate-800/60 rounded-lg p-2.5">
                <div className="text-[10px] text-slate-500 uppercase font-bold mb-1.5">👥 Quién trabaja aquí</div>
                {fichaTecnica.equipo_en_seccion?.length > 0 ? (
                  <div className="space-y-1 mb-2">
                    {fichaTecnica.equipo_en_seccion.map((m, i) => (
                      <div key={`${m.nombre}-${i}`} className="flex justify-between text-[10px]">
                        <span className="text-slate-300">{m.nombre}</span>
                        <span className="text-slate-500 capitalize">{m.rol?.replace(/_/g, ' ')}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[10px] text-red-400 mb-2">⚠️ Sin nadie asignado directo a esta sección</div>
                )}
                {/* 🆕 CORREGIDO — la jerarquía que se mostraba aquí (Distrito
                    Federal / Distrito Local / Municipio) era SIEMPRE la
                    misma sin importar el tipo de elección, y además nunca
                    tuvo datos reales detrás (el backend no los mandaba,
                    por eso SIEMPRE se veía "Sin asignar" en rojo). Ahora:
                    - En campañas de Ayuntamiento/Presidencia de Comunidad
                      (un solo municipio) se muestra la REGIÓN a la que
                      pertenece esta sección — grupo interno de secciones
                      que se arma desde Estructura → 🌎 Regiones — en vez
                      de "Distrito Federal/Local", que ahí no organiza
                      nada real del equipo de campaña.
                    - En el resto de elecciones (Gobernador, Senaduría,
                      Diputación) se mantiene Distrito Federal/Local, que
                      ahí sí es la jerarquía real. */}
                <div className="space-y-1 pt-1.5 border-t border-slate-700">
                  {fichaTecnica.tipo_estructura === 'regional' ? (
                    <div className="flex justify-between text-[10px]">
                      <span className="text-slate-500">
                        Resp. Región {fichaTecnica.region ? `— ${fichaTecnica.region.nombre}` : ''}
                      </span>
                      <span className={fichaTecnica.responsable_region ? 'text-slate-300' : 'text-red-400'}>
                        {!fichaTecnica.region ? 'Sección sin región asignada' : (fichaTecnica.responsable_region?.nombre || 'Sin asignar')}
                      </span>
                    </div>
                  ) : (
                    <>
                      <div className="flex justify-between text-[10px]">
                        <span className="text-slate-500">Resp. Distrito Federal {fichaTecnica.distrito_federal}</span>
                        <span className={fichaTecnica.responsable_distrito_federal ? 'text-slate-300' : 'text-red-400'}>{fichaTecnica.responsable_distrito_federal?.nombre || 'Sin asignar'}</span>
                      </div>
                      <div className="flex justify-between text-[10px]">
                        <span className="text-slate-500">Resp. Distrito Local {fichaTecnica.distrito_local}</span>
                        <span className={fichaTecnica.responsable_distrito_local ? 'text-slate-300' : 'text-red-400'}>{fichaTecnica.responsable_distrito_local?.nombre || 'Sin asignar'}</span>
                      </div>
                    </>
                  )}
                  <div className="flex justify-between text-[10px]">
                    <span className="text-slate-500">Resp. Municipio</span>
                    <span className={fichaTecnica.responsable_municipio ? 'text-slate-300' : 'text-red-400'}>{fichaTecnica.responsable_municipio?.nombre || 'Sin asignar'}</span>
                  </div>
                </div>
              </div>
              {(Object.keys(fichaTecnica.necesidades_declaradas || {}).length > 0 || fichaTecnica.situaciones_graves?.length > 0) && (
                <div className="bg-amber-500/5 border border-amber-500/20 rounded-lg p-2.5 space-y-2">
                  <div className="text-[10px] font-bold text-amber-300 uppercase">🗣️ Antes de venir a esta sección</div>
                  {Object.keys(fichaTecnica.necesidades_declaradas || {}).length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {Object.entries(fichaTecnica.necesidades_declaradas).sort((a, b) => b[1] - a[1]).map(([n, c]) => (
                        <span key={n} className="text-[9px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded-full">{n} ({c})</span>
                      ))}
                    </div>
                  )}
                  {fichaTecnica.situaciones_graves?.length > 0 && (
                    <div className="space-y-1">
                      {fichaTecnica.situaciones_graves.map((s, i) => (
                        <div key={i} className="text-[10px] text-slate-300 bg-slate-800/60 rounded p-1.5">
                          <strong className="text-amber-400">{s.nombre}:</strong> {s.situacion_grave}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button onClick={() => navigate(`/promovidos?seccion=${seccionActiva}`)}
                  className="py-2 rounded-lg bg-indigo-600/80 text-white text-[10px] font-bold">
                  👁️ Ver promovidos aquí
                </button>
                <button onClick={() => navigate(`/promovidos?seccion=${seccionActiva}&agregar=1`)}
                  className="py-2 rounded-lg bg-emerald-600/80 text-white text-[10px] font-bold">
                  + Agregar promovido aquí
                </button>
                <button onClick={() => navigate(`/agenda?seccion=${seccionActiva}`)}
                  className="py-2 rounded-lg bg-amber-600/80 text-white text-[10px] font-bold">
                  📅 Agendar evento aquí
                </button>
                <button onClick={() => navigate(`/incidencias?seccion=${seccionActiva}`)}
                  className="py-2 rounded-lg bg-red-600/80 text-white text-[10px] font-bold">
                  🚨 Reportar incidencia
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {!esMobile && (
      <div className="absolute top-4 left-4 z-[1000] w-64 space-y-2">
        <input
          type="number"
          placeholder="🔍 Buscar sección (ej: 12)..."
          value={buscarTexto}
          onChange={e => buscarSeccion(e.target.value)}
          className="w-full px-4 py-2.5 rounded-xl bg-slate-900/95 backdrop-blur border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
        />
        {buscarTexto && !centroidesSeccion[parseInt(buscarTexto)] && (
          <div className="text-[10px] text-amber-400 px-1">Esa sección no está en tu territorio</div>
        )}
        <button onClick={() => { setModoSectorizacion(v => !v); setSeccionesSeleccionadas(new Set()); }}
          className={`w-full px-4 py-2.5 rounded-xl backdrop-blur text-sm font-bold shadow-lg ${modoSectorizacion ? 'bg-purple-600 text-white' : 'bg-slate-900/90 text-slate-300'}`}>
          ✂️ {modoSectorizacion ? 'Salir de Sectorización' : 'Modo Sectorización'}
        </button>
      </div>
      )}
      {!esMobile && territorioTipo === 'municipio' && !modoSectorizacion && (
        <button onClick={abrirResumenMunicipio}
          className="absolute bottom-4 left-4 z-[1000] px-4 py-2.5 rounded-xl bg-indigo-600/90 backdrop-blur text-sm text-white font-bold shadow-lg">
          📊 Ficha técnica del municipio
        </button>
      )}
      {esMobile && (
        <>
          <button onClick={() => setMenuMobileAbierto(true)}
            className="absolute top-4 left-4 z-[1000] w-12 h-12 rounded-full bg-slate-900/95 backdrop-blur border border-slate-700 text-white text-xl shadow-lg flex items-center justify-center">
            ☰
          </button>
          {menuMobileAbierto && (
            <div className="absolute inset-0 z-[3000] bg-black/70 flex items-end" onClick={() => setMenuMobileAbierto(false)}>
              <div className="bg-slate-900 border-t border-slate-700 rounded-t-2xl w-full max-h-[80vh] overflow-y-auto p-4 space-y-4" onClick={(e) => e.stopPropagation()}>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-black text-white">🗺️ Controles del mapa</span>
                  <button onClick={() => setMenuMobileAbierto(false)} className="text-slate-400 text-xl">✕</button>
                </div>
                <input
                  type="number"
                  placeholder="🔍 Buscar sección (ej: 12)..."
                  value={buscarTexto}
                  onChange={e => buscarSeccion(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-sm text-white placeholder-slate-500"
                />
                {territorioTipo === 'municipio' && (
                  <button onClick={() => { abrirResumenMunicipio(); setMenuMobileAbierto(false); }}
                    className="w-full px-4 py-2.5 rounded-xl bg-indigo-600 text-sm text-white font-bold">
                    📊 Ficha técnica del municipio
                  </button>
                )}
                <button onClick={() => { setModoSectorizacion(v => !v); setSeccionesSeleccionadas(new Set()); setMenuMobileAbierto(false); }}
                  className={`w-full px-4 py-2.5 rounded-xl text-sm font-bold ${modoSectorizacion ? 'bg-purple-600 text-white' : 'bg-slate-800 text-slate-300'}`}>
                  ✂️ {modoSectorizacion ? 'Salir de Sectorización' : 'Modo Sectorización'}
                </button>
                <button onClick={() => { iniciarTrazoCaminata(); setMenuMobileAbierto(false); }}
                  className="w-full px-4 py-2.5 rounded-xl text-sm font-bold bg-amber-600 text-white">
                  🚶 Trazar Caminata
                </button>
                <div className="border-t border-slate-800 pt-3">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-white">🎨 Coloreado del mapa</span>
                    <button onClick={() => setColoreadoActivo(v => !v)}
                      className={`w-10 h-5 rounded-full transition-colors ${coloreadoActivo ? 'bg-indigo-500' : 'bg-slate-700'}`}>
                      <div className={`w-4 h-4 bg-white rounded-full transition-transform ${coloreadoActivo ? 'translate-x-5' : 'translate-x-0.5'}`} />
                    </button>
                  </div>
                  {coloreadoActivo && (
                    <div className="flex gap-1.5">
                      <button onClick={() => setModoColoreado('partido')}
                        className={`flex-1 py-2 rounded-lg text-xs font-bold ${modoColoreado === 'partido' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>🏛️ Partido</button>
                      <button onClick={() => setModoColoreado('prioridad')}
                        className={`flex-1 py-2 rounded-lg text-xs font-bold ${modoColoreado === 'prioridad' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>🎯 Prioridad</button>
                      <button onClick={() => setModoColoreado('competencia')}
                        className={`flex-1 py-2 rounded-lg text-xs font-bold ${modoColoreado === 'competencia' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>🧭 Compet.</button>
                      <button onClick={() => setModoColoreado('campana')}
                        className={`flex-1 py-2 rounded-lg text-xs font-bold ${modoColoreado === 'campana' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>🗳️ Campaña {anioCampana || ''}</button>
                      <button onClick={() => setModoColoreado('estructura')}
                        className={`flex-1 py-2 rounded-lg text-xs font-bold ${modoColoreado === 'estructura' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>👥 Estruct.</button>
                    </div>
                  )}
                  {coloreadoActivo && modoColoreado === 'estructura' && leyendaEstructura}
                </div>
                <div className="border-t border-slate-800 pt-3">
                  <p className="text-xs font-bold text-white mb-1.5">🗺️ Ver por territorio</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button onClick={() => { setModoCapa('secciones'); setTerritorioActivo(null); }}
                      className={`py-2 rounded-lg text-xs font-bold ${modoCapa === 'secciones' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>Secciones</button>
                    {capasDisponibles.includes('distrito_federal') && (
                      <button onClick={() => { setModoCapa('distrito_federal'); setTerritorioActivo(null); }}
                        className={`py-2 rounded-lg text-xs font-bold ${modoCapa === 'distrito_federal' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>Dist. Federal</button>
                    )}
                    {capasDisponibles.includes('distrito_local') && (
                      <button onClick={() => { setModoCapa('distrito_local'); setTerritorioActivo(null); }}
                        className={`py-2 rounded-lg text-xs font-bold ${modoCapa === 'distrito_local' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>Dist. Local</button>
                    )}
                    {capasDisponibles.includes('municipio') && (
                      <button onClick={() => { setModoCapa('municipio'); setTerritorioActivo(null); }}
                        className={`py-2 rounded-lg text-xs font-bold ${modoCapa === 'municipio' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>Municipio</button>
                    )}
                    {capasDisponibles.includes('senaduria') && (
                      <button onClick={() => { setModoCapa('senaduria'); setTerritorioActivo(null); }}
                        className={`py-2 rounded-lg text-xs font-bold col-span-2 ${modoCapa === 'senaduria' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-400'}`}>🏅 Senaduría (todo el estado)</button>
                    )}
                  </div>
                  {modoCapa !== 'secciones' && (
                    <div className="mt-2.5">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[10px] text-slate-500 font-bold uppercase">🎨 Intensidad del color</span>
                        <span className="text-[10px] text-slate-400">{Math.round(intensidadTerritorial * 100)}%</span>
                      </div>
                      <input type="range" min="0.15" max="0.9" step="0.05" value={intensidadTerritorial}
                        onChange={(e) => setIntensidadTerritorial(parseFloat(e.target.value))}
                        className="w-full accent-indigo-500" />
                      <p className="text-[9px] text-slate-500 mt-1">Toca cualquier sección para ver su ficha completa.</p>
                    </div>
                  )}
                </div>
                <div className="border-t border-slate-800 pt-3 space-y-2.5">
                  <span className="text-xs font-bold text-white block mb-1">📍 Capas visibles</span>
                  <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={capaPromovidos} onChange={e => setCapaPromovidos(e.target.checked)} /> 🤝 Con ubicación en el mapa ({promovidosFiltrados.length})</label>
                  <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={capaCalor} onChange={e => setCapaCalor(e.target.checked)} /> 🔥 Mapa de calor</label>
                  <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={capaActivos} onChange={e => setCapaActivos(e.target.checked)} /> 📺 Activos ({capaActivos ? activos.length : conteoActivos})</label>
                  <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={capaAgenda} onChange={e => setCapaAgenda(e.target.checked)} /> 📅 Agenda ({capaAgenda ? eventosAgenda.length : conteoAgenda})</label>
                  <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={capaPromotores} onChange={e => setCapaPromotores(e.target.checked)} /> 🧍 Promotores en campo ({promotoresUbicacion.length})</label>
                  <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={capaIncidencias} onChange={e => setCapaIncidencias(e.target.checked)} /> 🚨 Incidencias ({capaIncidencias ? incidencias.length : conteoIncidencias})</label>
                  <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={capaCaceria} onChange={e => setCapaCaceria(e.target.checked)} /> 🎯 Cacería (Día D)</label>
                  <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={capaConfirmados} onChange={e => setCapaConfirmados(e.target.checked)} /> ✅ Ya votaron (Día D)</label>
                  <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={capaCasillas} onChange={e => setCapaCasillas(e.target.checked)} /> 🗳️ Ubicación de casillas ({capaCasillas ? casillas.length : conteoCasillas})</label>
                  <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={capaCaminatas} onChange={e => setCapaCaminatas(e.target.checked)} /> 🚶 Caminatas trazadas ({caminatas.length})</label>
                  <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={capaPulso} onChange={e => setCapaPulso(e.target.checked)} /> 💓 Pulso de actividad</label>
                  <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={mostrarCobertura} onChange={e => setMostrarCobertura(e.target.checked)} /> 🗂️ Cobertura de estructura</label>
                </div>
              </div>
            </div>
          )}
        </>
      )}
      {modoSectorizacion && (
        <div className="absolute bottom-4 left-4 right-4 md:right-auto z-[1500] md:w-72 bg-slate-900/95 backdrop-blur border border-purple-700/40 rounded-2xl p-4 space-y-2.5">
          <div className="text-sm font-bold text-white">✂️ Modo Sectorización</div>
          <p className="text-[10px] text-slate-400">Toca varias secciones en el mapa para seleccionarlas, luego elige a quién se las asignas.</p>
          <div className="flex items-center gap-3 text-[9px] text-slate-400">
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-sky-500/60 border border-sky-400" /> Ya asignada</span>
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-purple-500" /> Seleccionada</span>
          </div>
          <div className="text-xs text-purple-300 font-bold">{seccionesSeleccionadas.size} secciones seleccionadas</div>
          {seccionesSeleccionadas.size > 0 && (
            <select onChange={(e) => e.target.value && asignarZona(e.target.value)} defaultValue=""
              className="w-full px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-white text-xs">
              <option value="" disabled>Asignar a...</option>
              {coordinadores.map((c) => <option key={c.id} value={c.id}>{c.nombre} ({c.rol})</option>)}
            </select>
          )}
          {zonasAsignadas.length > 0 && (
            <div className="text-[10px] text-slate-500 pt-1 border-t border-slate-800">
              {zonasAsignadas.length} secciones ya tienen zona asignada en total
            </div>
          )}
        </div>
      )}
      {!tipoColocando && !dibujandoCaminata && !formCaminataAbierto ? (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-[1600] flex items-end gap-3">
          {menuAgregarAbierto && (
            <div className="absolute bottom-14 left-1/2 -translate-x-1/2 bg-slate-900/95 backdrop-blur border border-slate-700 rounded-2xl p-2 w-56 space-y-1 shadow-2xl">
              {TIPOS_PUNTO.map((t) => (
                <button key={t.id} onClick={() => iniciarColocacion(t.id)}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-slate-800 text-left">
                  <span className="text-lg">{t.ic}</span>
                  <span className="text-xs text-white font-bold">{t.label}</span>
                </button>
              ))}
            </div>
          )}
          {!esMobile && (
            <button onClick={iniciarTrazoCaminata}
              title="Trazar una caminata a mano sobre el mapa"
              className="w-12 h-12 rounded-full bg-amber-600 text-white text-xl shadow-2xl flex items-center justify-center hover:bg-amber-500 transition">
              🚶
            </button>
          )}
          <button onClick={() => setMenuAgregarAbierto(v => !v)}
            className="w-14 h-14 rounded-full bg-indigo-600 text-white text-2xl font-bold shadow-2xl flex items-center justify-center hover:bg-indigo-500 transition">
            {menuAgregarAbierto ? '✕' : '➕'}
          </button>
        </div>
      ) : !tipoColocando && dibujandoCaminata ? (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-[1600] bg-amber-600 text-white rounded-2xl px-4 py-3 shadow-2xl flex flex-wrap items-center justify-center gap-2 max-w-[95%]">
          <span className="text-sm font-bold">🚶 Toca el mapa para ir trazando · {puntosCaminata.length} punto{puntosCaminata.length === 1 ? '' : 's'}</span>
          <div className="flex gap-2">
            {puntosCaminata.length > 0 && (
              <button onClick={deshacerUltimoPuntoCaminata} className="text-xs bg-amber-800 hover:bg-amber-700 px-3 py-1.5 rounded-lg font-bold">↩️ Deshacer</button>
            )}
            <button onClick={finalizarTrazoCaminata} disabled={puntosCaminata.length < 2}
              className="text-xs bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 px-3 py-1.5 rounded-lg font-bold">✅ Finalizar</button>
            <button onClick={cancelarTrazoCaminata} className="text-xs bg-amber-900 px-2 py-1.5 rounded-lg font-bold">Cancelar</button>
          </div>
        </div>
      ) : !tipoColocando && formCaminataAbierto ? (
        <div className="absolute inset-0 bg-black/70 z-[2500] flex items-end md:items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-sm p-5 space-y-3 max-h-[90vh] overflow-y-auto">
            <h2 className="text-lg font-black text-white">🚶 Detalles de la Caminata</h2>
            <p className="text-[10px] text-slate-500">{puntosCaminata.length} puntos trazados — al guardar, se ajustan a las calles reales.</p>
            <input placeholder="Título (opcional, ej: Recorrido Barrio Centro)" value={formCaminata.titulo}
              onChange={(e) => setFormCaminata({ ...formCaminata, titulo: e.target.value })}
              className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
            <div className="flex gap-2">
              <input placeholder="Calle de inicio" value={formCaminata.calle_inicio}
                onChange={(e) => setFormCaminata({ ...formCaminata, calle_inicio: e.target.value })}
                className="flex-1 px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
              <input placeholder="Calle final" value={formCaminata.calle_fin}
                onChange={(e) => setFormCaminata({ ...formCaminata, calle_fin: e.target.value })}
                className="flex-1 px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
            </div>
            <input placeholder="¿Por qué calles pasa? (opcional)" value={formCaminata.calles_intermedias}
              onChange={(e) => setFormCaminata({ ...formCaminata, calles_intermedias: e.target.value })}
              className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
            <input placeholder="¿Quién acompaña? (opcional)" value={formCaminata.acompanantes}
              onChange={(e) => setFormCaminata({ ...formCaminata, acompanantes: e.target.value })}
              className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
            <input type="datetime-local" value={formCaminata.fecha}
              onChange={(e) => setFormCaminata({ ...formCaminata, fecha: e.target.value })}
              className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input type="checkbox" checked={formCaminata.agregar_a_agenda}
                onChange={(e) => setFormCaminata({ ...formCaminata, agregar_a_agenda: e.target.checked })} disabled={!formCaminata.fecha} />
              📅 Agregar a la Agenda {!formCaminata.fecha && <span className="text-slate-600">(elige una fecha primero)</span>}
            </label>
            <div className="flex gap-2 pt-1">
              <button onClick={cancelarTrazoCaminata} className="flex-1 py-2.5 rounded-lg bg-slate-800 text-slate-300 text-sm font-bold">Cancelar</button>
              <button onClick={guardarCaminata} disabled={guardandoCaminata}
                className="flex-[2] py-2.5 rounded-lg bg-amber-600 text-white text-sm font-bold disabled:opacity-40">
                {guardandoCaminata ? '⏳ Ajustando a calles reales...' : '✅ Guardar Caminata'}
              </button>
            </div>
          </div>
        </div>
      ) : !posicionConfirmada ? (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-[1600] bg-indigo-600 text-white rounded-2xl px-5 py-3 shadow-2xl flex items-center gap-3">
          <span className="text-sm font-bold">✋ Arrastra el pin 📍 hasta la calle o esquina exacta</span>
          <button onClick={() => setPosicionConfirmada(true)} className="text-xs bg-emerald-500 hover:bg-emerald-400 px-3 py-1.5 rounded-lg font-bold">✅ Confirmar aquí</button>
          <button onClick={cancelarColocacion} className="text-xs bg-indigo-800 px-2 py-1 rounded-lg font-bold">Cancelar</button>
        </div>
      ) : (
        <div className="absolute inset-0 bg-black/70 z-[2500] flex items-end md:items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-sm p-5 space-y-3">
            <h2 className="text-lg font-black text-white">
              {TIPOS_PUNTO.find(t => t.id === tipoColocando)?.ic} Nuevo {TIPOS_PUNTO.find(t => t.id === tipoColocando)?.label}
            </h2>
            <p className="text-[10px] text-slate-500">📍 {puntoNuevo.lat.toFixed(5)}, {puntoNuevo.lng.toFixed(5)}</p>
            {tipoColocando === 'evento' && (
              <>
                <input placeholder="Título del evento" value={formPunto.titulo || ''} onChange={(e) => setFormPunto({ ...formPunto, titulo: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
                <select value={formPunto.tipoEvento || 'evento'} onChange={(e) => setFormPunto({ ...formPunto, tipoEvento: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm">
                  <option value="evento">🎪 Evento</option>
                  <option value="reunion">👥 Reunión</option>
                  <option value="recorrido">🚶 Recorrido</option>
                  <option value="entrevista">🎤 Entrevista</option>
                </select>
                <input type="datetime-local" value={formPunto.fecha_inicio || ''} onChange={(e) => setFormPunto({ ...formPunto, fecha_inicio: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
              </>
            )}
            {tipoColocando === 'promovido' && (
              <>
                <input placeholder="Nombre completo" value={formPunto.nombre || ''} onChange={(e) => setFormPunto({ ...formPunto, nombre: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
                <input placeholder="Teléfono" value={formPunto.telefono || ''} onChange={(e) => setFormPunto({ ...formPunto, telefono: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
              </>
            )}
            {tipoColocando === 'casilla' && (
              <>
                <input placeholder="Número de sección" type="number" value={formPunto.seccion_numero || ''} onChange={(e) => setFormPunto({ ...formPunto, seccion_numero: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
                <input placeholder="Número de casilla (ej: B, C1)" value={formPunto.numero_casilla || ''} onChange={(e) => setFormPunto({ ...formPunto, numero_casilla: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
                <input placeholder="Dirección/referencia" value={formPunto.direccion || ''} onChange={(e) => setFormPunto({ ...formPunto, direccion: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
              </>
            )}
            {['barda', 'espectacular', 'manta'].includes(tipoColocando) && (
              <>
                <input placeholder="Dirección (ej: Calle Francisco I. Madero)" value={formPunto.direccion || ''} onChange={(e) => setFormPunto({ ...formPunto, direccion: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
                <input placeholder="Empresa/proveedor" value={formPunto.empresa || ''} onChange={(e) => setFormPunto({ ...formPunto, empresa: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
                <input placeholder="Costo" type="number" value={formPunto.costo || ''} onChange={(e) => setFormPunto({ ...formPunto, costo: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
              </>
            )}
            {tipoColocando === 'utilitario' && (
              <>
                <input placeholder="¿Qué es? (ej: Playeras talla M)" value={formPunto.direccion || ''} onChange={(e) => setFormPunto({ ...formPunto, direccion: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
                <input placeholder="Cantidad entregada" type="number" value={formPunto.cantidad || ''} onChange={(e) => setFormPunto({ ...formPunto, cantidad: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-white text-sm" />
              </>
            )}
            <div className="flex gap-2 pt-1">
              <button onClick={cancelarColocacion} className="flex-1 py-2.5 rounded-lg bg-slate-800 text-slate-300 text-sm font-bold">Cancelar</button>
              <button onClick={guardarPunto} className="flex-[2] py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-bold">✅ Guardar en el mapa</button>
            </div>
          </div>
        </div>
      )}
      {caminataActiva && (
        <div className="fixed inset-0 bg-black/70 z-[2600] flex items-end md:items-center justify-center p-4" onClick={() => setCaminataActiva(null)}>
          <div className="bg-slate-900 border border-amber-700/40 rounded-2xl w-full max-w-sm p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-black text-white">🚶 {caminataActiva.titulo || 'Caminata'}</h2>
              <button onClick={() => setCaminataActiva(null)} className="text-slate-500 text-xl">✕</button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="bg-slate-800/60 rounded-lg p-3 text-center">
                <div className="text-lg font-black text-white">{caminataActiva.distancia_km} km</div>
                <div className="text-[9px] text-slate-500">Distancia</div>
              </div>
              <div className="bg-slate-800/60 rounded-lg p-3 text-center">
                <div className="text-lg font-black text-white">{caminataActiva.tiempo_estimado_min} min</div>
                <div className="text-[9px] text-slate-500">Tiempo caminando</div>
              </div>
            </div>
            <div className="text-xs text-slate-300 space-y-1">
              {caminataActiva.calle_inicio && <div><strong className="text-slate-500">Inicio:</strong> {caminataActiva.calle_inicio}</div>}
              {caminataActiva.calle_fin && <div><strong className="text-slate-500">Final:</strong> {caminataActiva.calle_fin}</div>}
              {caminataActiva.calles_intermedias && <div><strong className="text-slate-500">Por dónde pasa:</strong> {caminataActiva.calles_intermedias}</div>}
              {caminataActiva.acompanantes && <div><strong className="text-slate-500">Acompañan:</strong> {caminataActiva.acompanantes}</div>}
              {caminataActiva.fecha && <div><strong className="text-slate-500">Fecha:</strong> {new Date(caminataActiva.fecha).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' })}</div>}
            </div>
            <button onClick={() => borrarCaminata(caminataActiva.id)} className="w-full py-2 rounded-lg bg-red-600/80 text-white text-xs font-bold">🗑️ Borrar esta caminata</button>
          </div>
        </div>
      )}
      {mostrarResumenMunicipio && (
        <div className="fixed inset-0 bg-black/70 z-[2500] flex items-center justify-center p-4" onClick={() => setMostrarResumenMunicipio(false)}>
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-md max-h-[85vh] overflow-y-auto p-5" onClick={(e) => e.stopPropagation()}>
            {cargandoResumen && <div className="text-center text-slate-500 py-10">⏳ Calculando ficha técnica...</div>}
            {!cargandoResumen && resumenMunicipio && (
              <div className="space-y-4">
                <div className="flex items-start justify-between">
                  <div>
                    <h2 className="text-xl font-black text-white">{resumenMunicipio.municipio}</h2>
                    <p className="text-xs text-slate-500">{resumenMunicipio.total_secciones} secciones electorales</p>
                  </div>
                  <button onClick={() => setMostrarResumenMunicipio(false)} className="text-slate-500 hover:text-white">✕</button>
                </div>
                {resumenMunicipio.gobierna_actualmente && (
                  <div className="inline-block px-3 py-1.5 rounded-full text-xs font-bold" style={{ background: `${PARTIDOS[resumenMunicipio.gobierna_actualmente]?.color}22`, color: PARTIDOS[resumenMunicipio.gobierna_actualmente]?.color }}>
                    👑 Gobierna: {resumenMunicipio.gobierna_actualmente.toUpperCase()}
                  </div>
                )}
                <div>
                  <div className="text-[10px] font-bold text-slate-500 uppercase mb-2">👥 Población electoral</div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="bg-slate-800/60 rounded-lg p-2.5"><div className="text-lg font-black text-white">{resumenMunicipio.poblacion_electoral.lista_nominal?.toLocaleString()}</div><div className="text-[9px] text-slate-500">Lista nominal</div></div>
                    <div className="bg-slate-800/60 rounded-lg p-2.5"><div className="text-lg font-black text-white">{resumenMunicipio.poblacion_electoral.votos_totales?.toLocaleString()}</div><div className="text-[9px] text-slate-500">Votos totales</div></div>
                    <div className="bg-slate-800/60 rounded-lg p-2.5"><div className="text-lg font-black text-white">{resumenMunicipio.poblacion_electoral.participacion_pct ?? 'N/D'}%</div><div className="text-[9px] text-slate-500">Participación</div></div>
                    <div className="bg-slate-800/60 rounded-lg p-2.5"><div className="text-lg font-black text-white">{resumenMunicipio.poblacion_electoral.casillas}</div><div className="text-[9px] text-slate-500">Casillas</div></div>
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-bold text-slate-500 uppercase mb-2">🚦 Semáforo electoral ({resumenMunicipio.total_secciones} secciones)</div>
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="bg-emerald-500/10 rounded-lg p-2"><div className="text-lg font-black text-emerald-400">{resumenMunicipio.semaforo.ganamos}</div><div className="text-[9px] text-slate-400">Ganamos</div></div>
                    <div className="bg-amber-500/10 rounded-lg p-2"><div className="text-lg font-black text-amber-400">{resumenMunicipio.semaforo.disputa}</div><div className="text-[9px] text-slate-400">Disputa</div></div>
                    <div className="bg-red-500/10 rounded-lg p-2"><div className="text-lg font-black text-red-400">{resumenMunicipio.semaforo.recuperar}</div><div className="text-[9px] text-slate-400">Recuperar</div></div>
                  </div>
                </div>
                {resumenMunicipio.resultados_historicos.anio ? (
                  <div>
                    <div className="text-[10px] font-bold text-slate-500 uppercase mb-2">📊 Resultados acumulados ({resumenMunicipio.resultados_historicos.anio})</div>
                    <div className="space-y-1.5">
                      {Object.entries(resumenMunicipio.resultados_historicos.votos_por_partido).sort((a, b) => b[1] - a[1]).map(([p, v]) => (
                        <div key={p}>
                          <div className="flex justify-between text-xs mb-0.5">
                            <span className="font-bold text-slate-300">{p.toUpperCase()}</span>
                            <span className="text-slate-400">{v.toLocaleString()} ({Math.round(v / resumenMunicipio.resultados_historicos.total_votos * 100)}%)</span>
                          </div>
                          <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                            <div className="h-full rounded-full" style={{ width: `${v / resumenMunicipio.resultados_historicos.total_votos * 100}%`, background: PARTIDOS[p]?.color || '#64748b' }} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="text-xs text-amber-400 bg-amber-500/10 rounded-lg p-2">⚠️ Sin datos históricos para este tipo de elección</div>
                )}
                <div className="border-t border-slate-800 pt-3">
                  <div className="text-[10px] font-bold text-slate-500 uppercase mb-2">🎯 Tu avance</div>
                  <div className="grid grid-cols-3 gap-2 text-center mb-2">
                    <div><div className="text-emerald-400 font-black">{resumenMunicipio.promovidos.si_va}</div><div className="text-[9px] text-slate-500">Sí van</div></div>
                    <div><div className="text-slate-500 font-black">{resumenMunicipio.promovidos.sin_definir}</div><div className="text-[9px] text-slate-500">Sin def.</div></div>
                    <div><div className="text-red-400 font-black">{resumenMunicipio.promovidos.no_va}</div><div className="text-[9px] text-slate-500">No van</div></div>
                  </div>
                  <div className="text-xs text-slate-300 text-center">
                    <strong className="text-white">{resumenMunicipio.total_promovidos}</strong> promovidos ·
                    <strong className="text-indigo-400"> {resumenMunicipio.penetracion_pct}%</strong> de penetración sobre el padrón
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
