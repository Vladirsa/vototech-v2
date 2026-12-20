// ═══════════════════════════════════════════════════════════════════
//  landing.js — interacciones de vototech.com.mx
//  Componentes: HeroElectoralMap, MexicoStateSelector,
//  InteractiveProductShowcase, CampaignQuoteCalculator.
//  Todo lo numérico del mapa y del Día D es SIMULADO (ilustrativo) y
//  así se rotula en pantalla. Archivo externo porque la política de
//  seguridad del sitio bloquea los scripts escritos dentro del HTML.
// ═══════════════════════════════════════════════════════════════════
(function () {
  'use strict';

  var WA = 'https://wa.me/522461217072';
  var COTIZAR = 'https://vototech-v2.vercel.app/cotizar';
  var DEMO = 'https://vototech-v2.vercel.app/login?demo=1';
  var SVGNS = 'http://www.w3.org/2000/svg';
  var reducir = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function $(id) { return document.getElementById(id); }
  function fmt(n) { return Math.round(n).toLocaleString('es-MX'); }
  function wa(texto) { return WA + '?text=' + encodeURIComponent(texto); }
  function mk(tag, attrs, texto) {
    var e = document.createElementNS(SVGNS, tag);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (texto) e.textContent = texto;
    return e;
  }

  // Generador pseudoaleatorio con semilla: el mapa de ejemplo se ve igual
  // para todos y en cada visita.
  function semilla(n) {
    return function () { n |= 0; n = (n + 0x6D2B79F5) | 0; var t = Math.imul(n ^ (n >>> 15), 1 | n);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  // ───────────────────────────────────────────────────────────────
  // 1. HeroElectoralMap — secciones de ejemplo (hexágonos) con 3 tipos
  // ───────────────────────────────────────────────────────────────
  var NOMBRE_TIPO = { crit: 'Crítica', disp: 'En disputa', cons: 'Consolidar' };

  function construirMapa(svg, opciones) {
    var rnd = semilla(opciones.semilla);
    var R = 27, cols = 12, filas = 8, ox = 30, oy = 22;
    var W = Math.sqrt(3) * R;
    var f1 = rnd() * 6, f2 = rnd() * 6, f3 = rnd() * 6;
    var celdas = [];
    for (var r = 0; r < filas; r++) {
      for (var c = 0; c < cols; c++) {
        var cx = ox + W * (c + 0.5 * (r % 2)) + W / 2;
        var cy = oy + R * 1.5 * r + R;
        // máscara en forma de territorio irregular
        var dx = (cx - 290) / 270, dy = (cy - 186) / 170;
        var borde = dx * dx + dy * dy + (rnd() - 0.5) * 0.35;
        if (borde > 1) continue;
        var v = Math.sin(cx * 0.021 + f1) + Math.cos(cy * 0.03 + f2) + Math.sin((cx + cy) * 0.013 + f3) + (rnd() - 0.5) * 0.5;
        var tipo = v < -0.55 ? 'crit' : (v < 0.65 ? 'disp' : 'cons');
        var meta = Math.round(180 + rnd() * 340);
        var ratio = tipo === 'crit' ? 0.12 + rnd() * 0.28 : tipo === 'disp' ? 0.4 + rnd() * 0.3 : 0.72 + rnd() * 0.3;
        var casillas = 4 + Math.floor(rnd() * 6);
        var cubiertas = Math.min(casillas, Math.round(casillas * (ratio > 1 ? 1 : ratio + (rnd() - 0.5) * 0.2)));
        celdas.push({ cx: cx, cy: cy, tipo: tipo, num: 1000 + Math.floor(rnd() * 8999), meta: meta,
                      prom: Math.round(meta * ratio), casillas: casillas, cubiertas: Math.max(0, cubiertas) });
      }
    }
    var puntos = [];
    for (var i = 0; i < 6; i++) { var a = Math.PI / 180 * (60 * i - 30); puntos.push([(R - 1.5) * Math.cos(a), (R - 1.5) * Math.sin(a)]); }
    celdas.forEach(function (d, idx) {
      var p = mk('polygon', { points: puntos.map(function (q) { return (d.cx + q[0]).toFixed(1) + ',' + (d.cy + q[1]).toFixed(1); }).join(' '),
        class: 'sec ' + d.tipo });
      if (opciones.interactivo) {
        p.setAttribute('tabindex', '0'); p.setAttribute('role', 'button');
        p.setAttribute('aria-label', 'Sección de ejemplo ' + d.num + ', ' + NOMBRE_TIPO[d.tipo]);
        var elegir = function () { opciones.alElegir(d, p); };
        p.addEventListener('mouseenter', elegir); p.addEventListener('focus', elegir); p.addEventListener('click', elegir);
      }
      d.el = p; svg.appendChild(p);
    });
    return celdas;
  }

  function mapaHero() {
    var svg = $('secmap-svg'), info = $('secmap-info');
    if (!svg || !info) return;
    var seleccion = null, celdas;

    function resumen() {
      var t = { crit: 0, disp: 0, cons: 0 }, prom = 0, meta = 0;
      celdas.forEach(function (d) { t[d.tipo]++; prom += d.prom; meta += d.meta; });
      info.innerHTML = '<b>Resumen del ejemplo</b><span>' + celdas.length + ' secciones · ' + fmt(prom) + ' promovidos de ' + fmt(meta) +
        ' de meta (' + Math.round(prom / meta * 100) + '%)</span><em>Toca o pasa el cursor sobre una sección.</em>';
    }
    function detalle(d) {
      info.innerHTML = '<b>Sección ' + d.num + ' <i class="tg ' + d.tipo + '">' + NOMBRE_TIPO[d.tipo] + '</i></b>' +
        '<span>Meta de votos: ' + fmt(d.meta) + ' · Promovidos activos: ' + fmt(d.prom) + ' (' + Math.round(d.prom / d.meta * 100) + '%)</span>' +
        '<span>Casillas cubiertas: ' + d.cubiertas + ' de ' + d.casillas + '</span>';
    }
    celdas = construirMapa(svg, { semilla: 71, interactivo: true, alElegir: function (d, el) {
      if (seleccion) seleccion.el.classList.remove('sel');
      seleccion = d; el.classList.add('sel'); detalle(d);
    } });
    resumen();
    svg.addEventListener('mouseleave', function () { if (seleccion) seleccion.el.classList.remove('sel'); seleccion = null; resumen(); });

    // Movimiento "en vivo" simulado: una sección suma promovidos cada par de segundos.
    if (!reducir) {
      setInterval(function () {
        if (seleccion || document.hidden) return;
        var d = celdas[Math.floor(Math.random() * celdas.length)];
        d.prom = Math.min(Math.round(d.meta * 1.05), d.prom + 1 + Math.floor(Math.random() * 3));
        d.el.classList.add('tick'); setTimeout(function () { d.el.classList.remove('tick'); }, 700);
        resumen();
      }, 2200);
    }
    window.__mapaHeroListo = true;
  }

  // ───────────────────────────────────────────────────────────────
  // 2. MexicoStateSelector — mapa de 32 estados + buscador + ficha
  //    Distritos federales: 300 en total (suman 300 entre los 32).
  // ───────────────────────────────────────────────────────────────
  var DISTRITOS = { 'Aguascalientes':3,'Baja California':8,'Baja California Sur':2,'Campeche':2,'Coahuila':8,'Colima':2,
    'Chiapas':13,'Chihuahua':9,'Ciudad de México':22,'Durango':4,'Guanajuato':15,'Guerrero':9,'Hidalgo':7,'Jalisco':20,
    'México':41,'Michoacán':12,'Morelos':5,'Nayarit':3,'Nuevo León':14,'Oaxaca':10,'Puebla':15,'Querétaro':5,
    'Quintana Roo':4,'San Luis Potosí':7,'Sinaloa':7,'Sonora':7,'Tabasco':6,'Tamaulipas':9,'Tlaxcala':3,'Veracruz':19,
    'Yucatán':5,'Zacatecas':4 };
  var NOMBRE_VISIBLE = { 'México': 'Estado de México' };
  var TIPOS = {
    ejecutiva:   { cargo: 'Presidencia Municipal o Gubernatura', hint: 'Presidencias municipales, de comunidad y gubernaturas.' },
    legislativa: { cargo: 'Diputación Local o Federal',          hint: 'Diputaciones locales y federales, y senadurías.' },
    judicial:    { cargo: 'una candidatura judicial',            hint: 'Jueces y magistrados, federales y estatales.' }
  };

  function sinAcentos(t) { return t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }

  function selectorEstados() {
    var g = $('mapa-secciones'), lista = $('mx-lista'), ficha = $('mx-ficha'), buscar = $('mx-buscar'), hint = $('mx-tipo-hint');
    if (!g || !lista) return;
    var paths = {}; var nombres = Object.keys(DISTRITOS).sort(function (a, b) { return a.localeCompare(b, 'es'); });
    var tipo = 'ejecutiva', actual = null;

    Array.prototype.forEach.call(g.querySelectorAll('path'), function (p) {
      var n = p.getAttribute('data-estado'); paths[n] = p;
      p.setAttribute('tabindex', '0'); p.setAttribute('role', 'button');
      p.setAttribute('aria-label', (NOMBRE_VISIBLE[n] || n));
      p.addEventListener('click', function () { elegir(n); });
      p.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); elegir(n); } });
      p.addEventListener('mouseenter', function () { if (!actual) mostrar(n, true); });
      p.addEventListener('mouseleave', function () { if (!actual) vacio(); });
    });

    nombres.forEach(function (n) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'mx-chip'; b.setAttribute('role', 'listitem');
      b.setAttribute('data-n', n); b.textContent = NOMBRE_VISIBLE[n] || n;
      b.addEventListener('click', function () { elegir(n); }); lista.appendChild(b);
    });

    function filtrar() {
      var q = sinAcentos(buscar.value.trim());
      Array.prototype.forEach.call(lista.children, function (b) {
        var ok = !q || sinAcentos(b.textContent).indexOf(q) > -1; b.hidden = !ok;
      });
      Object.keys(paths).forEach(function (n) {
        var ok = !q || sinAcentos(NOMBRE_VISIBLE[n] || n).indexOf(q) > -1; paths[n].classList.toggle('apagado', !ok);
      });
    }
    buscar.addEventListener('input', function () {
      filtrar();
      var q = sinAcentos(buscar.value.trim());
      var coinc = nombres.filter(function (n) { return sinAcentos(NOMBRE_VISIBLE[n] || n).indexOf(q) > -1; });
      if (q && coinc.length === 1) elegir(coinc[0]);
    });

    function vacio() { ficha.innerHTML = '<p class="mx-vacio"><b>Elige un estado</b> en el mapa o en la lista. Verás cuántos distritos federales tiene y podrás pedir tu demo con tu territorio. México tiene 300 distritos electorales federales.</p>'; }
    function mostrar(n, solo) {
      var vis = NOMBRE_VISIBLE[n] || n, d = DISTRITOS[n];
      var carg = TIPOS[tipo].cargo;
      var cargada = n === 'Tlaxcala';
      var msg = 'Hola, contiendo en ' + vis + ' por ' + carg + ' y quiero una demo de VotoTech con mi territorio.';
      ficha.innerHTML = '<h3>' + vis + '</h3>' +
        '<p class="mx-dato"><b>' + d + '</b> distritos electorales federales</p>' +
        '<p class="mx-est ' + (cargada ? 'on' : '') + '">' + (cargada ? 'Datos electorales reales ya cargados' : 'Cargamos tu territorio para tu demo') + '</p>' +
        (solo ? '<p class="mx-hint">Toca el estado para elegirlo.</p>' :
        '<div class="mx-acc"><a class="btn btn-teal" target="_blank" rel="noopener" href="' + wa(msg) + '">Pedir mi demo por WhatsApp</a>' +
        '<a class="btn btn-light-dark" target="_blank" rel="noopener" href="' + DEMO + '">Entrar a la demo</a>' +
        '<a class="btn btn-light-dark" href="' + COTIZAR + '">Cotizar</a></div>');
    }
    function elegir(n) {
      actual = n;
      Object.keys(paths).forEach(function (k) { paths[k].classList.toggle('elegido', k === n); });
      Array.prototype.forEach.call(lista.children, function (b) { b.classList.toggle('on', b.getAttribute('data-n') === n); });
      if (paths[n] && paths[n].parentNode) paths[n].parentNode.appendChild(paths[n]); // al frente
      mostrar(n, false);
    }
    Array.prototype.forEach.call(document.querySelectorAll('.mx-tipo'), function (b) {
      b.addEventListener('click', function () {
        tipo = b.getAttribute('data-tipo');
        Array.prototype.forEach.call(document.querySelectorAll('.mx-tipo'), function (o) { o.classList.toggle('on', o === b); });
        hint.textContent = TIPOS[tipo].hint; if (actual) mostrar(actual, false);
      });
    });
    hint.textContent = TIPOS[tipo].hint;
    vacio();
  }

  // ───────────────────────────────────────────────────────────────
  // 3. InteractiveProductShowcase — pestañas + celular sincronizado
  // ───────────────────────────────────────────────────────────────
  var URLS = { dash: 'app.vototech.com.mx/dashboard', mapa: 'app.vototech.com.mx/mapa', estr: 'app.vototech.com.mx/estructura', dia: 'app.vototech.com.mx/dia-eleccion' };
  var timerDia = null;

  function animarDia() {
    var rep = $('dia-rep'), part = $('dia-part'), inc = $('dia-inc'), bar = $('dia-bar'), a = $('dia-a'), b = $('dia-b'), c = $('dia-c');
    if (!rep) return;
    clearInterval(timerDia);
    var total = 412, n = 0;
    function pintar() {
      var pc = n / total;
      rep.textContent = fmt(n); part.textContent = Math.round(pc * 62) + '%'; inc.textContent = Math.min(3, Math.floor(pc * 4));
      bar.style.width = Math.round(pc * 100) + '%';
      a.style.width = Math.round(pc * 58) + '%'; b.style.width = Math.round(pc * 31) + '%'; c.style.width = Math.round(pc * 11) + '%';
    }
    if (reducir) { n = 340; pintar(); return; }
    n = 0; pintar();
    timerDia = setInterval(function () {
      n = Math.min(340, n + 6 + Math.floor(Math.random() * 12)); pintar();
      if (n >= 340) clearInterval(timerDia);
    }, 120);
  }

  function showcase() {
    var tabs = Array.prototype.slice.call(document.querySelectorAll('.sc-tab'));
    if (!tabs.length) return;
    var mini = $('mini-heat'); if (mini) construirMapa(mini, { semilla: 23, interactivo: false });

    function ir(v, foco) {
      tabs.forEach(function (t) {
        var on = t.getAttribute('data-v') === v;
        t.classList.toggle('on', on); t.setAttribute('aria-selected', on ? 'true' : 'false'); t.tabIndex = on ? 0 : -1;
        if (on && foco) t.focus();
      });
      Array.prototype.forEach.call(document.querySelectorAll('.sc-pan'), function (p) {
        var on = p.id === 'pan-' + v; p.classList.toggle('on', on); p.hidden = !on;
      });
      Array.prototype.forEach.call(document.querySelectorAll('#sc-phone .ph'), function (p) { p.classList.toggle('on', p.getAttribute('data-ph') === v); });
      $('sc-url').textContent = URLS[v];
      if (v === 'dia') animarDia(); else clearInterval(timerDia);
    }
    tabs.forEach(function (t, i) {
      t.addEventListener('click', function () { ir(t.getAttribute('data-v'), false); });
      t.addEventListener('keydown', function (e) {
        var j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
        if (j === null) return; e.preventDefault(); ir(tabs[(j + tabs.length) % tabs.length].getAttribute('data-v'), true);
      });
    });
  }

  // ───────────────────────────────────────────────────────────────
  // 4. CampaignQuoteCalculator — plan orientativo + enlaces con resumen
  // ───────────────────────────────────────────────────────────────
  var CARGOS = { ayuntamiento: 'Presidencia Municipal', comunidad: 'Presidencia de Comunidad', dip_local: 'Diputación Local',
                 dip_fed: 'Diputación Federal', judicial: 'Elección Judicial', gobernador: 'Gubernatura' };
  var ESTRS = { chica: 'estructura chica', media: 'estructura media', grande: 'estructura grande' };

  function cotizadorRapido() {
    var selC = $('q-cargo'), selE = $('q-estr'), out = $('q-result');
    if (!selC) return;
    function pintar() {
      var c = selC.value, e = selE.value, premium, porque;
      if (c === 'gobernador' || c === 'dip_fed') { premium = true; porque = 'por el tamaño del territorio y los niveles de estructura que se manejan.'; }
      else if (e === 'grande' || (e === 'media' && c === 'dip_local')) { premium = true; porque = 'porque una estructura de ese tamaño necesita reportes, logística y Día de la Elección completos.'; }
      else { premium = false; porque = 'porque incluye mapa, CRM de promovidos, estructura y agenda, que cubre una campaña de ese tamaño.'; }
      var plan = premium ? 'Premium' : 'Básico';
      var msg = 'Hola, quiero cotizar VotoTech. Cargo: ' + CARGOS[c] + '. Estructura: ' + ESTRS[e] + '. Plan orientativo: ' + plan + '.';
      out.innerHTML = '<div class="q-plan"><span>Plan recomendado</span><b>' + plan + '</b></div>' +
        '<p>Te conviene el plan ' + plan + ' ' + porque.replace(/^porque /, 'porque ') + '</p>' +
        '<div class="q-acc"><a class="btn btn-teal" href="' + COTIZAR + '">Cotizar con mi territorio y recibir PDF</a>' +
        '<a class="btn btn-ghost" target="_blank" rel="noopener" href="' + wa(msg) + '">Enviar este resumen por WhatsApp</a></div>';
    }
    selC.addEventListener('change', pintar); selE.addEventListener('change', pintar); pintar();
  }

  function iniciar() { mapaHero(); selectorEstados(); showcase(); cotizadorRapido(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
})();
