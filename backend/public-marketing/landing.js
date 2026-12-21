// ═══════════════════════════════════════════════════════════════════
//  landing.js — interacciones de vototech.com.mx
//  Componentes: HeroElectoralMap, MexicoStateSelector,
//  InteractiveProductShowcase, CampaignQuoteCalculator, mapa real de
//  secciones (datos del servidor) y módulos de ejemplo.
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


  // Pestaña "Mapa seccional" del producto: secciones reales; el estado de cada una es de ejemplo
  function miniMapaSeccional() {
    var svg = $('mini-heat'); if (!svg) return;
    var ficha = $('mini-ficha'), ALTO = 372, ANCHO = 580, PD = 10;
    var EST = { crit: ['Crítica', '#EF4444'], disp: ['En disputa', '#F59E0B'], cons: ['Consolidar', '#10B981'] };
    function estado(n) { var r = (Math.imul(n, 2654435761) >>> 0) % 100; return r < 30 ? 'crit' : r < 70 ? 'disp' : 'cons'; }
    function anillos(g) { var p = !g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [], r = []; p.forEach(function (x) { x.forEach(function (a) { r.push(a); }); }); return r; }
    function respaldo() { construirMapa(svg, { semilla: 23, interactivo: false }); }
    pedir('/api/publico/territorio/municipios?estado_id=29').then(function (l) {
      var m = l.filter(function (x) { return x.secciones > 0; }).sort(function (a, b) { return b.lista_nominal - a.lista_nominal; })[0];
      if (!m) throw new Error('sin datos');
      return pedir('/api/publico/territorio/mapa?municipio_id=' + m.id);
    }).then(function (d) {
      var S = d.secciones.filter(function (x) { return x.g; }); if (!S.length) throw new Error('sin mapa');
      var x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      S.forEach(function (q) { anillos(q.g).forEach(function (a) { a.forEach(function (c) { if (c[0] < x0) x0 = c[0]; if (c[0] > x1) x1 = c[0]; if (c[1] < y0) y0 = c[1]; if (c[1] > y1) y1 = c[1]; }); }); });
      var k = Math.cos((y0 + y1) / 2 * Math.PI / 180), dx = (x1 - x0) * k || 1e-6, dy = (y1 - y0) || 1e-6, e = Math.min((ANCHO - 2 * PD) / dx, (ALTO - 2 * PD) / dy);
      var ox = (ANCHO - dx * e) / 2, oy = (ALTO - dy * e) / 2, cuenta = { crit: 0, disp: 0, cons: 0 };
      vaciar(svg);
      S.forEach(function (q) {
        var t = estado(q.numero); cuenta[t]++;
        var dd = anillos(q.g).map(function (a) { var o = ''; a.forEach(function (c, i) { o += (i ? 'L' : 'M') + (ox + (c[0] - x0) * k * e).toFixed(1) + ' ' + (oy + (y1 - c[1]) * e).toFixed(1); }); return o + 'Z'; }).join('');
        var p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p.setAttribute('d', dd); p.setAttribute('fill', EST[t][1]); p.setAttribute('fill-opacity', '.85'); p.setAttribute('class', 'mr-sec'); p.setAttribute('fill-rule', 'evenodd');
        p.setAttribute('role', 'img'); p.setAttribute('aria-label', 'Sección ' + q.numero + ', ' + EST[t][0]);
        function ver() { ficha.textContent = 'Sección ' + q.numero + ' · ' + fmt(q.ln) + ' electores · Distrito federal ' + (q.df || 's/d') + ' · Estado de ejemplo: ' + EST[t][0]; }
        p.addEventListener('mouseenter', ver); p.addEventListener('click', ver);
        svg.appendChild(p);
      });
      var c = document.querySelectorAll('#pan-mapa .mock-num');
      if (c.length >= 3) { c[0].textContent = cuenta.crit; c[1].textContent = cuenta.disp; c[2].textContent = cuenta.cons; }
      var al = document.querySelector('#pan-mapa .mock-alert'); if (al) { vaciar(al); al.appendChild(document.createTextNode(d.municipio.nombre + ': ' + (cuenta.disp + cuenta.cons) + ' de ' + S.length + ' secciones con estructura asignada (ejemplo)')); }
    }).catch(respaldo);
  }

  function showcase() {
    var tabs = Array.prototype.slice.call(document.querySelectorAll('.sc-tab'));
    if (!tabs.length) return;
    miniMapaSeccional();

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


  // ───────────────────────────────────────────────────────────────
  // 5. Aviso superior, barra de avance y aparición al hacer scroll
  // ───────────────────────────────────────────────────────────────
  function efectosGenerales() {
    var tb = $('topbanner'), x = $('tb-x');
    if (tb && x) x.addEventListener('click', function () { tb.hidden = true; });
    // Barra de avance de lectura (adorno; no lleva información)
    var barra = document.createElement('div'); barra.className = 'progreso'; barra.setAttribute('aria-hidden', 'true');
    document.body.appendChild(barra);
    var pend = false;
    window.addEventListener('scroll', function () {
      if (pend) return; pend = true;
      requestAnimationFrame(function () {
        var h = document.documentElement.scrollHeight - window.innerHeight;
        barra.style.transform = 'scaleX(' + (h > 0 ? Math.min(1, window.scrollY / h) : 0) + ')'; pend = false;
      });
    }, { passive: true });
    // Aparición suave: solo si el navegador lo soporta y la persona no pidió menos movimiento
    var els = document.querySelectorAll('.rv');
    if (reducir || !('IntersectionObserver' in window)) return;
    document.documentElement.classList.add('con-rv');
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('vis'); io.unobserve(e.target); } });
    }, { threshold: 0.12 });
    els.forEach(function (e, i) { e.style.transitionDelay = (i % 3) * 70 + 'ms'; io.observe(e); });
  }

  // ───────────────────────────────────────────────────────────────
  // 6. Mapa real de secciones (cartografía + lista nominal agregada)
  // ───────────────────────────────────────────────────────────────
  var ESTADOS = ['Aguascalientes','Baja California','Baja California Sur','Campeche','Coahuila','Colima','Chiapas','Chihuahua','Ciudad de México','Durango','Guanajuato','Guerrero','Hidalgo','Jalisco','México','Michoacán','Morelos','Nayarit','Nuevo León','Oaxaca','Puebla','Querétaro','Quintana Roo','San Luis Potosí','Sinaloa','Sonora','Tabasco','Tamaulipas','Tlaxcala','Veracruz','Yucatán','Zacatecas'];
  var RAMPA = ['#1D3F5C', '#1F6A7A', '#1A9A93', '#14C4AA', '#7CF5E0'];
  var CATEG = ['#00D4B8', '#8B5CF6', '#F59E0B', '#F0653E', '#60A5FA', '#F472B6'];
  var W = 640, H = 460, PAD = 14;

  function pedir(url) {
    return fetch(url, { headers: { Accept: 'application/json' } }).then(function (r) {
      return r.json().then(function (j) { if (!r.ok || !j.ok) throw new Error(j.error || 'Error'); return j.data; });
    });
  }
  function el(tag, attrs, txt) { var e = document.createElement(tag); for (var k in attrs || {}) e.setAttribute(k, attrs[k]); if (txt != null) e.textContent = txt; return e; }
  function vaciar(n) { while (n.firstChild) n.removeChild(n.firstChild); }

  function mapaReal(P) {
    var svg = $(P + 'svg'); if (!svg) return;
    var selE = $(P + 'estado'), selM = $(P + 'muni'), inpB = $(P + 'buscar'), msg = $(P + 'msg');
    var kpis = $(P + 'kpis'), info = $(P + 'info'), ley = $(P + 'leyenda'), prio = $(P + 'prio'), rng = $(P + 'n');
    var modo = 'ln', datos = null, nodos = {}, fijada = null, vb = { x: 0, y: 0, w: W, h: H }, ficha = 0;

    ESTADOS.forEach(function (n, i) { selE.appendChild(el('option', { value: i + 1 }, n)); });
    selE.value = '29';

    function aviso(texto, accionTxt, accionHref) {
      vaciar(msg); msg.appendChild(el('p', {}, texto));
      if (accionHref) { var a = el('a', { href: accionHref, target: '_blank', rel: 'noopener', 'class': 'btn btn-teal' }, accionTxt); msg.appendChild(a); }
      msg.hidden = false;
    }
    function nombreEstado() { return ESTADOS[(+selE.value) - 1]; }

    function cargarEstado() {
      var mi = ++ficha; msg.hidden = true; vaciar(svg); vaciar(kpis); vaciar(info); vaciar(ley); datos = null;
      selM.disabled = true; vaciar(selM); selM.appendChild(el('option', {}, 'Cargando…'));
      aviso('Cargando municipios…');
      pedir('/api/publico/territorio/municipios?estado_id=' + selE.value).then(function (lista) {
        if (mi !== ficha) return;
        var con = lista.filter(function (m) { return m.secciones > 0; }).sort(function (a, b) { return b.lista_nominal - a.lista_nominal; });
        vaciar(selM);
        if (!con.length) {
          selM.appendChild(el('option', {}, 'Sin municipios cargados'));
          aviso('Todavía no cargamos las secciones de ' + nombreEstado() + '. Te las preparamos para tu demo.', 'Pedir mi territorio por WhatsApp',
            wa('Hola, quiero ver mi territorio en VotoTech. Estado: ' + nombreEstado() + '.'));
          return;
        }
        con.forEach(function (m) { selM.appendChild(el('option', { value: m.id }, m.nombre + ' · ' + m.secciones + ' secc.')); });
        selM.disabled = false; cargarMuni();
      }).catch(function () {
        if (mi !== ficha) return;
        vaciar(selM); selM.appendChild(el('option', {}, 'No disponible'));
        aviso('No pudimos cargar el mapa en este momento. Intenta de nuevo en un minuto.');
      });
    }

    function cargarMuni() {
      var mi = ++ficha; fijada = null; msg.hidden = true; aviso('Dibujando secciones…');
      pedir('/api/publico/territorio/mapa?municipio_id=' + selM.value).then(function (d) {
        if (mi !== ficha) return; datos = d; msg.hidden = true; dibujar();
      }).catch(function () { if (mi !== ficha) return; aviso('No pudimos dibujar este municipio. Elige otro o intenta de nuevo.'); });
    }

    // Proyección sencilla: longitud ajustada por el coseno de la latitud
    function anillos(g) {
      if (!g) return [];
      var polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      var r = []; polys.forEach(function (p) { p.forEach(function (a) { r.push(a); }); }); return r;
    }
    function trazado(ring, proy) {
      var d = '', ux = -1e9, uy = -1e9;
      for (var i = 0; i < ring.length; i++) {
        var p = proy(ring[i]);
        if (i && i < ring.length - 1 && Math.abs(p[0] - ux) + Math.abs(p[1] - uy) < 0.7) continue;
        d += (d ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); ux = p[0]; uy = p[1];
      }
      return d + 'Z';
    }

    function dibujar() {
      vaciar(svg); nodos = {};
      var S = datos.secciones.slice(), total = datos.lista_nominal || 1;
      var orden = S.slice().sort(function (a, b) { return b.ln - a.ln; });
      orden.forEach(function (s, i) { s.rango = i + 1; s.pct = s.ln / total * 100; });
      var conMapa = S.filter(function (s) { return s.g; });
      var bloques = conMapa.length === 0;

      if (!bloques) {
        var minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
        conMapa.forEach(function (s) { anillos(s.g).forEach(function (a) { a.forEach(function (c) {
          if (c[0] < minX) minX = c[0]; if (c[0] > maxX) maxX = c[0]; if (c[1] < minY) minY = c[1]; if (c[1] > maxY) maxY = c[1]; }); }); });
        var kx = Math.cos((minY + maxY) / 2 * Math.PI / 180), dx = (maxX - minX) * kx || 1e-6, dy = (maxY - minY) || 1e-6;
        var esc = Math.min((W - 2 * PAD) / dx, (H - 2 * PAD) / dy);
        var offx = (W - dx * esc) / 2, offy = (H - dy * esc) / 2;
        var proy = function (c) { return [offx + (c[0] - minX) * kx * esc, offy + (maxY - c[1]) * esc]; };
        S.forEach(function (s) { if (!s.g) return;
          var p = mk('path', { d: anillos(s.g).map(function (a) { return trazado(a, proy); }).join(''), 'class': 'mr-sec', 'fill-rule': 'evenodd' });
          alta(s, p); });
      } else {
        var cols = Math.ceil(Math.sqrt(S.length * 1.35)), filas = Math.ceil(S.length / cols);
        var lado = Math.min((W - 2 * PAD) / cols, (H - 2 * PAD) / filas), ox = (W - lado * cols) / 2, oy = (H - lado * filas) / 2;
        orden.forEach(function (s, i) {
          var r = mk('rect', { x: (ox + (i % cols) * lado + 1.5).toFixed(1), y: (oy + Math.floor(i / cols) * lado + 1.5).toFixed(1), width: (lado - 3).toFixed(1), height: (lado - 3).toFixed(1), rx: 3, 'class': 'mr-sec' });
          alta(s, r); });
        aviso('Este municipio aún no tiene cartografía cargada: lo mostramos en bloques, ordenados de mayor a menor número de electores.');
      }
      vb = { x: 0, y: 0, w: W, h: H }; aplicarVista();
      // rango de prioridad
      var mitad = 0, acum = 0; for (var i = 0; i < orden.length; i++) { acum += orden[i].ln; if (acum >= total * 0.5) { mitad = i + 1; break; } }
      datos.mitad = mitad || orden.length; datos.orden = orden;
      rng.max = String(orden.length); rng.value = String(Math.min(datos.mitad, orden.length));
      pintarKpis(); pintar(); infoBase();
    }

    function alta(s, nodo) {
      nodo.setAttribute('role', 'img');
      nodo.setAttribute('aria-label', 'Sección ' + s.numero + ', ' + fmt(s.ln) + ' electores');
      nodo.setAttribute('tabindex', datos.secciones.length <= 150 ? '0' : '-1');
      nodo.addEventListener('mouseenter', function () { if (!fijada) infoSec(s); });
      nodo.addEventListener('mouseleave', function () { if (!fijada) infoBase(); });
      nodo.addEventListener('focus', function () { if (!fijada) infoSec(s); });
      nodo.addEventListener('click', function () { if (arrastro) return; fijar(s); });
      nodo.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fijar(s); } });
      svg.appendChild(nodo); nodos[s.numero] = { s: s, n: nodo };
    }

    function fijar(s) {
      if (fijada === s.numero) { fijada = null; infoBase(); } else { fijada = s.numero; infoSec(s); }
      Object.keys(nodos).forEach(function (k) { nodos[k].n.classList.toggle('sel', +k === fijada); });
      if (fijada && nodos[fijada]) svg.appendChild(nodos[fijada].n); // al frente
    }

    function colorLn(s, cortes) { var c = 0; while (c < 4 && s.ln > cortes[c]) c++; return RAMPA[c]; }
    function pintar() {
      var S = datos.secciones, i, nombresD = [];
      Object.keys(nodos).forEach(function (k) { nodos[k].n.classList.remove('prio', 'dim'); });
      vaciar(ley);
      if (modo === 'ln') {
        var v = S.map(function (s) { return s.ln; }).sort(function (a, b) { return a - b; });
        var cortes = [0.2, 0.4, 0.6, 0.8].map(function (q) { return v[Math.min(v.length - 1, Math.floor(q * v.length))]; });
        S.forEach(function (s) { nodos[s.numero].n.setAttribute('fill', colorLn(s, cortes)); });
        ley.appendChild(el('span', { 'class': 'mr-lt' }, 'Menos electores'));
        RAMPA.forEach(function (c) { var q = el('i', { 'class': 'mr-sw' }); q.style.background = c; ley.appendChild(q); });
        ley.appendChild(el('span', { 'class': 'mr-lt' }, 'Más electores'));
      } else if (modo === 'dist') {
        S.forEach(function (s) { var d = s.df || s.dl || 0; if (nombresD.indexOf(d) < 0) nombresD.push(d); });
        nombresD.sort(function (a, b) { return a - b; });
        S.forEach(function (s) { var d = s.df || s.dl || 0, k = nombresD.indexOf(d); nodos[s.numero].n.setAttribute('fill', k < CATEG.length ? CATEG[k] : '#64748B'); });
        nombresD.slice(0, CATEG.length).forEach(function (d, k) { var b = el('span', { 'class': 'mr-lt' }); var q = el('i', { 'class': 'mr-sw' }); q.style.background = CATEG[k];
          b.appendChild(q); b.appendChild(document.createTextNode(d ? 'Distrito ' + d : 'Sin distrito')); ley.appendChild(b); });
        if (nombresD.length > CATEG.length) ley.appendChild(el('span', { 'class': 'mr-lt' }, '+ ' + (nombresD.length - CATEG.length) + ' más (gris)'));
      } else {
        var n = +rng.value, top = {}; datos.orden.slice(0, n).forEach(function (s) { top[s.numero] = 1; });
        S.forEach(function (s) { var on = !!top[s.numero]; var nd = nodos[s.numero].n; nd.setAttribute('fill', on ? '#00D4B8' : '#2A2958'); nd.classList.toggle('prio', on); nd.classList.toggle('dim', !on); });
        var a = el('span', { 'class': 'mr-lt' }); var q1 = el('i', { 'class': 'mr-sw' }); q1.style.background = '#00D4B8'; a.appendChild(q1); a.appendChild(document.createTextNode('Se trabajan primero')); ley.appendChild(a);
        var b = el('span', { 'class': 'mr-lt' }); var q2 = el('i', { 'class': 'mr-sw' }); q2.style.background = '#2A2958'; b.appendChild(q2); b.appendChild(document.createTextNode('Después')); ley.appendChild(b);
        textoPrio();
      }
      prio.hidden = modo !== 'prio';
    }

    function textoPrio() {
      var n = +rng.value, ac = 0; datos.orden.slice(0, n).forEach(function (s) { ac += s.ln; });
      $(P + 'n-val').textContent = n + ' de ' + datos.orden.length;
      $(P + 'prio-txt').textContent = 'Esas ' + n + ' secciones reúnen ' + fmt(ac) + ' electores (' + (ac / datos.lista_nominal * 100).toFixed(1).replace('.0', '') + '% de la lista nominal del municipio).';
    }

    function pintarKpis() {
      vaciar(kpis);
      var mayor = datos.orden[0];
      [[fmt(datos.lista_nominal), 'electores (lista nominal)'], [fmt(datos.secciones.length), 'secciones'],
       [fmt(datos.mitad), 'secciones suman la mitad de los electores'], [mayor ? String(mayor.numero) : '—', 'sección más grande']].forEach(function (k) {
        var d = el('div', { 'class': 'mr-kpi' }); d.appendChild(el('b', {}, k[0])); d.appendChild(el('span', {}, k[1])); kpis.appendChild(d); });
    }

    function infoBase() {
      vaciar(info); if (!datos) return;
      var p = el('p', { 'class': 'mr-info-t' }); p.appendChild(el('b', {}, datos.municipio.nombre + ', ' + datos.municipio.estado));
      p.appendChild(document.createTextNode(' · ' + fmt(datos.secciones.length) + ' secciones. Pasa el cursor o toca una sección para ver su detalle.')); info.appendChild(p);
      info.appendChild(ctaWa());
    }
    function infoSec(s) {
      vaciar(info);
      var t = el('p', { 'class': 'mr-info-t' }); t.appendChild(el('b', {}, 'Ficha técnica · Sección ' + s.numero));
      t.appendChild(document.createTextNode(' · ' + datos.municipio.nombre + ', ' + datos.municipio.estado)); info.appendChild(t);
      var n = datos.secciones.length, tam = s.rango <= n / 3 ? 'Grande' : s.rango <= 2 * n / 3 ? 'Mediana' : 'Pequeña';
      var filas = [
        ['Lista nominal', fmt(s.ln) + ' electores'],
        ['Peso en el municipio', s.pct.toFixed(1).replace('.0', '') + '%'],
        ['Distrito federal', s.df ? String(s.df) : 'Sin dato'],
        ['Distrito local', s.dl ? String(s.dl) : 'Sin dato'],
        ['Lugar por tamaño', s.rango + ' de ' + n + ' (' + tam + ')'],
        ['Casillas estimadas', String(Math.max(1, Math.ceil(s.ln / 750))) + ' (1 por cada 750 electores)'],
        ['Entre las que suman la mitad', s.rango <= datos.mitad ? 'Sí' : 'No']
      ];
      var dl = el('dl', { 'class': 'mr-ficha' });
      filas.forEach(function (f) { var d = el('div'); d.appendChild(el('dt', {}, f[0])); d.appendChild(el('dd', {}, f[1])); dl.appendChild(d); });
      info.appendChild(dl);
      info.appendChild(el('p', { 'class': 'mr-info-s' }, 'Lista nominal: total de la sección. Casillas: estimación por la regla de 750 electores; el número oficial lo define el INE.'));
      info.appendChild(ctaWa());
    }
    function ctaWa() {
      var a = el('a', { href: wa('Hola, quiero ver VotoTech con mi territorio: ' + (datos ? datos.municipio.nombre + ', ' + datos.municipio.estado : nombreEstado()) + '.'), target: '_blank', rel: 'noopener', 'class': 'mr-wa' }, 'Quiero esto con mi territorio');
      return a;
    }

    // Acercar y arrastrar
    var arrastro = false, ini = null;
    function aplicarVista() { svg.setAttribute('viewBox', vb.x.toFixed(1) + ' ' + vb.y.toFixed(1) + ' ' + vb.w.toFixed(1) + ' ' + vb.h.toFixed(1)); }
    function zoom(f) {
      var cx = vb.x + vb.w / 2, cy = vb.y + vb.h / 2, nw = Math.max(W / 12, Math.min(W, vb.w / f)), nh = nw * H / W;
      vb = { x: cx - nw / 2, y: cy - nh / 2, w: nw, h: nh }; limitar(); aplicarVista();
    }
    function limitar() { vb.x = Math.max(0, Math.min(W - vb.w, vb.x)); vb.y = Math.max(0, Math.min(H - vb.h, vb.y)); }
    $(P + 'zin').addEventListener('click', function () { zoom(1.6); });
    $(P + 'zout').addEventListener('click', function () { zoom(1 / 1.6); });
    $(P + 'zrst').addEventListener('click', function () { vb = { x: 0, y: 0, w: W, h: H }; aplicarVista(); });
    svg.addEventListener('pointerdown', function (e) { ini = { x: e.clientX, y: e.clientY, vx: vb.x, vy: vb.y }; arrastro = false; });
    window.addEventListener('pointermove', function (e) {
      if (!ini) return; var r = svg.getBoundingClientRect(), dx = e.clientX - ini.x, dy = e.clientY - ini.y;
      if (Math.abs(dx) + Math.abs(dy) > 5) arrastro = true; if (!arrastro) return;
      vb.x = ini.vx - dx * vb.w / r.width; vb.y = ini.vy - dy * vb.h / r.height; limitar(); aplicarVista();
    });
    window.addEventListener('pointerup', function () { ini = null; setTimeout(function () { arrastro = false; }, 0); });

    selE.addEventListener('change', cargarEstado);
    selM.addEventListener('change', cargarMuni);
    rng.addEventListener('input', function () { if (datos) { pintar(); } });
    Array.prototype.forEach.call(document.querySelectorAll('#' + P + 'modo button'), function (b) {
      b.addEventListener('click', function () {
        modo = b.getAttribute('data-modo');
        Array.prototype.forEach.call(document.querySelectorAll('#' + P + 'modo button'), function (x) { x.classList.toggle('on', x === b); });
        if (datos) pintar();
      });
    });
    inpB.addEventListener('input', function () {
      if (!datos) return; var n = parseInt(inpB.value, 10);
      if (!n) { fijada = null; Object.keys(nodos).forEach(function (k) { nodos[k].n.classList.remove('sel'); }); infoBase(); return; }
      if (nodos[n]) { fijada = null; fijar(nodos[n].s); }
      else { vaciar(info); info.appendChild(el('p', { 'class': 'mr-info-t' }, 'La sección ' + n + ' no está en este municipio.')); }
    });
    cargarEstado();
  }

  // ───────────────────────────────────────────────────────────────
  // 7. Módulos de ejemplo (tarjetas bento)
  // ───────────────────────────────────────────────────────────────
  function bentoCasillas() {
    var g = $('bt-cas-grid'); if (!g) return;
    var N = 48, usadas = {}, btns = [], fijas = [3, 4, 9, 11, 17, 18, 22, 29, 30, 35, 41, 44];
    function cuenta() { var c = 0; for (var i = 0; i < N; i++) if (usadas[i]) c++; return c; }
    function ver() {
      var c = cuenta(), f = N - c;
      btns.forEach(function (b, i) { b.classList.toggle('on', !!usadas[i]); b.setAttribute('aria-pressed', usadas[i] ? 'true' : 'false'); });
      $('bt-cas-fill').style.width = (c / N * 100) + '%';
      $('bt-cas-txt').textContent = f === 0 ? 'Las ' + N + ' casillas tienen representante. Cobertura 100%.' : c + ' de ' + N + ' casillas cubiertas (' + Math.round(c / N * 100) + '%). Faltan ' + f + '.';
    }
    for (var i = 0; i < N; i++) (function (i) {
      var b = el('button', { type: 'button', 'aria-label': 'Casilla ' + (i + 1), 'aria-pressed': 'false' }, String(i + 1));
      b.addEventListener('click', function () { usadas[i] = !usadas[i]; ver(); }); g.appendChild(b); btns.push(b);
    })(i);
    function reiniciar() { usadas = {}; for (var i = 0; i < N; i++) if (fijas.indexOf(i) < 0) usadas[i] = true; ver(); }
    $('bt-cas-rst').addEventListener('click', reiniciar);
    $('bt-cas-auto').addEventListener('click', function () {
      var faltan = []; for (var i = 0; i < N; i++) if (!usadas[i]) faltan.push(i);
      faltan.forEach(function (k, j) { setTimeout(function () { usadas[k] = true; ver(); }, reducir ? 0 : j * 60); });
    });
    reiniciar();
  }

  function bentoConfirmacion() {
    var btn = $('bt-reg-btn'); if (!btn) return;
    var reg = 0, ver = 0, ocupado = false, pasos = document.querySelectorAll('#bt-pasos li');
    btn.addEventListener('click', function () {
      if (ocupado) return; ocupado = true; btn.disabled = true;
      Array.prototype.forEach.call(pasos, function (p) { p.classList.remove('hecho'); });
      var t = reducir ? 0 : 650;
      pasos[0].classList.add('hecho'); reg++; $('bt-reg').textContent = reg;
      setTimeout(function () { pasos[1].classList.add('hecho'); }, t);
      setTimeout(function () { pasos[2].classList.add('hecho'); ver++; $('bt-ver').textContent = ver; ocupado = false; btn.disabled = false; }, t * 2);
    });
  }

  function bentoSemaforo() {
    var ul = $('bt-prom'); if (!ul) return;
    var P = [['Promotor A', 46, 41], ['Promotor B', 38, 30], ['Promotor C', 52, 24], ['Promotor D', 29, 8], ['Promotor E', 33, 27]], filtro = 'todos';
    function nivel(p) { var r = p[2] / p[1]; return r >= 0.7 ? ['alto', 'Confirma bien'] : r >= 0.45 ? ['medio', 'Revisar'] : ['bajo', 'Por revisar']; }
    function ver() {
      vaciar(ul);
      P.forEach(function (p) { var nv = nivel(p); if (filtro === 'bajo' && nv[0] === 'alto') return;
        var li = el('li', { 'class': 'n-' + nv[0] });
        li.appendChild(el('span', { 'class': 'bt-pn' }, p[0]));
        var m = el('div', { 'class': 'bt-pm' }); var f = el('div'); f.style.width = Math.round(p[2] / p[1] * 100) + '%'; m.appendChild(f); li.appendChild(m);
        li.appendChild(el('span', { 'class': 'bt-pv' }, p[2] + '/' + p[1]));
        li.appendChild(el('span', { 'class': 'bt-pe' }, nv[1])); ul.appendChild(li); });
    }
    Array.prototype.forEach.call(document.querySelectorAll('#bt-sem .bt-chips button'), function (b) {
      b.addEventListener('click', function () { filtro = b.getAttribute('data-f');
        Array.prototype.forEach.call(document.querySelectorAll('#bt-sem .bt-chips button'), function (x) { x.classList.toggle('on', x === b); }); ver(); });
    });
    ver();
  }

  function iniciar() { efectosGenerales(); selectorEstados(); showcase(); cotizadorRapido(); mapaReal('hm-'); mapaReal('mr-'); bentoCasillas(); bentoConfirmacion(); bentoSemaforo(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
})();
