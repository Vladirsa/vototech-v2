import { useEffect, useMemo, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../lib/authStore';
import api from '../lib/api';
import { COLOR_PARTIDO } from '../components/InsigniaPartido';

/**
 * 🆕 DIAGNÓSTICO ELECTORAL MUNICIPAL (descargable en PDF)
 *
 * Reporte de un municipio armado con TODAS las elecciones cargadas y el
 * perfil del Censo. Se ve como documento (fondo blanco) y el botón
 * "Descargar PDF" usa la impresión del navegador → "Guardar como PDF".
 * Todo se calcula en el servidor (/api/priorizacion/diagnostico/:clave);
 * aquí solo se dibuja. Datos agregados por sección, nunca personales.
 * Va sin el menú de la app (para que el PDF salga limpio), pero pide sesión.
 */

const nombrePartido = (p) => COLOR_PARTIDO[p]?.nombre || (p ? p.toUpperCase() : '?');
const colorPartido = (p) => COLOR_PARTIDO[p]?.color || '#64748b';
const num = (x) => (Number.isFinite(x) ? Math.round(x).toLocaleString('es-MX') : 'N/D');
const pctDe = (a, b) => (Number.isFinite(a) && b > 0 ? (a / b) * 100 : null);
const fmtPct = (x, dec = 0) => (x == null ? 'N/D' : `${x.toFixed(dec)}%`);

// Mapa del municipio en SVG (proyección simple, suficiente a esta escala)
function MapaMunicipio({ features, clasificacion }) {
  const dibujo = useMemo(() => {
    if (!features?.length) return null;
    const anillos = [];
    features.forEach((f) => {
      const g = f.geometry; if (!g) return;
      const polys = g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates];
      polys.forEach((poly) => anillos.push({ seccion: f.properties.seccion, anillo: poly[0] }));
    });
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    anillos.forEach(({ anillo }) => anillo.forEach(([x, y]) => {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }));
    const k = Math.cos((((minY + maxY) / 2) * Math.PI) / 180);
    const ancho = 640; const escala = ancho / ((maxX - minX) * k || 1);
    const alto = Math.min(620, (maxY - minY) * escala);
    const esc = Math.min(escala, alto / ((maxY - minY) || 1));
    const paths = anillos.map(({ seccion, anillo }) => ({
      seccion,
      d: anillo.map(([x, y], i) => `${i ? 'L' : 'M'}${((x - minX) * k * esc).toFixed(1)},${((maxY - y) * esc).toFixed(1)}`).join('') + 'Z',
    }));
    return { paths, w: (maxX - minX) * k * esc, h: (maxY - minY) * esc };
  }, [features]);
  if (!dibujo) return <p className="nota">No hay cartografía cargada para este municipio.</p>;
  const relleno = (sec) => {
    const c = clasificacion[sec];
    if (!c) return { fill: '#f1f5f9', opacity: 1 };
    if (c.t === 'disputa') return { fill: '#cbd5e1', opacity: 1 };
    return { fill: colorPartido(c.g), opacity: c.t === 'bastion' ? 1 : 0.45 };
  };
  return (
    <svg viewBox={`0 0 ${dibujo.w} ${dibujo.h}`} style={{ width: '100%', maxHeight: '92mm', display: 'block', margin: '0 auto' }} role="img" aria-label="Mapa de secciones por tipo">
      {dibujo.paths.map((p, i) => {
        const r = relleno(p.seccion);
        return <path key={i} d={p.d} fill={r.fill} fillOpacity={r.opacity} stroke="#ffffff" strokeWidth="0.6"><title>{`Sección ${p.seccion}`}</title></path>;
      })}
    </svg>
  );
}

// Gráfica de barras: % de cada partido principal por elección
function GraficaElecciones({ elecciones, partidos }) {
  const W = 720, H = 250, mx = 34, my = 26, base = H - 40;
  const max = Math.max(10, ...elecciones.flatMap((e) => partidos.map((p) => pctDe(e.votos[p] || 0, e.total) || 0)));
  const tope = Math.ceil(max / 10) * 10;
  const anchoGrupo = (W - mx - 10) / elecciones.length; const bw = Math.min(22, (anchoGrupo - 14) / partidos.length);
  const y = (v) => base - (v / tope) * (base - my);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%' }} role="img" aria-label="Porcentaje por partido en cada elección">
      {[0, 0.25, 0.5, 0.75, 1].map((t) => (
        <g key={t}><line x1={mx} x2={W - 6} y1={y(tope * t)} y2={y(tope * t)} stroke="#e2e8f0" />
          <text x={mx - 6} y={y(tope * t) + 3} fontSize="9" textAnchor="end" fill="#64748b">{Math.round(tope * t)}%</text></g>
      ))}
      {elecciones.map((e, i) => {
        const x0 = mx + i * anchoGrupo + (anchoGrupo - bw * partidos.length - 2 * (partidos.length - 1)) / 2;
        return (
          <g key={e.etiqueta}>
            {partidos.map((p, j) => {
              const v = pctDe(e.votos[p] || 0, e.total) || 0; const x = x0 + j * (bw + 2);
              return (
                <g key={p}>
                  <rect x={x} y={y(v)} width={bw} height={Math.max(0, base - y(v))} rx="2" fill={colorPartido(p)}><title>{`${nombrePartido(p)} · ${e.etiqueta}: ${v.toFixed(1)}%`}</title></rect>
                  {v >= 10 && <text x={x + bw / 2} y={y(v) - 3} fontSize="8" textAnchor="middle" fill="#334155">{Math.round(v)}</text>}
                </g>
              );
            })}
            {e.etiqueta.split(/ (?=\d{4}$)/).map((t, k) => (
              <text key={k} x={mx + i * anchoGrupo + anchoGrupo / 2} y={base + 13 + k * 11} fontSize="9" textAnchor="middle" fill="#475569">{t}</text>
            ))}
          </g>
        );
      })}
      <line x1={mx} x2={W - 6} y1={base} y2={base} stroke="#94a3b8" />
    </svg>
  );
}

export default function Diagnostico() {
  const token = useAuth((s) => s.token);
  if (!token) return <Navigate to={localStorage.getItem('vototech_refresh_token') ? '/app' : '/login'} replace />;
  return <DiagnosticoContenido />;
}

function DiagnosticoContenido() {
  const { clave } = useParams();
  const navegar = useNavigate();
  const [campana, setCampana] = useState(null);
  const [municipios, setMunicipios] = useState([]);
  const [datos, setDatos] = useState(null);
  const [geo, setGeo] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get('/auth/mi-campana').then((r) => setCampana(r.data.data || r.data)).catch(() => setError('No se pudo leer tu campaña.'));
  }, []);
  const estadoId = campana?.estado_id;
  useEffect(() => {
    if (!estadoId) return;
    api.get(`/geo/municipios/${estadoId}`).then((r) => setMunicipios(r.data.data || [])).catch(() => setMunicipios([]));
    api.get(`/geo/secciones/${estadoId}`).then((r) => setGeo(r.data.data)).catch(() => setGeo(null));
  }, [estadoId]);
  useEffect(() => {
    if (!clave) { setDatos(null); return; }
    setCargando(true); setError('');
    api.get(`/priorizacion/diagnostico/${clave}`)
      .then((r) => setDatos(r.data.data))
      .catch((e) => { setDatos(null); setError(e.response?.data?.error || 'No se pudo generar el diagnóstico.'); })
      .finally(() => setCargando(false));
  }, [clave]);
  useEffect(() => { if (datos) document.title = `Diagnóstico electoral · ${datos.municipio}`; }, [datos]);

  const featuresMunicipio = useMemo(
    () => (geo?.features || []).filter((f) => Number(f.properties.municipio) === Number(clave)),
    [geo, clave]
  );

  const calc = useMemo(() => {
    if (!datos) return null;
    const E = datos.elecciones;
    const pct = (e, p) => pctDe(e?.votos[p] || 0, e?.total) || 0;
    const totalPorPartido = {};
    E.forEach((e) => Object.entries(e.votos).forEach(([p, v]) => { totalPorPartido[p] = (totalPorPartido[p] || 0) + v; }));
    const partidosTabla = Object.keys(totalPorPartido).sort((a, b) => totalPorPartido[b] - totalPorPartido[a]).filter((p) => p !== 'independiente').slice(0, 7);
    const partidos4 = partidosTabla.slice(0, 4);
    const masVotado = (e) => Object.entries(e.votos).sort((a, b) => b[1] - a[1])[0]?.[0];
    const pres = E.find((e) => e.tipo === 'presidencial'); const ayu = E.find((e) => e.tipo === 'ayuntamiento');
    const n = datos.secciones_analizadas || 1; const r = datos.resumen;
    const lnClas = r.bastion.ln + r.ventaja.ln + r.disputa.ln;
    const parts = E.map((e) => e.participacion).filter((x) => x != null);
    const partProm = parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : null;
    const dominante = Object.entries(datos.ganadores).sort((a, b) => b[1] - a[1])[0]?.[0];
    const hallazgos = [];
    if (ayu) hallazgos.push(<><b>{nombrePartido(masVotado(ayu))}</b> fue el partido más votado en {ayu.etiqueta} ({pct(ayu, masVotado(ayu)).toFixed(1)}%){pres ? <>; en {pres.etiqueta} el más votado fue <b>{nombrePartido(masVotado(pres))}</b> ({pct(pres, masVotado(pres)).toFixed(1)}%)</> : null}.</>);
    hallazgos.push(<>De {n} secciones, {r.bastion.n} ({Math.round(r.bastion.n / n * 100)}%) son bastión, {r.ventaja.n} ({Math.round(r.ventaja.n / n * 100)}%) tienen ventaja de un partido y <b>{r.disputa.n} ({Math.round(r.disputa.n / n * 100)}%) están en disputa</b>, con {num(r.disputa.ln)} electores ({lnClas ? Math.round(r.disputa.ln / lnClas * 100) : 0}% de la lista nominal).</>);
    if (partProm != null) hallazgos.push(<>La participación promedio en {E.length} elecciones fue de {partProm.toFixed(0)}%: alrededor de {num(datos.lista_nominal * (1 - partProm / 100))} electores no votan en una elección típica.</>);
    let difMax = null;
    if (pres && ayu) {
      const p = partidosTabla.reduce((m, x) => (Math.abs(pct(ayu, x) - pct(pres, x)) > Math.abs(pct(ayu, m) - pct(pres, m)) ? x : m), partidosTabla[0]);
      difMax = { p, d: pct(ayu, p) - pct(pres, p) };
      hallazgos.push(<>Voto diferenciado: el partido con más diferencia entre Presidencia y Ayuntamiento es <b>{nombrePartido(p)}</b> ({difMax.d > 0 ? '+' : ''}{difMax.d.toFixed(1)} puntos).</>);
    }
    return { E, pct, partidosTabla, partidos4, masVotado, pres, ayu, n, r, partProm, dominante, hallazgos };
  }, [datos]);

  const d = datos?.demografia;
  const perfil = d ? [
    ['Población 2020', num(d.pobtot)],
    ['Lista nominal (INE)', num(d.ln_total)],
    ['Mujeres en lista nominal', fmtPct(pctDe(d.ln_mujeres, d.ln_total))],
    ['Jóvenes 18–24 (de los adultos)', fmtPct(pctDe(d.p_18a24, d.p_18ymas))],
    ['Adultos 60+ (de los adultos)', fmtPct(pctDe(d.p_60ymas, d.p_18ymas))],
    ['Escolaridad promedio', d.graproes != null ? `${d.graproes.toFixed(1)} años` : 'N/D'],
    ['Sin servicio de salud', fmtPct(pctDe(d.psinder, d.pobtot))],
    ['Hogares con internet', fmtPct(pctDe(d.vph_inter, d.tvivparhab))],
    ['Hogares con auto', fmtPct(pctDe(d.vph_autom, d.tvivparhab))],
    ['Desempleo', fmtPct(pctDe(d.pdesocup, d.pea), 1)],
  ].filter(([, v]) => v !== 'N/D') : [];
  const hoy = new Date().toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' });

  return (
    <div className="diag">
      <style>{`
        .diag{background:#e2e8f0;min-height:100vh;color:#1e293b;font-family:Arial,Helvetica,sans-serif}
        .diag .barra{position:sticky;top:0;z-index:5;background:#0f172a;color:#fff;padding:10px 16px;display:flex;flex-wrap:wrap;gap:8px;align-items:center}
        .diag .barra select{background:#1e293b;color:#fff;border:1px solid #334155;border-radius:8px;padding:8px;font-size:14px;max-width:100%;flex:1;min-width:180px}
        .diag .barra button{border-radius:8px;padding:9px 14px;font-weight:bold;font-size:14px}
        .diag .hoja{background:#fff;max-width:820px;margin:16px auto;padding:28px 32px;box-shadow:0 1px 3px rgba(0,0,0,.08);font-size:13px;line-height:1.5}
        .diag h1{font-size:28px;color:#1e3a5f;margin:0;font-weight:800}
        .diag h2{font-size:17px;color:#1e3a5f;border-bottom:2px solid #1e3a5f;padding-bottom:3px;margin:22px 0 10px;font-weight:800;break-after:avoid}
        .diag .portada{border-left:6px solid #1e3a5f;padding:4px 0 4px 14px;margin-bottom:14px}
        .diag .sub{color:#475569}
        .diag .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px}
        .diag .kpi{border:1px solid #e2e8f0;border-radius:8px;padding:9px;text-align:center}
        .diag .kpi .v{font-size:19px;font-weight:800;color:#1e3a5f}
        .diag .kpi .l{font-size:10.5px;color:#64748b}
        .diag .tipos{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px;margin:8px 0}
        .diag .tipo{border:1px solid #e2e8f0;border-radius:8px;padding:9px 11px}
        .diag .tipo b{font-size:20px}
        .diag table{border-collapse:collapse;width:100%;margin:8px 0;break-inside:avoid}
        .diag th{background:#1e3a5f;color:#fff;text-align:left;padding:6px 8px;font-size:11px}
        .diag td{padding:5px 8px;border-bottom:1px solid #e2e8f0;font-size:12px}
        .diag tr:nth-child(even) td{background:#f8fafc}
        .diag .r{text-align:right} .diag .nota{font-size:10.5px;color:#64748b}
        .diag ul{margin:6px 0 6px 20px;list-style:disc} .diag li{margin:4px 0}
        .diag .caja{background:#f1f5f9;border-radius:8px;padding:10px 14px;break-inside:avoid}
        .diag .leyenda{display:flex;flex-wrap:wrap;gap:6px 14px;justify-content:center;font-size:11px;color:#334155;margin-top:6px}
        .diag .leyenda span{display:inline-flex;align-items:center;gap:5px}
        .diag .leyenda i{width:12px;height:12px;border-radius:3px;display:inline-block}
        .diag .tabla-scroll{overflow-x:auto}
        .diag .salto{break-before:page}
        @media (max-width:640px){.diag .hoja{padding:18px 16px;margin:8px}}
        @media print{
          @page{size:letter;margin:13mm}
          html,body,#root{background:#fff !important}
          .diag{background:#fff;min-height:0}.diag .barra{display:none}
          .diag .hoja{box-shadow:none;margin:0;max-width:none;padding:0;font-size:11.5px}
          .diag *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
          .diag .tabla-scroll{overflow:visible}
        }
      `}</style>

      <div className="barra">
        <button onClick={() => navegar(-1)} className="bg-slate-700 text-white" aria-label="Regresar">←</button>
        <select value={clave || ''} onChange={(e) => navegar(`/diagnostico/${e.target.value}`)} aria-label="Municipio">
          <option value="" disabled>Elige un municipio…</option>
          {municipios.map((m) => <option key={m.clave_ine} value={m.clave_ine}>{m.nombre}</option>)}
        </select>
        <button onClick={() => window.print()} disabled={!datos} className="bg-indigo-600 text-white disabled:opacity-40">⬇️ Descargar PDF</button>
      </div>

      {!clave && <div className="hoja"><h1>Diagnóstico electoral</h1><p className="sub">Elige arriba el municipio. El reporte se arma con todas las elecciones cargadas y el perfil del Censo; con el botón <b>Descargar PDF</b> eliges “Guardar como PDF”.</p></div>}
      {cargando && <div className="hoja"><p className="sub">⏳ Armando el diagnóstico…</p></div>}
      {error && <div className="hoja"><p style={{ color: '#b91c1c' }}>⚠️ {error}</p></div>}

      {datos && calc && !cargando && (
        <div className="hoja">
          <div className="portada">
            <h1>Diagnóstico electoral</h1>
            <div className="sub"><b>{datos.municipio}</b>, {datos.estado} · Preparado por VotoTech · {hoy}</div>
          </div>

          {calc.E.length === 0 ? (
            <p className="sub">Este municipio todavía no tiene resultados electorales cargados.</p>
          ) : (<>
            <h2>Resumen ejecutivo</h2>
            <div className="kpis">
              <div className="kpi"><div className="v">{num(datos.lista_nominal)}</div><div className="l">Electores (lista nominal)</div></div>
              <div className="kpi"><div className="v">{datos.secciones_analizadas}</div><div className="l">Secciones analizadas</div></div>
              <div className="kpi"><div className="v">{fmtPct(calc.partProm)}</div><div className="l">Participación promedio</div></div>
              <div className="kpi"><div className="v">{nombrePartido(calc.dominante)}</div><div className="l">Más votado en más secciones</div></div>
              <div className="kpi"><div className="v">{calc.r.disputa.n}</div><div className="l">Secciones en disputa</div></div>
            </div>
            <h3 style={{ fontSize: 14, fontWeight: 800, margin: '12px 0 4px' }}>Hallazgos principales</h3>
            <ul>{calc.hallazgos.map((h, i) => <li key={i}>{h}</li>)}</ul>

            <h2>Clasificación de las secciones</h2>
            <p>Cada sección se clasificó con sus resultados en <b>{calc.E.length} elecciones</b> ({calc.E.map((e) => e.etiqueta).join(', ')}):</p>
            <div className="tipos">
              <div className="tipo"><b>{calc.r.bastion.n}</b> bastión<br /><span className="nota">El mismo partido fue el más votado en todas, con margen promedio de 15 puntos o más. {num(calc.r.bastion.ln)} electores.</span></div>
              <div className="tipo"><b>{calc.r.ventaja.n}</b> con ventaja<br /><span className="nota">El mismo partido en todas, con margen de 5 a 15 puntos. {num(calc.r.ventaja.ln)} electores.</span></div>
              <div className="tipo" style={{ borderColor: '#94a3b8' }}><b>{calc.r.disputa.n}</b> en disputa<br /><span className="nota">El partido más votado cambió entre elecciones o el margen promedio es menor a 5 puntos. {num(calc.r.disputa.ln)} electores.</span></div>
            </div>
            <MapaMunicipio features={featuresMunicipio} clasificacion={datos.clasificacion} />
            <div className="leyenda">
              {Object.entries(datos.ganadores).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([p]) => (
                <span key={p}><i style={{ background: colorPartido(p) }} />Bastión {nombrePartido(p)} <i style={{ background: colorPartido(p), opacity: 0.45 }} />Ventaja</span>
              ))}
              <span><i style={{ background: '#cbd5e1' }} />Disputa</span>
            </div>

            <div className="salto" />
            <h2>Resultados por elección</h2>
            <GraficaElecciones elecciones={calc.E} partidos={calc.partidos4} />
            <div className="leyenda">{calc.partidos4.map((p) => <span key={p}><i style={{ background: colorPartido(p) }} />{nombrePartido(p)}</span>)}</div>
            <div className="tabla-scroll">
              <table>
                <thead><tr><th>Elección</th>{calc.partidosTabla.map((p) => <th key={p} className="r">{nombrePartido(p)}</th>)}<th className="r">Particip.</th><th>Más votado</th></tr></thead>
                <tbody>{calc.E.map((e) => (
                  <tr key={e.etiqueta}><td>{e.etiqueta}</td>{calc.partidosTabla.map((p) => <td key={p} className="r">{calc.pct(e, p).toFixed(1)}%</td>)}
                    <td className="r">{fmtPct(e.participacion, 1)}</td><td><b>{nombrePartido(calc.masVotado(e))}</b></td></tr>
                ))}</tbody>
              </table>
            </div>
            <p className="nota">Votos de coalición repartidos entre los partidos que la forman (método del INE). Porcentajes sobre votos a partidos. Participación con la lista nominal más reciente.</p>

            {calc.pres && calc.ayu && (
              <div style={{ breakInside: 'avoid' }}>
                <h2>Voto diferenciado: Presidencia vs Ayuntamiento</h2>
                <p>Misma gente, mismo día: si un partido saca mucho más (o mucho menos) en Ayuntamiento que en Presidencia, ahí pesó el <b>candidato local</b> más que la marca.</p>
                <table>
                  <thead><tr><th>Partido</th><th className="r">Presidencia</th><th className="r">Ayuntamiento</th><th className="r">Diferencia (puntos)</th></tr></thead>
                  <tbody>{calc.partidosTabla.map((p) => {
                    const dif = calc.pct(calc.ayu, p) - calc.pct(calc.pres, p);
                    return <tr key={p}><td>{nombrePartido(p)}</td><td className="r">{calc.pct(calc.pres, p).toFixed(1)}%</td><td className="r">{calc.pct(calc.ayu, p).toFixed(1)}%</td><td className="r"><b>{dif > 0 ? '+' : ''}{dif.toFixed(1)}</b></td></tr>;
                  })}</tbody>
                </table>
              </div>
            )}

            {perfil.length > 0 && (
              <div style={{ breakInside: 'avoid' }}>
                <h2>Perfil de la población</h2>
                <div className="kpis">{perfil.map(([l, v]) => <div key={l} className="kpi"><div className="v">{v}</div><div className="l">{l}</div></div>)}</div>
                <p className="nota">Fuente: INEGI, Censo 2020 a escala de sección electoral; INE, lista nominal por sexo.</p>
              </div>
            )}

            <div className="salto" />
            <h2>Las 20 secciones prioritarias</h2>
            {datos.prioritarias.length === 0 ? <p className="sub">No hay secciones en disputa en este municipio: la tarea es cuidar y movilizar.</p> : (<>
              <p>Secciones <b>en disputa</b> con más electores y menor margen (puntaje = electores ÷ (1 + margen promedio)). Es donde una brigada rinde más votos.</p>
              <div className="tabla-scroll">
                <table>
                  <thead><tr><th>#</th><th>Sección</th><th className="r">Electores</th><th className="r">Margen prom. (pts)</th><th>Más votado en las elecciones</th><th className="r">Particip.</th></tr></thead>
                  <tbody>{datos.prioritarias.map((s, i) => (
                    <tr key={s.seccion}><td>{i + 1}</td><td>{s.seccion}</td><td className="r">{num(s.ln)}</td><td className="r">{s.margen.toFixed(1)}</td><td>{s.secuencia.map(nombrePartido).join(' → ')}</td><td className="r">{s.participacion != null ? `${s.participacion}%` : 'N/D'}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </>)}

            <h2>Recomendaciones</h2>
            <div className="caja"><ul>
              {calc.r.disputa.n > 0 && <li><b>Concentrar brigadas</b> en las {calc.r.disputa.n} secciones en disputa, empezando por las de la tabla.</li>}
              <li><b>Bastiones:</b> asegurar estructura y movilización el día de la elección; no son prioridad de convencimiento.</li>
              {calc.partProm != null && <li><b>Abstención:</b> con {calc.partProm.toFixed(0)}% de participación, motivar a votar a simpatizantes que no votan puede pesar más que convencer opositores.</li>}
              <li><b>Mensaje:</b> ajustarlo al perfil de cada sección (jóvenes, adultos mayores, acceso a salud e internet); VotoTech lo muestra en la ficha de cada sección.</li>
            </ul></div>

            <h2>Metodología y fuentes</h2>
            <ul className="nota">
              <li>Resultados oficiales por casilla (OPLE e INE), agregados por sección.</li>
              <li>Se comparan <b>partidos</b>, no coaliciones: el ganador oficial de una elección con coaliciones puede ser distinto al partido más votado.</li>
              <li>Margen = diferencia en puntos entre el 1.º y el 2.º partido en cada elección, promediada. Participación = votos a partidos ÷ lista nominal.</li>
              <li>Datos agregados por sección; no se usa ningún dato personal ni el padrón electoral.</li>
            </ul>
          </>)}
        </div>
      )}
    </div>
  );
}
