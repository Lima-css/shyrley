/* SHYRLEY · Simulador sobre la página real guardada de Laraigo (AMERICA MOVIL).
   Mismo DOM/estilos que claro.laraigo.com/message_inbox; los tickets son inventados.
   Este archivo hace de "plataforma" y de "page-bridge.js"; content.js (el real) se carga después. */
(function () {
  'use strict';
  // 1) Reloj simulado (avanzar minutos sin esperar)
  var RealNow = Date.now.bind(Date), clockOffset = 0;
  Date.now = function () { return RealNow() + clockOffset; };
  var nowD = function () { return new Date(Date.now()); };

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var pad = function (n) { return String(n).padStart(2, '0'); };
  var dur = function (s) { s = Math.max(0, s | 0); return pad(Math.floor(s / 3600)) + ':' + pad(Math.floor(s % 3600 / 60)) + ':' + pad(s % 60); };
  var hhmm = function (d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  var full = function (d) {
    var h = d.getHours(), a = h < 12 ? 'a.m.' : 'p.m.'; h = h % 12 || 12;
    return d.getDate() + '/' + (d.getMonth() + 1) + '/' + d.getFullYear() + ', ' + h + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + ' ' + a;
  };
  var iso = function (d) { return d.toISOString().replace('T', ' ').replace('Z', '000Z'); };
  var pick = function (a) { return a[Math.floor(Math.random() * a.length)]; };

  // 2) Stubs de la API de extensión
  function log(txt, cls) {
    var l = $('#sim-log'); if (!l) return;
    var d = document.createElement('div'); if (cls) d.className = cls;
    d.textContent = nowD().toLocaleTimeString('es-PE') + '  ' + txt;
    l.appendChild(d); l.scrollTop = l.scrollHeight;
  }
  const simStore = { shyrley_advisor_profile_v1: { name: 'ASESOR DE PRUEBA', account: 'E000000' } };
  const simStorageListeners = [];
  window.chrome = {
    runtime: {
      id: "shyrley-sim-local",
      getURL: function (p) { return p; },
      sendMessage: function (m, cb) {
        if (m?.action === 'shyrleySacLookup' || m?.action === 'shyrleyScanChatPhoto') {
          const result = window.shyrleySimRuntime.request(m);
          if (cb) result.then(cb);
          return result;
        }
        if (m?.action === 'fetchImageAsDataUrl') {
          const result = window.shyrleySimRuntime.image(m.url);
          if(cb) result.then(cb);
          return result;
        }

        if (m && m.action === 'shyrleyToaLookup') {
          var result = simToaResult(m.sot);
          log('TOA FICTICIO · Consulta SOT ' + m.sot + ' → ' + (result.status === 'found' ? (result.activityStatus + ' / ' + result.workType) : result.status), 'ok');
          if (cb) setTimeout(function(){ cb({ok:true,result:result}); }, 120);
          return;
        }
        if (m && m.action === 'shyNotify') log('🔔 Windows: ' + m.title + ' — ' + m.body, 'warn');
        else if (m && m.action === 'notifyNewTicket') log('🔔 Nuevo ticket #' + m.ticketNum, 'warn');
        if (cb) cb({ ok: true });
      },
      onMessage: { addListener: window.shyrleySimRuntime.subscribe, removeListener: window.shyrleySimRuntime.unsubscribe }
    },
    storage: {
      local: {
        get(keys, cb) {
          const result = Object.fromEntries([keys].flat().map((key) => [key, simStore[key]]));
          if (cb) return cb(result);
          return Promise.resolve(result);
        },
        set(values) {
          const changes = {};
          for (const [key, newValue] of Object.entries(values)) {
            changes[key] = { oldValue: simStore[key], newValue };
            simStore[key] = newValue;
          }
          simStorageListeners.forEach((fn) => fn(changes, 'local'));
          return Promise.resolve();
        }
      },
      onChanged: { addListener(fn) { simStorageListeners.push(fn); } }
    }
  };

  // Motor TOA ficticio para probar sin sesiones ni peticiones reales.
  var simToaOptions = {status:'started',kind:'normal',workType:'FTTH - INSTALACIÓN',subType:'INSTALACION DE SERVICIO',pending:false,equipment:'example'};
  function toaShowsInstallEquipment(value) {
    const label=String(value??'').split(/\r?\n/,1)[0].normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().trim();
    return /^(?:(?:FTTH|HFC|DTH|LTE|COBRE)\b[\s:–—/-]*)?(?:PV\b[\s:–—/-]*)?(?:INSTALACION(?:ES)?|MIGRACION(?:ES)?)\b/.test(label);
  }
  function simToaResult(sot) {
    if (simToaOptions.status === 'not_found' || simToaOptions.status === 'needs_calibration' || simToaOptions.status === 'no_tab' || simToaOptions.status === 'auth') return {status:simToaOptions.status,sot:String(sot)};
    var name = String(simToaOptions.workType || '').trim() || 'FTTH - INSTALACIÓN';
    var extra = String(simToaOptions.subType || '').trim();
    var equipmentEligible=simToaOptions.kind!=='fuera'&&toaShowsInstallEquipment(name);
    return {status:'found',sot:String(sot),kind:simToaOptions.kind,activityStatus:simToaOptions.status,
      workType:simToaOptions.kind === 'fuera' ? name : name + (/\b(?:mantenimiento|mantto|manto)\b/i.test(name) && extra && !simToaOptions.pending ? '\n' + extra : ''),
      pendingDetail:simToaOptions.pending, count:1,equipmentEligible:equipmentEligible,
      equipment:!equipmentEligible?{status:'not_applicable'}:simToaOptions.equipment==='example'?{
        status:'available',counts:{routers:1,decos:2,repetidores:1},items:[{group:'routers',type:'ONT',qty:1},{group:'decos',type:'DECO IPTV',qty:2},{group:'repetidores',type:'REPETIDOR',qty:1}]
      }:simToaOptions.equipment==='empty'?{status:'available',counts:{routers:0,decos:0,repetidores:0},items:[]}:{status:'unavailable'}};
  }
  // 3) Plantillas del DOM real de Laraigo
  var IMG = ['BSP_Wa3a_Y0RsBFr3.jpg', 'BSP_LQLj_NcUsR4XE.jpg', 'BSP_ROsX_iNB5k5Bc.jpg', 'BSP_3OUP_Mhr8XBaA.jpg', 'BSP_ZKwE_lD35Sect.jpg'];
  var FILES = './AMERICA MOVIL_files/';
  var ROW_H = 82.584;
  var col = $('.jss104 > div'), scroller = $('.jss104');
  var sizer = $('div[style*="height: 82.584px"][style*="width: 100%"]');
  var firstWrap = sizer.firstElementChild;
  var itemTpl = firstWrap.firstElementChild.cloneNode(true);
  var wrapTpl = firstWrap.cloneNode(false);
  var groups = Array.prototype.slice.call(col.children);
  var tplClient = $('[id^="interaction-"]', groups[0]).cloneNode(true);
  var agentGroup = groups.filter(function (g) { return $('.jss98', g); })[0];
  var tplAgent = $('.jss98', agentGroup).cloneNode(true);
  var tplTail = agentGroup.lastElementChild.cloneNode(true);
  var tplImg = $('.jss113', col).parentElement.cloneNode(true);
  var tabLabels = $$('.MuiTab-wrapper', $$('.MuiTabs-root')[0]);
  var textarea = $('#chat-input');
  var uid = 3191600000;

  function textSpan(inner) { return Array.prototype.slice.call(inner.children).filter(function (c) { return c.tagName === 'SPAN' && !c.className; })[0]; }
  function setFirstText(el, v) { if (el.firstChild && el.firstChild.nodeType === 3) el.firstChild.nodeValue = v; else el.insertBefore(document.createTextNode(v), el.firstChild); }

  function mkMsg(m) {
    var n, inner;
    if (m.k === 'img') { n = tplImg.cloneNode(true); inner = $('.jss113', n); $('img', inner).src = m.img && m.img.startsWith('samples/') ? m.img : FILES + m.img; }
    else if (m.k === 'a') { n = tplAgent.cloneNode(true); inner = $('.jss110', n); textSpan(inner).textContent = m.t; }
    else { n = tplClient.cloneNode(true); inner = $('.jss110', n); textSpan(inner).textContent = m.t; }
    n.id = 'interaction-' + (uid++);
    inner.title = full(m.date);
    var t = $('.jss213', inner); setFirstText(t, hhmm(m.date));
    var t2 = $('.jss215, .jss216', t); if (t2) setFirstText(t2, hhmm(m.date));
    return n;
  }
  function mkGroup(side, node) {
    var g = document.createElement('div'); g.setAttribute('style', 'display: flex; gap: 8px;'); g.setAttribute('data-side', side);
    var f = document.createElement('div'); f.setAttribute('style', 'flex: 1 1 0%;');
    var c = document.createElement('div'); c.setAttribute('style', 'display: flex; flex-direction: column; gap: 8px;');
    c.appendChild(node); f.appendChild(c); g.appendChild(f);
    if (side === 'a') g.appendChild(tplTail.cloneNode(true));
    return g;
  }
  function appendMsg(m) {
    var side = m.k === 'a' ? 'a' : 'c', last = col.lastElementChild, node = mkMsg(m);
    if (last && last.getAttribute('data-side') === side) last.firstElementChild.firstElementChild.appendChild(node);
    else col.appendChild(mkGroup(side, node));
    scroller.scrollTop = scroller.scrollHeight;
  }

  // 4) "Servidor" falso
  var tickets = [], closedCount = 3, current = null, autoReply = false, failClose = false, seeding = true;
  // Evita reutilizar los mismos tickets de prueba tras recargar el simulador:
  // LUCARIO guarda los formularios de cierre asociados al número de ticket.
  // Usamos una secuencia persistente local que avanza por sesión de pruebas.
  var seqNo = (function () {
    try {
      var prev = Number(localStorage.getItem('shyrley_sim_ticket_seq_v2'));
      return Number.isSafeInteger(prev) && prev >= 9171100 && prev < 9999998 ? prev : 9171100;
    } catch (e) { return 9171100; }
  })();
  var seqConv = 282088404, seqPerson = 50777940;
  function nextSimulationTicket() {
    var value = seqNo++;
    try { localStorage.setItem('shyrley_sim_ticket_seq_v2', String(seqNo)); } catch (e) {}
    return '0' + value;
  }
  var byConv = function (c) { return tickets.filter(function (t) { return Number(t.conversationid) === Number(c); })[0]; };

  var TEST_CASES = [
    ['Activación FTTH', '[1054] FTTH/SIAC - ACTIVACION', 'Activaciones'],
    ['Activación HFC', '[1054] HFC/SIAC - ACTIVACION', 'Activaciones'],
    ['Cambio de plan FTTH', '[1054] FTTH/SIAC - CAMBIO DE PLAN', 'Activaciones'],
    ['Cambio de plan HFC', '[1054] HFC/SIAC - CAMBIO DE PLAN', 'Activaciones'],
    ['Cambio de equipo FTTH', '[1054] FTTH/SIAC - CAMBIO DE EQUIPO', 'Activaciones'],
    ['Cambio de equipo HFC', '[1054] HFC/SIAC - CAMBIO DE EQUIPO', 'Activaciones'],
    ['Traslado externo FTTH', '[1054] FTTH/SIAC - TRASLADO EXTERNO', 'Activaciones'],
    ['Traslado externo HFC', '[1054] HFC/SIAC - TRASLADO EXTERNO', 'Activaciones'],
    ['Traslado interno FTTH', '[1054] FTTH/SIAC - TRASLADO INTERNO', 'Activaciones'],
    ['Traslado interno HFC', '[1054] HFC/SIAC - TRASLADO INTERNO', 'Activaciones'],
    ['Accesorio adicional', '[1054] FTTH/SIAC - ACCESORIO ADICIONAL', 'Activaciones'],
    ['Entrega Mesh', '[1054] FTTH/SIAC - ENTREGA MESH', 'Registro de Mesh'],
    ['Registro de repetidor', '[1054] FTTH/SIAC - REGISTRO DE REPETIDOR', 'Registro de repetidor'],
    ['Registro Mesh (servicio alterno)', '[1054] FTTH/SIAC - REGISTRO DE REPETIDOR', 'Registro de Mesh'],
    ['Baja accesorio', '[1054] FTTH/SIAC - BAJA DE ACCESORIO ADICIONAL', 'Registro de Mesh'],
    ['Reenvío de señal', '[1054] HFC/SIAC - REENVIO DE SEÑAL', 'Reenvío de señal'],
    ['Cintillos FTTH', '[1054] FTTH/SIAC - CONSULTA DE CINTILLOS', 'Consulta de Cintillos'],
    ['Cintillos HFC', '[1054] HFC/SIAC - CONSULTA DE CINTILLOS', 'Consulta de Cintillos'],
    ['Mantenimiento', '[1054] FTTH/SIAC - MANTENIMIENTO', 'Generación de Mantto'],
    ['PEXT FTTH', '[1054] FTTH/SIAC - SIN SERVICIO', 'Derivación a PEXT'],
    ['PEXT HFC', '[1054] HFC/SIAC - SIN SERVICIO', 'Derivación a PEXT'],
    ['Fuera de TOA · sin gestión', 'Fuera de TOA', 'Por identificar']
  ];


  var POOL = {
    dept: ['LIMA', 'AREQUIPA', 'PIURA', 'CUSCO', 'ICA', 'JUNIN', 'LAMBAYEQUE', 'ANCASH'],
    tech: ['RAMIREZ TORRES DIEGO ARMANDO', 'HUAMANI CCAMA JORGE LUIS', 'SANCHEZ ORTIZ KEVIN ANTHONY', 'MAMANI QUISPE ROSA ELENA', 'FLORES VEGA CESAR AUGUSTO', 'CHAVEZ LUNA MARIA FERNANDA', 'ROJAS PAREDES LUIS MIGUEL'],
    contract: ['CALATEL PERU S.A.C', 'TELESUR S.A.C', 'REDES DEL NORTE E.I.R.L.', 'ANDES FIBRA S.A.C', 'CONEXIT S.A.C', 'INTEGRA NETWORKS S.A.C'],
    region: { LIMA: 'LIMA', AREQUIPA: 'SUR', PIURA: 'NORTE', CUSCO: 'SUR', ICA: 'CENTRO', JUNIN: 'CENTRO', LAMBAYEQUE: 'NORTE', ANCASH: 'NORTE' },
    // Servicio y Submotivo se obtienen siempre del catálogo TEST_CASES.
    // Ninguna operación se inventa como un Submotivo independiente.
  };
  var FOLLOW = {
    'Cambio de equipo FTTH': [['a', 'Enviar captura de potencia desde su toa'], ['img'], ['a', 'ok un momento se verifica'], ['c', 'ok quedo atento']],
    'Entrega Mesh': [['a', 'Indique serie del mesh'], ['c', 'SN 4C8F2A11B7'], ['a', 'Momento, se valida'], ['c', 'ok']],
    'Cambio de plan HFC': [['a', 'Confirme plan actual del cliente'], ['c', 'Tiene 100 Mbps, pasa a 300'], ['a', 'ok un momento se verifica'], ['c', 'listo espero']],
    'Traslado externo FTTH': [['a', 'Enviar dirección nueva y captura de factibilidad'], ['img'], ['a', 'Momento'], ['c', 'ok me confirma']],
    'Reenvío de señal': [['a', 'Enviar captura de reenvio desde su toa'], ['img'], ['a', 'un momento se verifica'], ['c', 'ok']],
    'Activaciones': [['a', 'Indique MAC del equipo'], ['c', 'A4:5E:60:11:22:33'], ['a', 'Momento, se valida'], ['c', 'ok']]
  };
  var REPLIES = ['listo ya quedó', 'gracias', 'ok un momento', 'ya lo hice', 'sigue sin enganchar'];

  function rowOf(m) {
    var agent = m.k === 'a';
    return { createdate: iso(m.date), usertype: agent ? (m.bot ? 'BOT' : 'ASESOR') : null, interactiontype: m.k === 'img' ? 'image' : 'text', interactiontext: m.k === 'img' ? (m.img && m.img.startsWith('samples/') ? m.img : FILES + m.img) : m.t, userid: agent && !m.bot ? 15711 : null };
  }
  function makeTicket(o) {
    var tk = {
      ticketnum: o.no, conversationid: seqConv++, personid: seqPerson++, depto: o.dept, tech: o.tech, contract: o.contract, sot: String(o.sot),
      name: o.dept + ' - ' + o.tech, phone: o.phone, start: Date.now() - o.elapsed * 1000, deadline: Date.now() + o.remaining * 1000,
      channel: 'INBOUND', first: o.first || '27/6/2024, 1:27:58 p.m.', total: o.total || (20 + Math.floor(Math.random() * 400)), rows: [], html: '', lastText: '', lastAt: Date.now()
    };
    tk.full = tk.name + ' ' + tk.contract;
    return tk;
  }
  function newInvented(opt) {
    opt = opt || {};
    var el = opt.elapsed != null ? opt.elapsed : 120 + Math.floor(Math.random() * 1200);
    var dept = opt.dept || pick(POOL.dept), tech = opt.tech || pick(POOL.tech), contract = opt.contract || pick(POOL.contract);
    var ticketCase = opt.testCase || (opt.caseIndex != null ? TEST_CASES[opt.caseIndex] : pick(TEST_CASES));
    var sub = ticketCase[2], serv = ticketCase[1], sot = opt.sot || (92930000 + Math.floor(Math.random() * 9999));
    var tk = makeTicket({ no: opt.no || nextSimulationTicket(), dept: dept, tech: tech, contract: contract, sot: sot, elapsed: el, remaining: Math.max(60, 1800 - Math.min(el, 1500)), phone: opt.phone || ('519' + (10000000 + Math.floor(Math.random() * 89999999))) });
    var t0 = Date.now() - el * 1000, s = 0, at = function (sec) { s += sec; return new Date(t0 + s * 1000); };
    var msgs = [
      { k: 'c', date: at(0), t: 'Hola, soy el técnico ' + tech + ' del departamento ' + dept + ', de la contrata ' + contract + ', necesito ayuda del grupo Grupo 19 con la SOT ' + sot + ' para gestión de:\nRPC TEC: ' + tk.phone + '\nRegion: ' + POOL.region[dept] + '\nServicio: ' + serv + '\nGestión: Especializada\nTipo: null \nMotivo: null \nSubmotivo: ' + sub },
      { k: 'a', bot: true, date: at(0), t: 'Te estamos contactando con un asesor especializado, espera un momento por favor.' },
      { k: 'a', date: at(12), t: 'Hola Técnico, Procederemos con la atención' }
    ];
    var iImg = Math.floor(Math.random() * IMG.length);
    (opt.clean ? [] : (FOLLOW[ticketCase[0]] || FOLLOW[sub] || [])).forEach(function (f) {
      if (f[0] === 'img') msgs.push({ k: 'img', date: at(20), img: IMG[iImg++ % IMG.length] });
      else msgs.push({ k: f[0], date: at(15 + Math.floor(Math.random() * 25)), t: f[1] });
    });
    var keep = col.innerHTML; col.innerHTML = '';
    msgs.forEach(function (m) { appendMsg(m); tk.rows.push(rowOf(m)); });
    tk.html = col.innerHTML; col.innerHTML = keep;
    var lm = msgs[msgs.length - 1]; tk.lastText = lm.t || ''; tk.lastAt = lm.date.getTime();
    return tk;
  }

  // Ticket 1 = el real guardado (se deja igual; sus filas se leen del propio DOM)
  (function () {
    var r0 = $('.jss130', firstWrap), full0 = $('.jss134', r0).textContent;
    var tk = makeTicket({ no: '09170949', dept: 'LA LIBERTAD', tech: 'CORTIJO VILLANUEVA JOSE FRANCOIS', contract: 'CONEXIT S.A.C', sot: '92922520', elapsed: 692, remaining: 1681, phone: '51953893022', total: 333 });
    tk.full = full0; tk.lastText = $('.jss132', r0).children[1].textContent; tk.html = col.innerHTML;
    $$('[id^="interaction-"]', col).forEach(function (n) {
      var inner = $('.jss110, .jss113', n); if (!inner) return;
      var m = /(\d+)\/(\d+)\/(\d+), (\d+):(\d+):(\d+) (a|p)/.exec(inner.title || ''), d = nowD();
      if (m) { var h = (+m[4]) % 12 + (m[7] === 'p' ? 12 : 0); d = new Date(+m[3], +m[2] - 1, +m[1], h, +m[5], +m[6]); }
      var agent = n.classList.contains('jss98'), isImg = !!$('.jss113', n), t = '';
      if (!isImg) t = textSpan(inner).textContent;
      var mm = { k: isImg ? 'img' : (agent ? 'a' : 'c'), date: d, t: t, bot: /^Te estamos contactando/.test(t), img: isImg ? ($('img', inner).getAttribute('src') || '').split('/').pop() : '' };
      tk.rows.push(rowOf(mm));
    });
    tickets.push(tk);
  })();
  [
    { dept: 'LIMA', tech: 'RAMIREZ TORRES DIEGO ARMANDO', contract: 'CALATEL PERU S.A.C', caseIndex: 4, sot: 92931047, no: '09171002', elapsed: 540, phone: '51900100201' },
    { dept: 'AREQUIPA', tech: 'HUAMANI CCAMA JORGE LUIS', contract: 'TELESUR S.A.C', caseIndex: 11, sot: 92934410, no: '09171015', elapsed: 330, phone: '51900100202' },
    { dept: 'PIURA', tech: 'SANCHEZ ORTIZ KEVIN ANTHONY', contract: 'REDES DEL NORTE E.I.R.L.', caseIndex: 3, sot: 92936825, no: '09171031', elapsed: 190, phone: '51900100203' },
    { dept: 'CUSCO', tech: 'MAMANI QUISPE ROSA ELENA', contract: 'ANDES FIBRA S.A.C', caseIndex: 6, sot: 92938102, no: '09171044', elapsed: 75, phone: '51900100204' }
  ].forEach(function (o) { tickets.push(newInvented(o)); });
  seeding = false;

  // 5) Pantalla (DOM real de Laraigo)
  function setLabel(root, label, value) {
    $$('.jss191', root).forEach(function (l) { if (l.textContent.trim() === label) { var v = l.nextElementSibling; if (v) v.textContent = value; } });
  }
  function renderList() {
    sizer.style.height = (tickets.length * ROW_H) + 'px'; sizer.innerHTML = '';
    tickets.forEach(function (tk, i) {
      var w = wrapTpl.cloneNode(false); w.style.top = (i * ROW_H) + 'px'; w.style.height = ROW_H + 'px';
      var it = itemTpl.cloneNode(true); it.classList.toggle('jss107', tk === current);
      $('.jss134', it).textContent = tk.full; $('.jss132', it).children[1].textContent = tk.lastText;
      var c = $$('.jss156', it); c[0].textContent = tk.ticketnum; c[3].textContent = tk.channel; tk.cells = c;
      c[1].textContent = dur((Date.now() - tk.start) / 1000); c[2].textContent = dur((tk.deadline - Date.now()) / 1000);
      it.addEventListener('click', function () { select(tk, true); });
      w.appendChild(it); sizer.appendChild(w);
    });
    if (tabLabels[0]) tabLabels[0].textContent = 'Asignados(' + tickets.length + ')';
    if (tabLabels[2]) tabLabels[2].textContent = 'Cerrados hoy(' + closedCount + ')';
  }
  function renderSide(tk) {
    var head = $('.jss97'), panel = $('.jss184');
    head.children[0].textContent = tk ? tk.full : ''; setFirstText(head.children[1], tk ? 'Ticket ' + tk.ticketnum : '');
    if (!tk) return;
    var big = $('div[style*="font-size: 18px"]', panel); if (big) big.textContent = tk.full;
    setLabel(panel, 'Teléfono', tk.phone); setLabel(panel, 'Nombre', tk.name); setLabel(panel, 'Apellido', tk.contract); setLabel(panel, 'Nickname', tk.full);
    setLabel(panel, 'Fecha de primer contacto', tk.first); setLabel(panel, 'Fecha de último contacto', full(new Date(tk.lastAt)));
    setLabel(panel, 'Total Conversaciones', String(tk.total));
  }
  function ticketObj(t) {
    return { ticketnum: t.ticketnum, conversationid: t.conversationid, personid: t.personid, status: 'ASIGNADO', displayname: t.full, communicationchannelid: 64,
      personcommunicationchannel: 'PE.' + (2000702580000000 + t.personid) + '_WHAL', communicationchannelsite: '51915021111', communicationchanneltype: 'WHAL', isAnswered: true, countnewmessages: 0 };
  }
  function toContent(type, extra) { window.postMessage(Object.assign({ source: 'SHYRLEY_BRIDGE', type: type, _nonce: 'simulador' }, extra), '*'); }
  function select(tk, notify) {
    if (current && current !== tk) current.html = col.innerHTML;
    current = tk; col.innerHTML = tk.html; renderSide(tk); renderList(); scroller.scrollTop = scroller.scrollHeight;
    if (notify) toContent('TICKET_SELECTED', { ticketnum: tk.ticketnum, conversationid: tk.conversationid, ticket: ticketObj(tk) });
  }
  function pushAssigned() { toContent('ASSIGNED_TICKETS', { tickets: tickets.map(ticketObj) }); }

  // Igual que el WebSocket de la plataforma: cada mensaje (asesor o técnico) llega al instante a SHYRLEY
  function add(conv, usertype, itype, text) {
    var tk = byConv(conv); if (!tk) return;
    var d = nowD(), m = { k: itype === 'image' ? 'img' : (usertype ? 'a' : 'c'), date: d, t: text, img: itype === 'image' ? (String(text).startsWith('samples/') ? text : IMG[0]) : undefined };
    tk.rows.push({ createdate: iso(d), usertype: usertype, interactiontype: itype, interactiontext: text, userid: usertype === 'ASESOR' ? 15711 : null });
    if (itype !== 'LOG') {
      if (tk === current) appendMsg(m); else { var keep = col.innerHTML; col.innerHTML = tk.html; appendMsg(m); tk.html = col.innerHTML; col.innerHTML = keep; }
      tk.lastText = itype === 'image' ? '[Imagen adjunta]' : itype === 'video' ? '[Video adjunto]' : text; tk.lastAt = d.getTime(); tk.deadline = Date.now() + 1800000;
      renderList(); if (tk === current) renderSide(tk);
    }
    if (!seeding && itype !== 'LOG' && usertype !== 'BOT') {
      toContent('LIVE_MESSAGE', { conversationid: tk.conversationid, ticketnum: tk.ticketnum, usertype: usertype === 'ASESOR' ? 'agent' : 'client', userid: usertype === 'ASESOR' ? 15711 : 0,
        text: text, typemessage: itype, interactiontype: itype, uuid: 'sim-' + Math.random().toString(36).slice(2) });
    }
  }
  var delivered = function (c) { add(c, 'BOT', 'LOG', 'MENSAJE ENTREGADO text'); };

  // 6) Este simulador hace de "page-bridge.js": contesta los comandos de SHYRLEY
  window.addEventListener('message', function (ev) {
    var d = ev.data;
    if (ev.source !== window || !d || d.source !== 'SHYRLEY_CONTENT') return;
    var reqId = d.requestId;
    if (d.action === 'FETCH_CONVERSATION_INTERACTIONS') {
      var tk = byConv(d.payload.conversationid);
      setTimeout(function () { toContent('FETCH_INTERACTIONS_RESULT', { requestId: reqId, ok: true, interactions: JSON.parse(JSON.stringify(tk ? tk.rows : [])), person: null }); }, 150);
    } else if (d.action === 'SEND_API_REPLY') {
      var pm = d.payload.ticketMeta || {}, conv = Number(pm.conversationid);
      log('📤 SEND_API_REPLY  "' + String(d.payload.messageText).slice(0, 90) + '"', 'ok');
      toContent('API_REPLY_RESULT', { requestId: reqId, ok: true, ticketnum: pm.ticketnum });
      if (conv) { add(conv, 'ASESOR', 'text', d.payload.messageText); delivered(conv); }
    } else if (d.action === 'POLL_ASSIGNED_TICKETS') {
      toContent('POLL_ASSIGNED_RESULT', { requestId: reqId, ok: true });
    } else if (d.action === 'CLOSE_TICKET') {
      var p = d.payload || {}, m = p.ticketMeta || {};
      var b1 = { conversationid: m.conversationid, classificationid: p.classification === 'efectivo' ? 879 : 880, jobplan: '', operation: 'INSERT' };
      var b2 = { p_conversationid: m.conversationid, p_motivo: p.motivo === 'completado' ? 'Resuelto' : 'Irrelevante', ticketnum: m.ticketnum, status: 'CERRADO', isanswered: false, p_obs: p.obs };
      if (p.skipClassify) log('↩️ Reintento: ya estaba clasificado, solo se vuelve a cerrar', 'warn');
      else log('📤 POST /api/main  ' + JSON.stringify(b1), 'ok');
      log('📤 POST /api/ticket/close  ' + JSON.stringify(b2).slice(0, 260), 'ok');
      setTimeout(function () {
        if (failClose) { log('❌ (simulado) el servidor rechazó el cierre', 'bad'); toContent('CLOSE_TICKET_RESULT', { requestId: reqId, ok: false, step: 'CLOSE', classified: true, reason: 'CLOSE_FAILED' }); return; }
        toContent('CLOSE_TICKET_RESULT', { requestId: reqId, ok: true, ticketnum: m.ticketnum, conversationid: m.conversationid });
        log('✅ Ticket #' + m.ticketnum + ' cerrado (clasificación ' + b1.classificationid + ', motivo ' + b2.p_motivo + ')', 'ok');
        removeTicket(Number(m.conversationid));
        log('🗑️ Chat y bandeja retirados al mismo tiempo', 'ok');
      }, 300);
    }
  });
  function removeTicket(conv) {
    var tk = byConv(conv); if (!tk) return;
    tickets.splice(tickets.indexOf(tk), 1); closedCount++;
    if (current === tk) { current = null; col.innerHTML = ''; renderSide(null); toContent('TICKET_SELECTED', { ticketnum: null, conversationid: null, ticket: null }); }
    renderList(); pushAssigned();
  }

  // 7) Interacción en la pantalla
  function sendAgent() {
    var txt = (textarea.value || '').trim(); if (!txt || !current) return;
    add(current.conversationid, 'ASESOR', 'text', txt); delivered(current.conversationid);
    textarea.value = ''; textarea.dispatchEvent(new Event('input', { bubbles: true }));
    log('✉️ Enviaste: ' + txt.split('\n')[0].slice(0, 70));
    var tk = current;
    if (autoReply && !/consulta adicional|no responder en 3 min/i.test(txt)) setTimeout(function () { if (tickets.indexOf(tk) > -1) add(tk.conversationid, null, 'text', pick(REPLIES)); }, 3000 + Math.random() * 3000);
  }
  document.addEventListener('click', function (e) {
    if (e.target.closest('.jss123')) sendAgent();
    var b = e.target.closest('button[title="Cerrar ticket"]'); if (b && current) { log('🗑️ Cerrado a mano desde el botón del encabezado', 'warn'); removeTicket(current.conversationid); }
  });
  textarea.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAgent(); } }, true);
  setInterval(function () {
    tickets.forEach(function (tk) { if (tk.cells) { tk.cells[1].textContent = dur((Date.now() - tk.start) / 1000); tk.cells[2].textContent = dur((tk.deadline - Date.now()) / 1000); } });
    var c = $('#sim-clock'); if (c) c.textContent = nowD().toLocaleTimeString('es-PE') + (clockOffset ? '  (+' + Math.round(clockOffset / 1000) + ' s)' : '');
  }, 1000);

  // 8) Laboratorio de pruebas de extremo a extremo (sobre los bridges simulados)
  var QUESTION = '¿Tiene alguna consulta adicional? De no responder en 3 min, este ticket procederá a cerrarse. Gracias';
  var QUESTION_SHORT = 'De no responder en 3 min, este ticket procederá a cerrarse. Gracias';
  var css = `
  #sim-box{position:fixed;left:12px;bottom:12px;z-index:2147483000;font:12px/1.45 Arial,sans-serif;color:#e6eef7}
  #sim-toggle{background:#122b44;color:#d7edff;border:1px solid #3e9bda;border-radius:10px;padding:8px 15px;cursor:pointer;box-shadow:0 3px 14px #0006;font-weight:bold}
  #sim-menu{display:none;width:385px;max-width:calc(100vw - 25px);max-height:86vh;overflow:auto;margin-bottom:6px;background:#151f2d;border:1px solid #42556d;border-radius:13px;padding:13px;box-shadow:0 10px 34px #000b;box-sizing:border-box}
  #sim-menu *{box-sizing:border-box}#sim-menu h4{margin:13px 0 5px;font-size:12px;color:#9acfff;border-bottom:1px solid #354358;padding-bottom:4px}
  #sim-menu label{display:block;font-size:11px;color:#b5c8d9;margin:6px 0 3px}
  #sim-menu select,#sim-menu input,#sim-menu textarea{width:100%;background:#0b1420;border:1px solid #48617a;border-radius:7px;color:#edf5ff;padding:8px;min-height:32px;font:12px Arial,sans-serif}
  #sim-menu textarea{resize:vertical;min-height:55px}#sim-menu button{display:block;width:100%;margin:4px 0;padding:8px;border:1px solid #45627d;border-radius:7px;background:#25425d;color:#fff;cursor:pointer;font:12px Arial,sans-serif;text-align:left}
  #sim-menu button:hover{background:#345d7f}#sim-menu button:focus-visible,#sim-menu select:focus-visible{outline:2px solid #8ccaff}
  #sim-menu .sim-grid{display:grid;grid-template-columns:1fr 1fr;gap:5px}#sim-menu .sim-grid button{margin:0}
  #sim-menu .sim-primary{background:#145541;border-color:#2d9d74}#sim-menu .sim-warn{background:#553b24;border-color:#957343}
  #sim-menu .sim-note{background:#102438;border-left:3px solid #68b5e7;padding:8px;border-radius:5px;font-size:11px;color:#bcd3e7;margin:7px 0}
  #sim-menu .sim-photo-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:9px 0}
  #sim-menu .sim-photo-item{display:flex;flex-direction:column;align-items:stretch;gap:4px;padding:6px;background:#213148;text-align:left;white-space:normal;border:1px solid #49627f;border-radius:8px;cursor:pointer;color:#fff}
  #sim-menu .sim-photo-item img{display:block;width:100%;height:110px;object-fit:contain;background:#101928;border-radius:4px}
  #sim-menu .sim-photo-item span{font:11px Arial,sans-serif}
  #sim-log{background:#080f18;border-radius:8px;padding:7px;font:11px/1.5 Consolas,monospace;height:155px;overflow:auto;white-space:pre-wrap;user-select:text}
  #sim-log .ok{color:#7ee2b8}#sim-log .warn{color:#ffd37a}#sim-log .bad{color:#ff8a9b}
  #sim-menu .sim-head{display:flex;justify-content:space-between;align-items:center;font-weight:800;color:#bbdef9;font-size:14px}
  #sim-menu .sim-inline{display:flex;align-items:center;gap:6px;margin:6px 0}#sim-menu .sim-inline input{width:auto;min-height:auto}
  #sim-menu .sim-inline label{display:inline;margin:0}#sim-menu .sim-status{color:#a7daff;font-size:11px}
  `;
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  var box = document.createElement('div'); box.id = 'sim-box';
  box.innerHTML = `<section id="sim-menu" aria-label="Panel de pruebas LUCARIO">
  <div class="sim-head"><span>Laboratorio SHYRLEY</span><span id="sim-clock" class="sim-status">—</span></div>
  <div class="sim-note">Entorno ficticio y local. No envía mensajes ni cierra tickets reales. Los botones de LUCARIO y sus reglas siguen funcionando sobre el chat simulado.</div>
  <h4>1. Generar ticket de prueba</h4>
  <label for="sim-case">Tipo de ticket / Servicio y Submotivo</label><select id="sim-case"></select>
  <div class="sim-inline"><input id="sim-clean" type="checkbox" checked><label for="sim-clean">Ticket nuevo sin respuestas ni evidencias previas</label></div>
  <button id="sim-create" class="sim-primary">＋ Crear y abrir ticket seleccionado</button>
  <button id="sim-format">Enviar otro formato al ticket abierto</button>
  <h4>2. Simular al técnico</h4>
  <label for="sim-reply-text">Mensaje del técnico</label>
  <textarea id="sim-reply-text">Sí, tengo una consulta adicional.</textarea>
  <div class="sim-grid"><button id="sim-tech-msg">💬 Técnico responde</button><button id="sim-tech-photo">▧ Envía imagen</button><button id="sim-tech-video">▣ Envía video</button><button id="sim-tech-evidence">▤ Evidencia en texto</button></div>
  <details id="sim-ocr-fixtures">
    <summary>Fotos para escanear · 7 casos</summary>
    <p class="sim-note">Abre un ticket de prueba. Pulsa una foto para simular que el técnico la adjuntó al chat. Luego usa Escanear equipo y selecciona la foto dentro del chat.</p>
    <div class="sim-photo-grid" id="sim-ocr-photos"></div>
  </details>
  <button id="sim-template-image">▧ Enviar plantilla + imagen (asesor)</button>
  <h4>3. Mensajes y cierre</h4>
  <div class="sim-grid"><button id="sim-template">Enviar plantilla de ejemplo</button><button id="sim-question">Enviar aviso 3 min</button><button id="sim-question-short">Aviso 3 min corto</button><button id="sim-irrelevant">Marcar IRRELEVANTE</button><button id="sim-complete">Marcar COMPLETADO</button><button id="sim-close">Pulsar Cerrar ya</button></div>
  <div class="sim-note">Para probar la plantilla generada por LUCARIO, utiliza «Enviar plantilla» en su propio panel. «Plantilla de ejemplo» simula un mensaje del asesor para probar su detección.</div>
  <h4>4. Reloj virtual</h4>
  <div class="sim-grid"><button id="sim-1m">⏩ +1 minuto</button><button id="sim-2m">⏩ +2 minutos</button><button id="sim-3m">⏩ +3 min 10 s</button><button id="sim-10s">⏩ +10 segundos</button></div>
  <div class="sim-status" id="sim-offset">Tiempo adelantado: 0 s</div>
  <h4>5. Pruebas de errores y notificaciones</h4>
  <div class="sim-grid"><button id="sim-auto">Técnico responde solo: NO</button><button id="sim-fail">Error de cierre: NO</button><button id="sim-reset" class="sim-warn">Reiniciar simulación</button><button id="sim-export">Copiar registro</button></div>
  <h4>6. Consulta TOA simulada</h4>
  <div class="sim-note">La búsqueda TOA responde localmente según el escenario seleccionado. No abre TOA ni utiliza credenciales.</div>
  <label for="sim-toa-status">Resultado / estado de actividad</label>
  <select id="sim-toa-status"><option value="started">Iniciada</option><option value="pending">Pendiente</option><option value="suspended">Suspendida</option><option value="completed">Completada</option><option value="notdone">No realizada</option><option value="cancelled">Cancelada</option><option value="not_found">SOT no encontrada</option><option value="needs_calibration">Falta calibrar TOA</option><option value="no_tab">Pestaña TOA no abierta</option><option value="auth">Sesión TOA caducada</option></select>
  <label for="sim-toa-kind">Categoría de actividad</label><select id="sim-toa-kind"><option value="normal">Dentro de TOA</option><option value="fuera">Fuera de TOA</option></select>
  <label for="sim-toa-work">Tipo / servicio</label><input id="sim-toa-work" value="FTTH - INSTALACIÓN">
  <label for="sim-toa-sub">Subtipo (solo mantenimiento dentro de TOA)</label><input id="sim-toa-sub" value="INSTALACION DE SERVICIO">
  <label for="sim-toa-equipment">Equipos a instalar · datos ficticios</label><select id="sim-toa-equipment"><option value="example">1 ONT, 2 decos, 1 repetidor</option><option value="empty">Tabla sin equipos</option><option value="unknown">Tabla no disponible</option></select>
  <div class="sim-inline"><input id="sim-toa-pending" type="checkbox"><label for="sim-toa-pending">Detalle pendiente de lectura</label></div>
  <button id="sim-toa-search" class="sim-primary">Buscar SOT del ticket en TOA (simulado)</button>
  <div id="sim-toa-result" class="sim-status" aria-live="polite">Resultado pendiente.</div>
  <h4>7. Registro de eventos</h4><div id="sim-log" aria-live="polite"></div>
  </section><button id="sim-toggle" aria-expanded="false">PRUEBAS LUCARIO</button>`;
  document.body.appendChild(box);
  var caseSelect = $('#sim-case');
  TEST_CASES.forEach(function (c, i) { var o = document.createElement('option'); o.value = String(i); o.textContent = c[0] + ' · Submotivo: ' + c[2] + ' · Servicio: ' + c[1]; caseSelect.appendChild(o); });
  var getCase = function () { return TEST_CASES[Number(caseSelect.value) || 0]; };
  var need = function () { if (!current) { log('Primero abre o crea un ticket', 'warn'); return false; } return true; };
  const ocrPhotoSamples = [["deco-sei800amx", "Deco SEI800AMX", "SN del deco, no STB MAC"], ["ont-huawei-hg8145x6-13", "ONT Huawei HG8145X6-13", "SN de la ONT, no MAC ni PROD ID"], ["deco-zte-b866v2-h", "Deco ZTE B866V2-H", "Número de serie del deco, no Packing SN ni ETH MAC"], ["ont-huawei-k562e-10", "Huawei K562e-10", "SN de la etiqueta, no MAC"], ["repetidor-zte-h3601p", "Repetidor ZTE H3601P", "D-SN de la caja, no MAC ni EN"], ["ont-huawei-k562e-10-girado", "Huawei K562e-10 · foto girada", "SN con la foto de lado; caso difícil"], ["emta-castlenet-infinity-601", "EMTA CastleNet Infinity 601", "CM MAC (Node ID), no EMTA MAC ni WAN MAC"]];
  const ocrPhotoList = $('#sim-ocr-photos');
  ocrPhotoSamples.forEach(([file, name, expected]) => {
    const path = 'samples/ocr-chat/' + file + '.jpg';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sim-photo-item';
    const preview = document.createElement('img');
    preview.src = path;
    preview.loading = 'lazy';
    preview.alt = '';
    const label = document.createElement('strong');
    label.textContent = name;
    const hint = document.createElement('span');
    hint.textContent = expected;
    button.append(preview, label, hint);
    button.onclick = () => technician('image', path);
    ocrPhotoList.append(button);
  });
  var say = function (txt, tag) { if (!need()) return; add(current.conversationid, 'ASESOR', 'text', txt); delivered(current.conversationid); log(tag + ' #' + current.ticketnum, 'warn'); };
  var technician = function (typ, text) { if (!need()) return; var number = current.ticketnum; add(current.conversationid, null, typ, text); log('Técnico #' + number + ': ' + (typ === 'text' ? text.slice(0, 85) : '[' + typ + ']'), 'warn'); };
  function formatFor(t, c) {
    return 'Hola, soy el técnico ' + t.tech + ' del departamento ' + t.depto + ', de la contrata ' + t.contract + ', necesito ayuda del grupo Grupo 19 con la SOT ' + t.sot + ' para gestión de:\nRPC TEC: ' + t.phone + '\n' +
      'Region: NORTE\nServicio: ' + c[1] + '\nGestión: Especializada\nTipo: null\nMotivo: null\nSubmotivo: ' + c[2];
  }
  function advance(ms) {
    clockOffset += ms;
    $('#sim-offset').textContent = 'Tiempo adelantado: ' + Math.floor(clockOffset / 60000) + ' min ' + Math.floor((clockOffset % 60000) / 1000) + ' s';
    log('Reloj virtual adelantado ' + (ms / 1000) + ' s. Los intervalos reales siguen ejecutándose.', 'ok');
    renderList();
  }
  function selectedClosure(id) {
    if (!need()) return;
    var btn = document.getElementById(id);
    if (!btn) { log('No aparece el control ' + id + ' en LUCARIO', 'bad'); return; }
    btn.click(); log('Selección de cierre: ' + id, 'ok');
  }
  function clickShyrley(id) {
    if (!need()) return;
    var btn = document.getElementById(id);
    if (!btn) { log('No aparece ' + id + ' en el panel de LUCARIO', 'bad'); return; }
    btn.click(); log('Acción de LUCARIO: ' + id, 'ok');
  }
  $('#sim-toggle').onclick = function () { var m = $('#sim-menu'), open = m.style.display !== 'block'; m.style.display = open ? 'block' : 'none'; this.setAttribute('aria-expanded', String(open)); };
  $('#sim-create').onclick = function () {
    var c = getCase(), tk = newInvented({ elapsed: 5, clean: $('#sim-clean').checked, testCase: c });
    tickets.push(tk); renderList(); pushAssigned(); select(tk, true);
    log('NUEVO #' + tk.ticketnum + ': ' + c[0] + ' | ' + c[2] + ' | ' + c[1], 'ok');
  };
  $('#sim-format').onclick = function () { if (need()) technician('text', formatFor(current, getCase())); };
  $('#sim-tech-msg').onclick = function () { technician('text', $('#sim-reply-text').value || 'Sí, tengo una consulta.'); };
  $('#sim-tech-photo').onclick = function () { technician('image', FILES + IMG[0]); };
  $('#sim-tech-video').onclick = function () { technician('video', 'simulado://video-evidencia.mp4'); };
  $('#sim-tech-evidence').onclick = function () { technician('text', 'Adjunto información: ya realicé la validación desde TOA y comprobé los datos del equipo.'); };
  $('#sim-template').onclick = function () { if (need()) say('TICKET: ' + current.ticketnum + '\nMESA MULTISKILL HITSS - REENVÍO\nCONFORMIDAD: EXITOSO\nREALIZADO POR: ASESOR DE PRUEBA', 'Plantilla enviada en'); };
  $('#sim-template-image').onclick = function () {
    if (!need()) return;
    var templateText = 'TICKET: ' + current.ticketnum + '\nMESA MULTISKILL HITSS - REENVÍO\nCONFORMIDAD: EXITOSO\nREALIZADO POR: ASESOR DE PRUEBA';
    // El backend ficticio guarda la descripción textual junto al adjunto multimedia.
    var d = nowD();
    current.rows.push({createdate: iso(d), usertype:'ASESOR', userid:15711, interactiontype:'image',
      interactiontext: FILES + IMG[0], caption: templateText});
    toContent('LIVE_MESSAGE', {conversationid:current.conversationid, ticketnum:current.ticketnum,
      usertype:'agent', userid:15711, interactiontype:'image', typemessage:'image',
      text: FILES + IMG[0], caption:templateText, uuid:'sim-mixed-' + Math.random().toString(36).slice(2)});
    log('Plantilla + imagen enviadas juntas en #' + current.ticketnum, 'ok');
  };
  $('#sim-question').onclick = function () { say(QUESTION, 'Aviso de 3 minutos en'); };
  $('#sim-question-short').onclick = function () { say(QUESTION_SHORT, 'Aviso corto de 3 minutos en'); };
  $('#sim-complete').onclick = function () { selectedClosure('shy-completado'); };
  $('#sim-irrelevant').onclick = function () { selectedClosure('shy-irrelevante'); };
  $('#sim-close').onclick = function () { clickShyrley('shy-close'); };
  $('#sim-1m').onclick = function () { advance(60000); };
  $('#sim-2m').onclick = function () { advance(120000); };
  $('#sim-3m').onclick = function () { advance(190000); };
  $('#sim-10s').onclick = function () { advance(10000); };
  $('#sim-auto').onclick = function () { autoReply = !autoReply; this.textContent = 'Técnico responde solo: ' + (autoReply ? 'SÍ' : 'NO'); log('Respuesta aleatoria automática: ' + (autoReply ? 'activada' : 'desactivada')); };
  $('#sim-fail').onclick = function () { failClose = !failClose; this.textContent = 'Error de cierre: ' + (failClose ? 'SÍ' : 'NO'); log('Fallo de servidor simulado: ' + (failClose ? 'activado' : 'desactivado')); };
  function refreshToaOptions() {
    simToaOptions.status = $('#sim-toa-status').value;
    simToaOptions.kind = $('#sim-toa-kind').value;
    simToaOptions.workType = $('#sim-toa-work').value;
    simToaOptions.subType = $('#sim-toa-sub').value;
    simToaOptions.pending = $('#sim-toa-pending').checked;
    simToaOptions.equipment = $('#sim-toa-equipment').value;
  }
  ['sim-toa-status','sim-toa-kind','sim-toa-work','sim-toa-sub','sim-toa-pending','sim-toa-equipment'].forEach(function(id){
    $('#'+id).addEventListener('change', refreshToaOptions);
  });
  $('#sim-toa-search').onclick = function () {
    if (!need()) return;
    refreshToaOptions();
    var r = simToaResult(current.sot);
    $('#sim-toa-result').textContent = 'SOT ' + current.sot + ': ' + (r.status === 'found' ? r.activityStatus + ' | ' + r.kind + ' | ' + r.workType : r.status);
    var refresh = document.querySelector('#sy-toa-status button, #sy-toa-refresh');
    if (refresh) refresh.click();
    else if (window.__shyrleySimRefreshToa) window.__shyrleySimRefreshToa(current.sot);
    else log('Abre el panel LUCARIO para visualizar el resultado de TOA.', 'warn');
  };
  $('#sim-reset').onclick = function () { if (!window.confirm('¿Reiniciar el simulador y borrar sus formularios de prueba?')) return; try { localStorage.removeItem('shyrley_forms_v1'); } catch (e) {} location.reload(); };
  $('#sim-export').onclick = function () {
    var text = $('#sim-log').innerText;
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function(){log('Registro copiado', 'ok');}).catch(function(){log('No se pudo copiar (requiere contexto seguro)', 'bad');});
    else { var ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); log('Registro copiado', 'ok'); } catch(e){ log('No se pudo copiar', 'bad'); } ta.remove(); }
  };

  select(tickets[0], false);
  // Al estar listo SHYRLEY, el "bridge" le presenta los tickets y el chat abierto
  setTimeout(function () {
    pushAssigned(); select(tickets[0], true);
    log('Listo. Abre un chat, pega la plantilla, marca el formulario y envía la pregunta.');
  }, 800);
  window.__sim = { tickets: tickets, add: add, advance: advance, createTicket: function (caseIndex) { caseSelect.value = String(caseIndex); $('#sim-create').click(); }, selectedTicket: function () { return current; } };
})();

