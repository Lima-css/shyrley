// ============================================================================
// SHYRLEY - CONTENT SCRIPT (ISOLATED WORLD)
// ============================================================================
// Script principal de contenido para optimización de tiempos y soporte en la plataforma de tickets.
//
// ESTRUCTURA MODULAR DEL ARCHIVO:
//   BLOQUE 1: CONSTANTES GENERALES Y DICCIONARIO DE SUBMOTIVOS
//   BLOQUE 2: ESTADO INDEPENDIENTE POR PESTAÑA
//   BLOQUE 3: FILTRO ANTI-DUPLICADOS SINCRONIZADO ENTRE PESTAÑAS
//   BLOQUE 4: PUENTE DE RED CON LA API DE LA PLATAFORMA (page-bridge.js)
//   BLOQUE 5: DELIMITADOR GEOMÉTRICO Y SELECTORES DEL DOM DE LA PLATAFORMA
//   BLOQUE 6: ANÁLISIS DE IMÁGENES EN CANVAS (TOA VS EQUIPO/CINTILLO)
//   BLOQUE 7: REGLAS DE DECISIÓN DEL 2° MENSAJE SEGÚN SUBMOTIVO
//   BLOQUE 8: MANIPULACIÓN DEL INPUT Y ENVÍO DE MENSAJES (DOM & API)
//   BLOQUE 9: EXTRACCIÓN DE METADATOS ("Submotivo:", SOT, TICKET)
//   BLOQUE 10: FLUJO DE ATENCIÓN EN 2° PLANO POR API (SALUDO 0s + 5s)
//   BLOQUE 11: ESCÁNER AUTOMÁTICO DE COLA Y OBSERVADORES DE BANDEJA
//   BLOQUE 12: INTERFAZ GRÁFICA DE USUARIO (PANEL LUCARIO Y MINI-CUBO)
// ============================================================================

(function () {
  'use strict';

  if (window.__shyrleyAdvisorBoot === '4.3.13') return;
  window.__shyrleyAdvisorBoot = '4.3.13';
  const { key: PROFILE_KEY, normalize: normalizeAdvisorProfile } = ShyrleyAdvisorProfile;
  let advisorProfile = null;
  const DEFAULT_ADVISOR_PROFILE = Object.freeze(normalizeAdvisorProfile("SHYRLEY MELGAJERO", "E760465"));
  const DEFAULT_APPLIED_KEY = 'shyrley_default_E760465';

  // ==========================================================================
  // BLOQUE 1: CONSTANTES GENERALES Y DICCIONARIO DE SUBMOTIVOS
  // ==========================================================================

  const INITIAL_CONTACT_TEXT = "Hola Técnico, Procederemos con la atención";
  const FOLLOW_UP_INTERVAL_MS = 5000; // 5 segundos de espera antes del 2° mensaje

  const SERVICE_REASON_RULES = [
    {
      id: "reenvio",
      name: "Reenvío de señal",
      keywords: ["reenvio"],
      defaultQuestion: "Enviar captura de reenvio desde su toa"
    },
    {
      id: "cintillos",
      name: "Consulta de Cintillos",
      keywords: ["cintillo", "fat", "tap"],
      defaultQuestion: "Enviar captura de imagen de Fat/Tap y cintillos"
    },
    {
      id: "mesh",
      name: "Registro de Mesh",
      keywords: ["mesh", "repetidor", "medh"],
      defaultQuestion: "Enviar imagen del repetidor"
    },
    {
      id: "manto",
      name: "SOT de Manto",
      keywords: ["manto", "mantto", "mantenimiento"],
      defaultQuestion: "Enviar motivo de sot de manto"
    },
    {
      id: "pext",
      name: "Derivación a PEXT",
      keywords: ["pext", "derivacion", "planta externa"],
      defaultQuestion: "Enviar evidencias porfavor"
    },
    {
      id: "activaciones",
      name: "Activaciones",
      keywords: ["activacion", "activar"],
      defaultQuestion: "Enviar error de toa"
    }
  ];

  function normalizeText(str) {
    return (str || '')
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim();
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // ==========================================================================
  // BLOQUE 2: ESTADO INDEPENDIENTE POR PESTAÑA
  // ==========================================================================
  let isDisabledInThisTab = true; // Esperar la carga del perfil, incluidas las preferencias guardadas.
  let isMinimizedToCube = localStorage.getItem('shyrley_minimized') === 'true';
  let manualObserver = null;
  let inboxArrivalObserver = null;

  // ==========================================================================
  // BLOQUE 3: FILTRO ANTI-DUPLICADOS SINCRONIZADO ENTRE PESTAÑAS
  // ==========================================================================
  let answeredRegistry = {};
  let skippedTickets = new Set();
  let isSendingLock = false;
  let isStepInProgress = false;

  chrome.storage.local.get(["shyrley_answered_registry"], (res) => {
    if (res.shyrley_answered_registry) {
      const now = Date.now();
      const cleaned = {};
      for (const [key, ts] of Object.entries(res.shyrley_answered_registry)) {
        // Descartar claves antiguas GREETED_* que fueron marcadas falsamente por lastreplyuser del Bot
        if (key.startsWith('GREETED_')) continue;
        if (now - ts < 24 * 60 * 60 * 1000) {
          cleaned[key] = ts;
        }
      }
      answeredRegistry = cleaned;
      chrome.storage.local.set({ shyrley_answered_registry: answeredRegistry });
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local") {
      if (changes.shyrley_answered_registry?.newValue) {
        answeredRegistry = changes.shyrley_answered_registry.newValue;
      }
    }
  });

  function markTicketAsGreeted(sot, ticketNum, convId) {
    const now = Date.now();
    if (sot) {
      const cleanSot = String(sot).trim();
      if (cleanSot) answeredRegistry[`V2_GREETED_SOT_${cleanSot}`] = answeredRegistry[`V2_GREETED_SOT_${cleanSot}`] || now;
    }
    if (ticketNum) {
      const cleanTkt = String(ticketNum).trim();
      if (cleanTkt) {
        apiGreetedTickets.add(cleanTkt);
        answeredRegistry[`V2_GREETED_TKT_${cleanTkt}`] = answeredRegistry[`V2_GREETED_TKT_${cleanTkt}`] || now;
      }
    }
    if (convId) {
      const cleanConv = String(convId).trim();
      if (cleanConv && cleanConv !== '0') {
        apiGreetedConvs.add(cleanConv);
        answeredRegistry[`V2_GREETED_CONV_${cleanConv}`] = answeredRegistry[`V2_GREETED_CONV_${cleanConv}`] || now;
      }
    }
    chrome.storage.local.set({ shyrley_answered_registry: answeredRegistry });
  }

  function wasTicketAlreadyGreeted(sot, ticketNum, convId) {
    if (ticketNum) {
      const cleanTkt = String(ticketNum).trim();
      if (apiGreetedTickets.has(cleanTkt) || apiAnsweredTickets.has(cleanTkt)) return true;
      if (answeredRegistry[`V2_GREETED_TKT_${cleanTkt}`] || answeredRegistry[`TICKET_${cleanTkt}`]) return true;
    }
    if (convId) {
      const cleanConv = String(convId).trim();
      if (cleanConv && cleanConv !== '0') {
        if (apiGreetedConvs.has(cleanConv) || apiAnsweredConvs.has(cleanConv)) return true;
        if (answeredRegistry[`V2_GREETED_CONV_${cleanConv}`] || answeredRegistry[`CONV_${cleanConv}`]) return true;
      }
    }
    if (!ticketNum && !convId && sot) {
      const cleanSot = String(sot).trim();
      if (answeredRegistry[`V2_GREETED_SOT_${cleanSot}`] || answeredRegistry[`SOT_${cleanSot}`]) return true;
    }
    return false;
  }

  function markTicketAsAnswered(sot, ticketNum, signature, convId = null) {
    const now = Date.now();
    if (sot) answeredRegistry[`SOT_${sot}`] = now;
    if (ticketNum) {
      const cleanTkt = String(ticketNum).trim();
      if (cleanTkt) {
        apiAnsweredTickets.add(cleanTkt);
        answeredRegistry[`TICKET_${cleanTkt}`] = now;
      }
    }
    if (signature) answeredRegistry[`SIG_${signature}`] = now;
    if (convId) {
      const cleanConv = String(convId).trim();
      if (cleanConv && cleanConv !== '0') {
        apiAnsweredConvs.add(cleanConv);
        answeredRegistry[`CONV_${cleanConv}`] = now;
      }
    }
    markTicketAsGreeted(sot, ticketNum, convId);
    chrome.storage.local.set({ shyrley_answered_registry: answeredRegistry });
  }

  function wasTicketAlreadyAnsweredInStorage(sot, ticketNum, signature, convId = null) {
    // Si conocemos el número de Ticket o conversationid, comprobamos ambos en memoria RAM y storage
    if (ticketNum) {
      const cleanTkt = String(ticketNum).trim();
      if (apiAnsweredTickets.has(cleanTkt) || answeredRegistry[`TICKET_${cleanTkt}`]) {
        return { answered: true, reason: `El Ticket ${cleanTkt} ya fue respondido.` };
      }
    }
    if (convId) {
      const cleanConv = String(convId).trim();
      if (cleanConv && cleanConv !== '0' && (apiAnsweredConvs.has(cleanConv) || answeredRegistry[`CONV_${cleanConv}`])) {
        return { answered: true, reason: `La conversación ${cleanConv} ya fue respondida.` };
      }
    }
    if (ticketNum || convId) {
      return { answered: false };
    }
    if (sot && answeredRegistry[`SOT_${sot}`]) {
      return { answered: true, reason: `La SOT ${sot} ya fue respondida.` };
    }
    if (signature && answeredRegistry[`SIG_${signature}`]) {
      return { answered: true, reason: `Este ticket ya fue respondido.` };
    }
    return { answered: false };
  }

  // Aislamiento operativo: cuando Autoreply está activo, SHYRLEY conserva
  // su panel/plantillas/TOA pero no ejecuta saludos automáticos simultáneos.
  // No se modifica ni se elimina el panel de la otra extensión.
  function isAutoreplyActive() {
    const other = document.getElementById('laraigo-copilot-container');
    if (!other || !other.isConnected) return false;
    if (other.style.display === 'none') return false;
    try { return getComputedStyle(other).display !== 'none'; }
    catch (_) { return true; }
  }

  let isScanningQueue = !isDisabledInThisTab;
  let isPausedForQuestion = false;
  let scannerLoopTimeout = null;
  let currentTicketIndex = 0;

  const imageClassificationCache = new Map();

  // ==========================================================================
  // BLOQUE 4: PUENTE DE RED CON LA API DE LA PLATAFORMA (page-bridge.js)
  // Permite leer Submotivo/SOT directo del JSON (UFN_CONVERSATION_PERSON_SEL / INTERACTION)
  // sin depender del scroll, y enviar mensajes directo a POST /api/ticket/reply
  // ==========================================================================
  // Handshake criptográfico de sesión con page-bridge.js
  const _SEC_STORAGE_KEY = '__shyrley_exp_sec_n_' + (function () {
    let h = 0, s = window.location.host || 'lucario';
    for (let i = 0; i < s.length; i++) { h = ((h << 5) - h) + s.charCodeAt(i); h |= 0; }
    return Math.abs(h).toString(36);
  })();

  let localFallbackNonce = '';
  function getBridgeNonce() {
    try {
      let n = sessionStorage.getItem(_SEC_STORAGE_KEY);
      if (!n) {
        n = 'n_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
        sessionStorage.setItem(_SEC_STORAGE_KEY, n);
      }
      localFallbackNonce = n;
      return n;
    } catch (e) {
      if (!localFallbackNonce) {
        localFallbackNonce = 'n_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
      }
      return localFallbackNonce;
    }
  }

  const apiTicketsByTicketNum = new Map();
  const apiTicketsByConvId = new Map();
  const apiInteractionsByConvId = new Map();
  const apiPersonByTicketNum = new Map();
  const apiPersonByConvId = new Map();
  const apiGreetedTickets = new Set();
  const apiGreetedConvs = new Set();
  const apiAnsweredTickets = new Set();
  const apiAnsweredConvs = new Set();
  const greetedTimestampByTicket = new Map();
  const backgroundTicketsInProgress = new Set();
  const backgroundConvsInProgress = new Set();
  const notifiedTicketsLocalSet = new Set();
  const pendingBridgeRequests = new Map();
  let lastOpenedTicketNum = null;
  let lastOpenedConvId = null;
  let reduxSelectedTicketNum = null;
  let reduxSelectedConvId = null;

  // Enviar notificación nativa de Windows (Punto 1) con filtro de 1 sola vez por Ticket (Punto 5)
  function notifyNewTicketOnce(ticketNum, techName = '') {
    if (isDisabledInThisTab) return;
    const cleanNum = String(ticketNum || '').trim();
    if (!cleanNum) return;

    const ticketKey = `TKT_${cleanNum}`;
    if (notifiedTicketsLocalSet.has(ticketKey)) return;
    if (wasTicketAlreadyAnsweredInStorage(null, cleanNum, null).answered) return;

    notifiedTicketsLocalSet.add(ticketKey);

    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      try {
        chrome.runtime.sendMessage({
          action: "notifyNewTicket",
          ticketKey,
          ticketNum: cleanNum,
          techName: String(techName || '').trim()
        });
      } catch (e) {}
    }
  }

  window.addEventListener('message', async (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'SHYRLEY_BRIDGE') return;

    // Validación y sincronización de Handshake Criptográfico con page-bridge.js
    if (event.data._nonce && typeof event.data._nonce === 'string') {
      try {
        const currentNonce = sessionStorage.getItem(_SEC_STORAGE_KEY);
        if (!currentNonce) {
          sessionStorage.setItem(_SEC_STORAGE_KEY, event.data._nonce);
        } else if (event.data._nonce !== currentNonce) {
          sessionStorage.setItem(_SEC_STORAGE_KEY, event.data._nonce);
        }
        localFallbackNonce = event.data._nonce;
      } catch (e) {}
    }

    const msg = event.data;

    // SHYRLEY: mensajes en vivo (cliente/asesor) para reaccionar al instante
    if (msg.type === 'LIVE_MESSAGE') {
      try { tplKickSoon(); } catch (e) { }
      try { shyOnLiveMessage(msg); } catch (e) { }
      return;
    }

    // 0. Sincronización en tiempo real del ticket seleccionado en Redux (state.inbox.ticketSelected)
    if (msg.type === 'TICKET_SELECTED') {
      reduxSelectedTicketNum = msg.ticketnum ? String(msg.ticketnum).trim() : null;
      reduxSelectedConvId = msg.conversationid ? Number(msg.conversationid) : null;
      if (reduxSelectedTicketNum) lastOpenedTicketNum = reduxSelectedTicketNum;
      if (reduxSelectedConvId) lastOpenedConvId = reduxSelectedConvId;
      tplCache = { ticket: null, at: 0, key: null };
      try { tplKickSoon(); setTimeout(tplKickSoon, 250); setTimeout(tplKickSoon, 800); } catch (e) { }
      if (msg.ticket && msg.ticket.ticketnum && msg.ticket.conversationid) {
        const tNum = String(msg.ticket.ticketnum).trim();
        const cId = Number(msg.ticket.conversationid);
        apiTicketsByTicketNum.set(tNum, msg.ticket);
        apiTicketsByConvId.set(cId, msg.ticket);
      }
      return;
    }

    // 1. Respuesta a comandos enviados desde content.js (SEND_API_REPLY / FETCH_CONVERSATION_INTERACTIONS / POLL_ASSIGNED)
    if (
      (msg.type === 'API_REPLY_RESULT' ||
        msg.type === 'FETCH_INTERACTIONS_RESULT' ||
        msg.type === 'CLOSE_TICKET_RESULT' ||
        msg.type === 'POLL_ASSIGNED_RESULT') &&
      msg.requestId
    ) {
      const resolver = pendingBridgeRequests.get(msg.requestId);
      if (resolver) {
        pendingBridgeRequests.delete(msg.requestId);
        if (msg.type === 'API_REPLY_RESULT' && msg.ok && msg.ticketnum) {
          clearWaitingTimerOnTicketDom(msg.ticketnum);
        }
        resolver(msg);
      }
      return;
    }

    // 2. Lista de tickets en bandeja "Asignados" (UFN_CONVERSATION_SEL_TICKETSBYUSER)
    if (msg.type === 'ASSIGNED_TICKETS' && Array.isArray(msg.tickets)) {
      for (const t of msg.tickets) {
        if (!t || !t.ticketnum) continue;
        const tNum = String(t.ticketnum).trim();
        const cId = Number(t.conversationid);
        const statusUpper = String(t.status || '').toUpperCase();
        if (statusUpper && statusUpper !== 'ASIGNADO') continue;

        apiTicketsByTicketNum.set(tNum, t);
        if (cId) apiTicketsByConvId.set(cId, t);

        // Notificación nativa de Windows (1 sola vez por Ticket) apenas aparece en ASIGNADO (sin entrar al ticket)
        if (!isDisabledInThisTab) {
          notifyNewTicketOnce(tNum, t.displayname || '');
        }

        // Atención automática 100% en 2° plano por API (sin entrar al ticket ni scrollear)
        if (!isDisabledInThisTab && isScanningQueue && !isPausedForQuestion) {
          const alreadyDone = wasTicketAlreadyAnsweredInStorage(null, tNum, null, cId).answered;

          if (!alreadyDone && !backgroundTicketsInProgress.has(tNum) && (!cId || !backgroundConvsInProgress.has(cId))) {
            processTicketInBackgroundViaApi(t);
          }
        }
      }
    }

    // 3. Historial de mensajes de la conversación (UFN_CONVERSATION_SEL_INTERACTION)
    if (msg.type === 'INTERACTIONS' && msg.conversationid && Array.isArray(msg.interactions)) {
      const cId = Number(msg.conversationid);
      apiInteractionsByConvId.set(cId, msg.interactions);
      try { tplKickSoon(); } catch (e) { }
      const matchedTkt = apiTicketsByConvId.get(cId);
      // Solo actualizar lastOpenedConvId / lastOpenedTicketNum si fue clic del usuario en la UI (no desde llamadas en 2° plano)
      if (!msg.isFromBackground) {
        lastOpenedConvId = cId;
        if (matchedTkt && matchedTkt.ticketnum) {
          lastOpenedTicketNum = String(matchedTkt.ticketnum).trim();
        }
      }
      if (doesInteractionsListHaveGreeting(msg.interactions)) {
        markTicketAsGreeted(null, matchedTkt?.ticketnum || null, cId);
      }
    }

    // 4. Datos completos de la persona y variablecontext (incluye useranswer con SOT y Submotivo)
    if (msg.type === 'PERSON_CONTEXT' && msg.person) {
      const p = msg.person;
      const vc = typeof p.variablecontext === 'string'
        ? (() => { try { return JSON.parse(p.variablecontext); } catch (e) { return {}; } })()
        : (p.variablecontext || {});
      const tNum = String(msg.ticketnum || p.ticketnum || vc?.ticketnum || '').trim();
      const cId = Number(msg.conversationid || vc?.conversationid || 0);
      if (tNum) {
        apiPersonByTicketNum.set(tNum, p);
        try { tplKickSoon(); } catch (e) { }
        if (!msg.isFromBackground) {
          lastOpenedTicketNum = tNum;
        }
      }
      if (cId) {
        apiPersonByConvId.set(cId, p);
        if (!msg.isFromBackground) {
          lastOpenedConvId = cId;
        }
      }
      if (tNum && cId && !apiTicketsByTicketNum.has(tNum)) {
        const synthesized = {
          conversationid: cId,
          ticketnum: tNum,
          personid: Number(p.personid || vc?.personid),
          communicationchannelid: Number(p.lastcommunicationchannelid || vc?.communicationchannelid || 64),
          personcommunicationchannel: String(vc?.personcommunicationchannel || ''),
          communicationchannelsite: String(vc?.communicationchannelsite || '51915021111'),
          communicationchanneltype: 'WHAL',
          postexternalid: null,
          status: 'ASIGNADO'
        };
        apiTicketsByTicketNum.set(tNum, synthesized);
        apiTicketsByConvId.set(cId, synthesized);
      }
    }
  });

  function getActiveTicketMeta(explicitTicketNum = null) {
    const tNum = explicitTicketNum || getCurrentTicketNumber();
    if (tNum && apiTicketsByTicketNum.has(tNum)) {
      return apiTicketsByTicketNum.get(tNum);
    }
    if (tNum && apiPersonByTicketNum.has(tNum)) {
      const p = apiPersonByTicketNum.get(tNum);
      const vc = typeof p.variablecontext === 'string'
        ? (() => { try { return JSON.parse(p.variablecontext); } catch (e) { return {}; } })()
        : (p.variablecontext || {});
      if (vc.conversationid && (p.personid || vc.personid)) {
        return {
          conversationid: Number(vc.conversationid),
          ticketnum: tNum,
          personid: Number(p.personid || vc.personid),
          communicationchannelid: Number(p.lastcommunicationchannelid || vc.communicationchannelid || 64),
          personcommunicationchannel: String(vc.personcommunicationchannel || ''),
          communicationchannelsite: String(vc.communicationchannelsite || '51915021111'),
          communicationchanneltype: 'WHAL',
          postexternalid: null
        };
      }
    }
    if (reduxSelectedConvId && apiTicketsByConvId.has(Number(reduxSelectedConvId))) {
      return apiTicketsByConvId.get(Number(reduxSelectedConvId));
    }
    if (apiTicketsByTicketNum.size === 1) {
      return Array.from(apiTicketsByTicketNum.values())[0];
    }
    return null;
  }

  function getInteractionRawText(item) {
    if (!item || typeof item !== 'object') return '';
    return String(
      item.interactiontext ||
      item.text ||
      item.messagetext ||
      item.lastmessage ||
      ''
    );
  }

  function isHumanAdvisorInteraction(item) {
    if (!item || typeof item !== 'object') return false;
    const iType = String(item.interactiontype || item.typemessage || '').toUpperCase();
    if (iType === 'LOG') return false;
    const uType = String(item.usertype || '').toUpperCase();
    if (uType === 'BOT' || uType === 'CLIENT' || uType === 'PERSON' || uType === 'CLIENTE') return false;
    const uid = Number(item.userid || 0);
    // En la plataforma userid 2 y 3 corresponden al bot de flujo automático
    if (uid === 2 || uid === 3) return false;
    // Un identificador positivo no demuestra que el remitente sea asesor.
    // Evita detectar preguntas de 3 minutos o plantillas enviadas por clientes.
    return uType === 'ASESOR' || uType === 'AGENT';
  }

  function getCurrentTicketInteractionsSlice(interactions) {
    if (!Array.isArray(interactions) || interactions.length === 0) return [];
    let lastSubmotivoIdx = -1;
    for (let i = interactions.length - 1; i >= 0; i--) {
      const item = interactions[i];
      if (!item || String(item.interactiontype || '').toUpperCase() === 'LOG') continue;
      const txt = getInteractionRawText(item);
      if (/submotivo\s*:/i.test(txt)) {
        lastSubmotivoIdx = i;
        break;
      }
    }
    if (lastSubmotivoIdx >= 0) {
      return interactions.slice(lastSubmotivoIdx);
    }
    // Si la plantilla Submotivo vino en person.variablecontext, cortar desde el último LOG de asignación/apertura
    for (let i = interactions.length - 1; i >= 0; i--) {
      const item = interactions[i];
      if (!item) continue;
      const iType = String(item.interactiontype || item.typemessage || '').toUpperCase();
      const txt = getInteractionRawText(item).toUpperCase();
      if (iType === 'LOG' && (txt.includes('ASIGNADO A HOLDING') || txt.includes('NUEVO TICKET') || txt.includes('INICIO DE CONVERSACION'))) {
        return interactions.slice(i);
      }
    }
    return interactions.slice(-6);
  }

  function extractTextFromPersonContext(person, targetTicketNum = null, targetConvId = null) {
    if (!person || typeof person !== 'object') return '';
    let out = '';
    const vc = typeof person.variablecontext === 'string'
      ? (() => { try { return JSON.parse(person.variablecontext); } catch (e) { return {}; } })()
      : (person.variablecontext || {});
    const vcTkt = String(person.ticketnum || vc?.ticketnum || '').trim();
    const vcConv = String(vc?.conversationid || '').trim();
    const matchesTarget =
      (!targetTicketNum && !targetConvId) ||
      (!vcTkt && !vcConv) ||
      (targetTicketNum && vcTkt === String(targetTicketNum).trim()) ||
      (targetConvId && vcConv === String(targetConvId).trim());
    if (!matchesTarget) return '';

    if (vc?.useranswer) {
      out += '\n' + String(vc.useranswer);
    }
    if (vc && typeof vc === 'object') {
      for (const [k, val] of Object.entries(vc)) {
        if (k === 'useranswer' || val == null) continue;
        const strVal = String(val).trim();
        if (!strVal) continue;
        if (/submotivo\s*:/i.test(strVal) || /sot\s*[:#-]/i.test(strVal)) {
          out += '\n' + strVal;
        } else if (/^submotivo$/i.test(k.trim())) {
          out += `\nSubmotivo: ${strVal}`;
        } else if (/^sot$/i.test(k.trim()) || /numero.*sot/i.test(k.trim())) {
          out += `\nSOT: ${strVal}`;
        }
      }
    }
    return out;
  }

  function getApiCollectedTextForTicket(explicitTicketNum = null) {
    const tNum = explicitTicketNum || getCurrentTicketNumber();
    const meta = getActiveTicketMeta(tNum);
    const convId = meta?.conversationid || (reduxSelectedConvId && !explicitTicketNum ? reduxSelectedConvId : 0);
    const person =
      (tNum ? apiPersonByTicketNum.get(tNum) : null) ||
      (convId ? apiPersonByConvId.get(Number(convId)) : null) ||
      null;
    let combined = '';

    // 1. Extraer plantilla completa con SOT y Submotivo desde variablecontext (useranswer y variables de sesión)
    if (person) {
      combined += extractTextFromPersonContext(person, tNum, convId);
    }

    // 2. Respaldo desde lastmessage del ticket en Asignados si contiene la plantilla
    if (meta && meta.lastmessage && /submotivo\s*:/i.test(String(meta.lastmessage))) {
      combined += '\n' + String(meta.lastmessage);
    }

    // 3. Interacciones del ticket actual desde UFN_CONVERSATION_SEL_INTERACTION
    // Incluir mensajes del técnico y también la plantilla inicial aunque tenga usertype === 'BOT'
    if (convId && apiInteractionsByConvId.has(Number(convId))) {
      const rawInteractions = apiInteractionsByConvId.get(Number(convId)) || [];
      const currentSlice = getCurrentTicketInteractionsSlice(rawInteractions);
      for (const item of currentSlice) {
        if (!item) continue;
        const iType = String(item.interactiontype || item.typemessage || '').toLowerCase();
        if (iType === 'log') continue;
        const iTxt = getInteractionRawText(item);
        if (!iTxt) continue;
        const isBotUser = String(item.usertype || '').toUpperCase() === 'BOT' || Number(item.userid) === 2;
        if (iType === 'text' && (!isBotUser || /submotivo\s*:/i.test(iTxt) || /sot\s*[:#-]/i.test(iTxt))) {
          combined += '\n' + iTxt;
        }
      }
    }

    return combined;
  }

  // Limpia inmediatamente en el DOM el badge rojo de mensajes no leídos y el temporizador rojo "Tiempo de espera de la persona"
  function clearWaitingTimerOnTicketDom(tNum) {
    try {
      if (!tNum) return;
      const cleanNum = String(tNum).trim();
      const allDivs = document.querySelectorAll('div, span');
      for (const el of allDivs) {
        if (el.textContent && el.textContent.trim() === cleanNum) {
          const card =
            el.closest('[class*="containerItemTicket"]') ||
            el.closest('[class*="itemSelected"]') ||
            el.closest('div[style*="cursor"]') ||
            el.parentElement?.parentElement?.parentElement;
          if (card) {
            // 1. Ocultar badge numérico rojo de nuevos mensajes (+9, 1, etc.)
            const badges = card.querySelectorAll('[class*="yo"], [class*="badge"], [style*="#b41a1a"]');
            badges.forEach((b) => { b.style.display = 'none'; });

            // 2. Ocultar chip rojo "Tiempo de espera de la persona" (#FB5F5F)
            const redTimers = card.querySelectorAll('[style*="#FB5F5F"], [style*="rgb(251, 95, 95)"]');
            redTimers.forEach((rt) => { rt.style.display = 'none'; });
            break;
          }
        }
      }
    } catch (e) {}
  }

  function sendMessageViaApi(messageText, explicitTicketMeta = null, isFirstReply = null, forceManual = false) {
    const ticketMeta = explicitTicketMeta || getActiveTicketMeta();
    if (!ticketMeta || !ticketMeta.conversationid || !ticketMeta.personid) {
      return Promise.resolve(false);
    }

    // Inferir isFirstReply si viene null: true si no estaba respondido o tiene mensajes pendientes
    const shouldMarkAnswered = isFirstReply !== null
      ? Boolean(isFirstReply)
      : Boolean(!ticketMeta.isAnswered || (ticketMeta.countnewmessages || 0) > 0 || !ticketMeta.lastreplyuser);

    const reqId = 'req_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingBridgeRequests.delete(reqId);
        resolve(null); // Estado desconocido: la API podria haber enviado pese al timeout.
      }, 9500);

      pendingBridgeRequests.set(reqId, (res) => {
        clearTimeout(timer);
        const ok = Boolean(res && res.ok);
        if (ok && ticketMeta.ticketnum) {
          clearWaitingTimerOnTicketDom(ticketMeta.ticketnum);
        }
        resolve(ok);
      });

      window.postMessage({
        source: 'SHYRLEY_CONTENT',
        action: 'SEND_API_REPLY',
        requestId: reqId,
        _nonce: getBridgeNonce(),
        payload: {
          ticketMeta,
          messageText,
          isFirstReply: shouldMarkAnswered,
          forceManual: Boolean(forceManual)
        }
      }, '*');
    });
  }

  function fetchConversationDetailsViaBridge(conversationid, personid, ticketnum = null) {
    if (!conversationid) return Promise.resolve({ ok: false, interactions: [], person: null });

    const reqId = 'fetch_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingBridgeRequests.delete(reqId);
        resolve({
          ok: false,
          interactions: apiInteractionsByConvId.get(Number(conversationid)) || [],
          person:
            (ticketnum ? apiPersonByTicketNum.get(String(ticketnum).trim()) : null) ||
            apiPersonByConvId.get(Number(conversationid)) ||
            null
        });
      }, 6500);

      pendingBridgeRequests.set(reqId, (res) => {
        clearTimeout(timer);
        if (res && Array.isArray(res.interactions) && res.interactions.length > 0) {
          apiInteractionsByConvId.set(Number(conversationid), res.interactions);
        }
        if (res && res.person) {
          const pTkt = String(res.person.ticketnum || res.person.variablecontext?.ticketnum || ticketnum || '').trim();
          if (pTkt) apiPersonByTicketNum.set(pTkt, res.person);
        }
        resolve({
          ok: Boolean(res && res.ok),
          interactions: res?.interactions || apiInteractionsByConvId.get(Number(conversationid)) || [],
          person: res?.person || (ticketnum ? (apiPersonByTicketNum.get(String(ticketnum).trim()) || null) : null)
        });
      });

      window.postMessage({
        source: 'SHYRLEY_CONTENT',
        action: 'FETCH_CONVERSATION_INTERACTIONS',
        requestId: reqId,
        _nonce: getBridgeNonce(),
        payload: { conversationid, personid, ticketnum }
      }, '*');
    });
  }

  function pollAssignedTicketsViaBridge() {
    const reqId = 'poll_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingBridgeRequests.delete(reqId);
        resolve(false);
      }, 3500);

      pendingBridgeRequests.set(reqId, (res) => {
        clearTimeout(timer);
        resolve(Boolean(res && res.ok));
      });

      window.postMessage({
        source: 'SHYRLEY_CONTENT',
        action: 'POLL_ASSIGNED_TICKETS',
        requestId: reqId,
        _nonce: getBridgeNonce(),
        payload: {}
      }, '*');
    });
  }

  // ==========================================================================
  // BLOQUE 5: DELIMITADOR GEOMÉTRICO Y SELECTORES DEL DOM DE LA PLATAFORMA
  // ==========================================================================
  function isElementInOurOverlay(el) {
    if (!el) return false;
    const widget = document.getElementById('shyrley-copilot-container');
    const pill = document.getElementById('shyrley-disabled-pill');
    const toast = document.getElementById('sy-toast');
    if (widget && widget.contains(el)) return true;
    if (pill && pill.contains(el)) return true;
    if (toast && toast.contains(el)) return true;
    return false;
  }

  function getAsignadosColumnInfo() {
    const allEls = Array.from(document.querySelectorAll('div, span, a, button, li'));
    let asignadosEl = null;
    let assignedCount = 0;

    for (const el of allEls) {
      if (isElementInOurOverlay(el)) continue;
      if (el.offsetParent === null) continue;
      const txt = (el.innerText || '').trim();
      const match = txt.match(/^Asignados\s*\((\d+)\)$/i);
      if (match) {
        asignadosEl = el;
        assignedCount = parseInt(match[1], 10);
        break;
      }
    }

    if (!asignadosEl) {
      return null;
    }

    const tabRect = asignadosEl.getBoundingClientRect();

    let tabBar = asignadosEl.parentElement;
    let colLeft = Math.max(30, tabRect.left - 15);
    let colRight = Math.max(tabRect.right + 140, 240);
    let tabBarBottom = tabRect.bottom;

    for (let i = 0; i < 6; i++) {
      if (!tabBar || tabBar === document.body) break;
      const r = tabBar.getBoundingClientRect();
      const t = (tabBar.innerText || '');
      if (t.includes('Pausados') && r.width >= 140 && r.width <= 450) {
        colLeft = r.left;
        colRight = r.right;
        if (r.height < 80) {
          tabBarBottom = r.bottom;
        }
        break;
      }
      tabBar = tabBar.parentElement;
    }

    let leftColumnContainer = asignadosEl.parentElement;
    for (let i = 0; i < 7; i++) {
      if (!leftColumnContainer || leftColumnContainer === document.body) break;
      const r = leftColumnContainer.getBoundingClientRect();
      if (r.height > 260 && r.width >= 140 && r.width <= 460) {
        colLeft = r.left;
        colRight = r.right;
        break;
      }
      leftColumnContainer = leftColumnContainer.parentElement;
    }

    return {
      asignadosEl,
      assignedCount,
      colLeft,
      colRight,
      tabBarBottom,
      leftColumnContainer: leftColumnContainer || document.body
    };
  }

  function getChatColumnBounds() {
    let minLeft = 140;
    let maxRight = window.innerWidth;

    const asigInfo = getAsignadosColumnInfo();
    if (asigInfo) {
      minLeft = Math.max(120, asigInfo.colRight - 5);
    }

    const allEls = Array.from(document.querySelectorAll('div, span, a, button'));
    for (const el of allEls) {
      if (isElementInOurOverlay(el)) continue;
      const txt = (el.innerText || '').trim();
      if (txt === 'Vincular' || txt === 'Información' || txt === 'Variables') {
        const r = el.getBoundingClientRect();
        if (r.left > window.innerWidth * 0.45) {
          let panel = el.parentElement;
          for (let i = 0; i < 6; i++) {
            if (!panel || panel === document.body) break;
            const pr = panel.getBoundingClientRect();
            if (pr.height > 250 && pr.left > minLeft + 150) {
              maxRight = Math.min(maxRight, pr.left + 10);
              break;
            }
            panel = panel.parentElement;
          }
        }
      }
    }

    return { minLeft, maxRight };
  }

  function findChatMessagesScrollContainer() {
    const { minLeft, maxRight } = getChatColumnBounds();
    const allDivs = Array.from(document.querySelectorAll('div'));

    let bestCandidate = null;
    let maxScore = 0;

    for (const div of allDivs) {
      if (isElementInOurOverlay(div)) continue;
      if (div.offsetParent === null) continue;

      const rect = div.getBoundingClientRect();
      if (rect.left < minLeft - 30 || rect.right > maxRight + 40) continue;
      if (div.clientHeight < 140 || div.clientWidth < 160) continue;

      const style = window.getComputedStyle(div);
      const overflowY = style.overflowY;
      const isScrollable = (overflowY === 'auto' || overflowY === 'scroll');

      const text = (div.innerText || '').toLowerCase();
      const hasChatIndicators =
        text.includes('mensaje entregado') ||
        text.includes('submotivo:') ||
        text.includes('hola, soy el') ||
        text.includes('hola técnico') ||
        text.includes('asignado a holding') ||
        div.querySelectorAll('img, video').length > 0;

      if (hasChatIndicators && isScrollable) {
        const score = div.clientHeight * (div.scrollHeight > div.clientHeight ? 3 : 1);
        if (score > maxScore) {
          maxScore = score;
          bestCandidate = div;
        }
      }
    }

    return bestCandidate;
  }

  // Recolectar datos completos del ticket por API sin mover el scroll de la pantalla
  async function scrollChatAndCollectFullData(explicitTicketNum = null) {
    const meta = getActiveTicketMeta(explicitTicketNum);
    if (meta && meta.conversationid) {
      await fetchConversationDetailsViaBridge(meta.conversationid, meta.personid);
    }

    const scrollContainer = findChatMessagesScrollContainer();
    let collectedText = getApiCollectedTextForTicket(explicitTicketNum) || '';

    if (scrollContainer && (!explicitTicketNum || explicitTicketNum === getCurrentTicketNumber())) {
      collectedText += '\n' + (scrollContainer.innerText || '');
    }

    const detected = scanScreenForSubmotivo(collectedText, explicitTicketNum);
    const contextStats = await analyzeFullTicketContext(detected, collectedText, explicitTicketNum);

    return { detected, contextStats };
  }

  // Esperar hasta 3.5 segundos a que carguen los mensajes y la caja de texto cuando recién se abre un ticket
  async function waitForTicketContentToLoad(maxWaitMs = 3500) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      if (isConversationBlockedByHSM()) return true;
      const hasSubmotivo = !!scanScreenForSubmotivo();
      const hasInput = !!findChatInput();
      if (hasSubmotivo && hasInput) return true;
      await sleep(250);
    }
    return false;
  }

  // ==========================================================================
  // BLOQUE 6: ANÁLISIS DE IMÁGENES EN CANVAS (TOA VS EQUIPO/CINTILLO)
  // ==========================================================================
  function getChatAttachmentImages() {
    const { minLeft, maxRight } = getChatColumnBounds();
    const allImgs = Array.from(document.querySelectorAll('img'));

    return allImgs.filter(img => {
      if (isElementInOurOverlay(img)) return false;
      if (img.offsetParent === null) return false;
      const rect = img.getBoundingClientRect();
      if (rect.left < minLeft - 20 || rect.left > maxRight - 30) return false;
      if (rect.width < 95 || rect.height < 95) return false;
      const src = (img.src || '').toLowerCase();
      if (!src || src.includes('avatar') || src.includes('emoji') || src.includes('logo') || src.includes('profile')) return false;
      return true;
    });
  }

  async function waitForChatImagesToLoad(imgs, maxWaitMs = 1500) {
    const pending = imgs.filter(img => !img.complete || img.naturalWidth === 0);
    if (pending.length === 0) return;

    await Promise.race([
      Promise.all(
        pending.map(img => new Promise(res => {
          img.addEventListener('load', res, { once: true });
          img.addEventListener('error', res, { once: true });
        }))
      ),
      sleep(maxWaitMs)
    ]);
  }

  function hasVideoInChat() {
    const { minLeft, maxRight } = getChatColumnBounds();
    const videos = Array.from(
      document.querySelectorAll('video, a[href*=".mp4"], a[href*=".mov"], a[href*=".3gp"], [class*="video-player"], [class*="video_message"]')
    ).filter(el => {
      if (isElementInOurOverlay(el)) return false;
      if (el.offsetParent === null) return false;
      const r = el.getBoundingClientRect();
      return r.left >= minLeft - 20 && r.left <= maxRight;
    });
    return videos.length > 0;
  }

  function analyzePixelsFromImageSource(imgSource) {
    const SIZE = 120;
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(imgSource, 0, 0, SIZE, SIZE);

    const imgData = ctx.getImageData(0, 0, SIZE, SIZE).data;
    let flatStrictCount = 0;
    let totalPairs = 0;
    let uiBgCount = 0;
    let darkUiCount = 0;
    const totalPixels = SIZE * SIZE;

    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const idx = (y * SIZE + x) * 4;
        const r = imgData[idx];
        const g = imgData[idx + 1];
        const b = imgData[idx + 2];

        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const sat = maxC - minC;

        if (sat <= 14 && minC > 130) {
          uiBgCount++;
        } else if (sat <= 12 && maxC < 45) {
          darkUiCount++;
        }

        if (x < SIZE - 1) {
          const idxNext = (y * SIZE + (x + 1)) * 4;
          const r2 = imgData[idxNext];
          const g2 = imgData[idxNext + 1];
          const b2 = imgData[idxNext + 2];
          const diff = Math.abs(r - r2) + Math.abs(g - g2) + Math.abs(b - b2);
          if (diff <= 3) {
            flatStrictCount++;
          }
          totalPairs++;
        }
      }
    }

    const flatStrictRatio = flatStrictCount / totalPairs;
    const uiBgRatio = uiBgCount / totalPixels;
    const darkUiRatio = darkUiCount / totalPixels;

    const isAppScreenshot =
      (flatStrictRatio >= 0.55 && uiBgRatio >= 0.25) ||
      uiBgRatio >= 0.45 ||
      (flatStrictRatio >= 0.68 && (uiBgRatio + darkUiRatio) >= 0.40);

    return {
      type: isAppScreenshot ? 'app_screenshot' : 'equipment_photo',
      flatStrictRatio,
      uiBgRatio
    };
  }

  function classifyImageUrlInMemory(src) {
    return new Promise((resolve) => {
      if (!src) {
        resolve({ type: 'unknown' });
        return;
      }
      if (imageClassificationCache.has(src)) {
        resolve(imageClassificationCache.get(src));
        return;
      }

      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        resolve(val);
      };

      const timeoutId = setTimeout(() => {
        finish({ type: 'equipment_photo' });
      }, 2200);

      const fallbackDirectImgLoad = () => {
        try {
          const directImg = new Image();
          directImg.onload = () => {
            try {
              const res = analyzePixelsFromImageSource(directImg);
              imageClassificationCache.set(src, res);
              finish(res);
            } catch (corsErr) {
              const w = directImg.naturalWidth || 1;
              const h = directImg.naturalHeight || 1;
              const isVerticalPhoneScreen = (h / w) >= 1.55;
              const res = { type: isVerticalPhoneScreen ? 'app_screenshot' : 'equipment_photo' };
              imageClassificationCache.set(src, res);
              finish(res);
            }
          };
          directImg.onerror = () => finish({ type: 'equipment_photo' });
          directImg.src = src;
        } catch (e) {
          finish({ type: 'equipment_photo' });
        }
      };

      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        try {
          chrome.runtime.sendMessage({ action: "fetchImageAsDataUrl", url: src }, (response) => {
            if (chrome.runtime.lastError || !response || !response.ok || !response.dataUrl) {
              fallbackDirectImgLoad();
              return;
            }
            const tempImg = new Image();
            tempImg.onload = () => {
              try {
                const res = analyzePixelsFromImageSource(tempImg);
                imageClassificationCache.set(src, res);
                finish(res);
              } catch (e) {
                fallbackDirectImgLoad();
              }
            };
            tempImg.onerror = () => fallbackDirectImgLoad();
            tempImg.src = response.dataUrl;
          });
        } catch (err) {
          fallbackDirectImgLoad();
        }
      } else {
        fallbackDirectImgLoad();
      }
    });
  }

  function classifySingleImageElement(imgEl) {
    return new Promise((resolve) => {
      const src = imgEl.src;
      if (!src) {
        resolve({ type: 'unknown' });
        return;
      }

      if (imageClassificationCache.has(src)) {
        resolve(imageClassificationCache.get(src));
        return;
      }

      try {
        if (imgEl.complete && imgEl.naturalWidth > 0) {
          const res = analyzePixelsFromImageSource(imgEl);
          imageClassificationCache.set(src, res);
          resolve(res);
          return;
        }
      } catch (corsErr) {}

      classifyImageUrlInMemory(src).then((res) => {
        if (res && res.type !== 'unknown') {
          resolve(res);
        } else {
          const w = imgEl.naturalWidth || imgEl.clientWidth || 1;
          const h = imgEl.naturalHeight || imgEl.clientHeight || 1;
          const isVerticalPhoneScreen = (h / w) >= 1.55;
          resolve({ type: isVerticalPhoneScreen ? 'app_screenshot' : 'equipment_photo' });
        }
      });
    });
  }

  function getCentralChatOnlyText(extraCollectedText = '', explicitTicketNum = null, forceApiOnly = false) {
    const apiText = getApiCollectedTextForTicket(explicitTicketNum);
    const baseText = (extraCollectedText || '') + (apiText ? '\n' + apiText : '');

    if (forceApiOnly) {
      return baseText;
    }

    const visibleDomTkt = getVisibleDomHeaderTicketNumber();
    if (explicitTicketNum && visibleDomTkt && String(explicitTicketNum).trim() !== String(visibleDomTkt).trim()) {
      return baseText;
    }
    if (explicitTicketNum && !visibleDomTkt) {
      return baseText;
    }

    const scrollContainer = findChatMessagesScrollContainer();
    if (scrollContainer) {
      return baseText + '\n' + (scrollContainer.innerText || '');
    }

    const { minLeft, maxRight } = getChatColumnBounds();
    const nodes = Array.from(document.querySelectorAll('div, p, span'));
    let chatText = baseText;

    for (const node of nodes) {
      if (isElementInOurOverlay(node)) continue;
      if (node.offsetParent === null) continue;
      if (node.children.length > 4) continue;
      const r = node.getBoundingClientRect();
      if (r.left >= minLeft && r.right <= maxRight && r.top > 95 && r.bottom < window.innerHeight - 40) {
        const t = (node.innerText || '').trim();
        if (t) chatText += '\n' + t;
      }
    }

    return chatText;
  }

  function analyzeTechnicianExtraText(detected, extraCollectedText = '', explicitTicketNum = null, forceApiOnly = false) {
    const rawChatText = getCentralChatOnlyText(extraCollectedText, explicitTicketNum, forceApiOnly);

    let cleaned = rawChatText
      .replace(/Hola,\s*soy\s*el\s*t[eé]cnico[\s\S]*?Submotivo\s*:\s*[^\r\n]+/gi, ' ')
      .replace(/Te estamos contactando con un asesor especializado[^\r\n]*/gi, ' ')
      .replace(/ASIGNADO A HOLDING[^\r\n]*/gi, ' ')
      .replace(/REASIGNADO DE HOLDING[^\r\n]*/gi, ' ')
      .replace(/MENSAJE ENTREGADO[^\r\n]*/gi, ' ')
      .replace(/Esta conversaci[oó]n se encuentra bloqueada[^\r\n]*/gi, ' ')
      .replace(/Ticket\s*:\s*\d+/gi, ' ')
      .replace(/Hola T[eé]cnico,\s*Procederemos con la atenci[oó]n\.?/gi, ' ')
      .replace(/enviar error de toa/gi, ' ')
      .replace(/enviar captura de reenvio desde su toa/gi, ' ')
      .replace(/enviar captura de imagen de fat\/tap y cintillos/gi, ' ')
      .replace(/enviar captura de imagen de fat\/tap/gi, ' ')
      .replace(/enviar cintillos/gi, ' ')
      .replace(/enviar imagen del repetidor/gi, ' ')
      .replace(/enviar motivo de sot de manto/gi, ' ')
      .replace(/enviar evidencias porfavor/gi, ' ')
      .replace(/un momento/gi, ' ')
      .replace(/se revisa/gi, ' ')
      .replace(/\b\d{1,2}:\d{2}\b/g, ' ');

    const sotStr = detected?.sot ? String(detected.sot) : '';
    const ticketStr = detected?.ticketNum ? String(detected.ticketNum) : '';

    const numberMatches = cleaned.match(/\b\d{6,9}\b/g) || [];
    const uniqueCintillos = new Set(
      numberMatches.filter(num => {
        if (num === sotStr || num === ticketStr) return false;
        if (num.length === 9 && num.startsWith('9')) return false;
        return true;
      })
    );

    const hasCintillosNumbers = uniqueCintillos.size >= 1;

    const textWithoutNumbers = cleaned
      .replace(/\b\d+\b/g, ' ')
      .replace(/\b(hola|buenas|tardes|dias|noches|buen|dia|por|favor|apoyo|gracias|estimado|asesor|con|la|el|de|en|su|para|activacion|consulta|cintillos|reenvio|mesh|manto|pext|text)\b/gi, ' ')
      .replace(/[^\wáéíóúñÁÉÍÓÚÑ]+/g, ' ')
      .trim();  

    const hasExplanationText = textWithoutNumbers.length >= 8;

    return {
      hasCintillosNumbers,
      cintilloCount: uniqueCintillos.size,
      hasExplanationText
    };
  }

  async function analyzeFullTicketContext(detected, extraCollectedText = '', explicitTicketNum = null, explicitInteractions = null, forceApiOnly = false) {
    const tNum = explicitTicketNum || detected?.ticketNum || getCurrentTicketNumber();
    const visibleDomTkt = getVisibleDomHeaderTicketNumber();
    const isCurrentlyOpenOnScreen =
      !forceApiOnly && (!explicitTicketNum || (visibleDomTkt && String(explicitTicketNum).trim() === String(visibleDomTkt).trim()));

    let appScreenshots = 0;
    let equipmentPhotos = 0;
    let hasVideo = false;
    const processedUrls = new Set();

    // 1. Analizar imágenes y videos desde el JSON de la API (UFN_CONVERSATION_SEL_INTERACTION) del ticket actual
    const meta = getActiveTicketMeta(tNum);
    const convId = meta?.conversationid || 0;
    const rawInteractions = Array.isArray(explicitInteractions) && explicitInteractions.length > 0
      ? explicitInteractions
      : (convId && apiInteractionsByConvId.has(Number(convId)) ? (apiInteractionsByConvId.get(Number(convId)) || []) : []);
    const currentInteractions = getCurrentTicketInteractionsSlice(rawInteractions);

    for (const item of currentInteractions) {
      if (!item || item.usertype === 'ASESOR' || item.usertype === 'BOT' || item.interactiontype === 'LOG') continue;
      const iType = String(item.interactiontype || '').toLowerCase();
      const iText = String(item.interactiontext || '').trim();

      if (iType.includes('video') || /\.(mp4|mov|3gp|avi|webm)(\?|$)/i.test(iText)) {
        hasVideo = true;
        continue;
      }

      const isImgInteraction =
        iType.includes('image') ||
        iType.includes('photo') ||
        iType.includes('img') ||
        /\.(jpg|jpeg|png|webp|gif)(\?|$)/i.test(iText) ||
        (iType !== 'text' && /^https?:\/\//i.test(iText));

      if (isImgInteraction) {
        const urlMatch = iText.match(/https?:\/\/[^\s"'<>]+/i);
        if (urlMatch && urlMatch[0]) {
          const imgUrl = urlMatch[0];
          processedUrls.add(imgUrl);
          const cls = await classifyImageUrlInMemory(imgUrl);
          if (cls.type === 'app_screenshot') {
            appScreenshots++;
          } else {
            equipmentPhotos++;
          }
        } else {
          equipmentPhotos++;
        }
      }
    }

    // 2. Solo si el ticket está literalmente abierto en la pantalla actual, complementar con las imágenes visibles
    if (isCurrentlyOpenOnScreen) {
      const imgs = getChatAttachmentImages();
      await waitForChatImagesToLoad(imgs, 1200);
      for (const img of imgs) {
        if (img.src && processedUrls.has(img.src)) continue;
        const result = await classifySingleImageElement(img);
        if (result.type === 'app_screenshot') {
          appScreenshots++;
        } else {
          equipmentPhotos++;
        }
      }
      if (hasVideoInChat()) {
        hasVideo = true;
      }
    }

    const totalImages = appScreenshots + equipmentPhotos;
    const extraTextStats = analyzeTechnicianExtraText(detected, extraCollectedText, tNum, forceApiOnly);

    return {
      totalImages,
      hasAnyImage: totalImages > 0,
      appScreenshots,
      equipmentPhotos,
      hasAppScreenshot: appScreenshots > 0,
      hasVideo,
      hasCintillosNumbers: extraTextStats.hasCintillosNumbers,
      cintilloCount: extraTextStats.cintilloCount,
      hasExplanationText: extraTextStats.hasExplanationText
    };
  }

  // ==========================================================================
  // BLOQUE 7: REGLAS DE DECISIÓN DEL 2° MENSAJE SEGÚN SUBMOTIVO Y EVIDENCIAS
  // ==========================================================================
  function capitalizeFirstLetter(str) {
    const s = String(str || '').trim();
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  }

  function resolveSecondMessage(rule, stats) {
    if (!rule) return null;
    if (!stats) return capitalizeFirstLetter(rule.defaultQuestion);

    switch (rule.id) {
      case "activaciones":
        return stats.hasAppScreenshot ? "Un momento" : "Enviar error de toa";

      case "reenvio":
        return stats.hasAppScreenshot ? "Un momento" : "Enviar captura de reenvio desde su toa";

      case "mesh":
        return stats.hasAnyImage ? "Un momento" : "Enviar imagen del repetidor";

      case "cintillos":
        if (stats.hasCintillosNumbers && !stats.hasAnyImage) {
          return "Enviar captura de imagen de Fat/Tap";
        }
        if (!stats.hasCintillosNumbers && stats.hasAnyImage) {
          return "Enviar cintillos";
        }
        if (stats.hasCintillosNumbers && stats.hasAnyImage) {
          return "Un momento";
        }
        return "Enviar captura de imagen de Fat/Tap y cintillos";

      case "manto":
        if (stats.hasVideo || stats.hasAnyImage || stats.hasExplanationText) {
          return "Se revisa";
        }
        return "Enviar motivo de sot de manto";

      case "pext":
        if (stats.hasAnyImage || stats.hasVideo) {
          return "Se revisa";
        }
        return "Enviar evidencias porfavor";

      default:
        return capitalizeFirstLetter(rule.defaultQuestion);
    }
  }

  function buildContextSummaryHtml(rule, stats) {
    if (!rule || !stats) return '';

    switch (rule.id) {
      case "activaciones":
      case "reenvio":
        if (stats.hasAppScreenshot) {
          return `<div class="sy-ctx-note ok">Captura App TOA detectada${stats.equipmentPhotos > 0 ? ` (${stats.equipmentPhotos} foto de equipo ignorada)` : ''} ➔ <b>"Un momento"</b></div>`;
        }
        if (stats.equipmentPhotos > 0) {
          return `<div class="sy-ctx-note warn">Solo foto de equipo (${stats.equipmentPhotos}) sin captura App TOA ➔ Pedirá captura</div>`;
        }
        return `<div class="sy-ctx-note info">Sin captura de App TOA ➔ Pedirá captura</div>`;

      case "mesh":
        if (stats.hasAnyImage) {
          return `<div class="sy-ctx-note ok">Imagen de repetidor detectada (${stats.totalImages}) ➔ <b>"Un momento"</b></div>`;
        }
        return `<div class="sy-ctx-note info">Sin imagen de repetidor ➔ <b>"Enviar imagen del repetidor"</b></div>`;

      case "cintillos":
        if (stats.hasCintillosNumbers && !stats.hasAnyImage) {
          return `<div class="sy-ctx-note warn">Cintillos detectados (${stats.cintilloCount} núm.) pero falta foto ➔ <b>"Enviar captura de imagen de Fat/Tap"</b></div>`;
        }
        if (!stats.hasCintillosNumbers && stats.hasAnyImage) {
          return `<div class="sy-ctx-note warn">Foto detectada pero faltan números ➔ <b>"Enviar cintillos"</b></div>`;
        }
        if (stats.hasCintillosNumbers && stats.hasAnyImage) {
          return `<div class="sy-ctx-note ok">Foto + Cintillos (${stats.cintilloCount}) completos ➔ <b>"Un momento"</b></div>`;
        }
        return `<div class="sy-ctx-note info">Sin foto ni cintillos ➔ <b>"Enviar captura de imagen de Fat/Tap y cintillos"</b></div>`;

      case "manto":
        if (stats.hasVideo || stats.hasAnyImage || stats.hasExplanationText) {
          return `<div class="sy-ctx-note ok">Evidencia/motivo detectado en chat ➔ <b>"Se revisa"</b></div>`;
        }
        return `<div class="sy-ctx-note info">Sin video, imagen ni explicación ➔ <b>"Enviar motivo de sot de manto"</b></div>`;

      case "pext":
        if (stats.hasAnyImage || stats.hasVideo) {
          return `<div class="sy-ctx-note ok">Imágenes de evidencia detectadas (${stats.totalImages}) ➔ <b>"Se revisa"</b></div>`;
        }
        return `<div class="sy-ctx-note info">Sin imágenes de evidencia ➔ <b>"Enviar evidencias porfavor"</b></div>`;

      default:
        return '';
    }
  }

  // ==========================================================================
  // BLOQUE 8: MANIPULACIÓN DEL INPUT Y ENVÍO DE MENSAJES (DOM & API)
  // ==========================================================================
  function isConversationBlockedByHSM() {
    const bodyText = normalizeText(document.body.innerText || '');
    return bodyText.includes("esta conversacion se encuentra bloqueada hasta que el cliente responda");
  }

  function isAnyTicketCurrentlyOpenInCenter() {
    if (getCurrentTicketNumber()) return true;
    if (findChatInput()) return true;
    if (isConversationBlockedByHSM()) return true;
    return false;
  }

  function findChatInput() {
    const textareas = Array.from(document.querySelectorAll('textarea'));
    for (const ta of textareas) {
      if (isElementInOurOverlay(ta)) continue;
      if (ta.offsetParent !== null && !ta.disabled && !ta.readOnly) {
        return { element: ta, type: 'textarea' };
      }
    }

    const editables = Array.from(document.querySelectorAll('[contenteditable="true"]'));
    for (const ed of editables) {
      if (isElementInOurOverlay(ed)) continue;
      if (ed.offsetParent !== null) {
        return { element: ed, type: 'contenteditable' };
      }
    }

    const inputs = Array.from(document.querySelectorAll('input[type="text"], input:not([type])'));
    for (const inp of inputs) {
      if (isElementInOurOverlay(inp)) continue;
      if (inp.offsetParent === null || inp.disabled || inp.readOnly) continue;
      const placeholder = (inp.placeholder || '').toLowerCase();
      if (
        placeholder.includes('mensaje') ||
        placeholder.includes('escribe') ||
        placeholder.includes('chat') ||
        placeholder.includes('responder') ||
        placeholder.includes('texto')
      ) {
        return { element: inp, type: 'input' };
      }
    }

    // Fallback: cualquier input de texto visible en la parte inferior central del chat
    const { minLeft, maxRight } = getChatColumnBounds();
    for (const inp of inputs) {
      if (isElementInOurOverlay(inp)) continue;
      if (inp.offsetParent === null || inp.disabled || inp.readOnly) continue;
      const r = inp.getBoundingClientRect();
      if (r.left >= minLeft - 20 && r.right <= maxRight + 20 && r.top > window.innerHeight * 0.65) {
        return { element: inp, type: 'input' };
      }
    }

    return null;
  }

  // Espera hasta 3 segundos a que la caja de texto esté lista y habilitada
  async function waitForChatInputReady(maxWaitMs = 3000) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      if (isConversationBlockedByHSM()) return null;
      const target = findChatInput();
      if (target && target.element) return target;
      await sleep(150);
    }
    return findChatInput();
  }

  function findSendButtonNearInput(inputElement) {
    if (!inputElement) return null;

    let footerContainer = inputElement.parentElement;
    for (let level = 0; level < 5; level++) {
      if (!footerContainer || footerContainer === document.body) break;
      const candidates = Array.from(
        footerContainer.querySelectorAll('button, [role="button"], a, i[class*="send"], i[class*="paper-plane"], span[class*="send"], mat-icon, svg')
      ).filter(el => {
        if (isElementInOurOverlay(el)) return false;
        if (el.offsetParent === null || el.disabled) return false;
        return true;
      });

      for (const el of candidates) {
        const clickable = el.closest('button, [role="button"], a') || el;
        if (clickable.disabled) continue;
        const descriptor = (
          (clickable.getAttribute('aria-label') || '') + ' ' +
          (clickable.getAttribute('title') || '') + ' ' +
          (clickable.getAttribute('mattooltip') || '') + ' ' +
          (clickable.className || '') + ' ' +
          (clickable.innerText || '') + ' ' +
          (clickable.innerHTML || '')
        ).toLowerCase();

        if (
          descriptor.includes('send') ||
          descriptor.includes('enviar') ||
          descriptor.includes('paper-plane') ||
          descriptor.includes('fa-paper-plane') ||
          descriptor.includes('mdi-send') ||
          clickable.getAttribute('type') === 'submit'
        ) {
          return clickable;
        }
      }

      // Nunca pulsar un boton cualquiera por cercania: podria ser cerrar, adjuntar u otra accion.

      footerContainer = footerContainer.parentElement;
    }

    return null;
  }

  // Escribir texto en la caja de texto activando todos los listeners de Angular / React / Vue
  function setInputValue(target, text) {
    if (!target || !target.element) return false;
    const { element, type } = target;

    // 1. Hacer clic y enfocar la caja de texto primero
    simulateRealClick(element);
    element.focus();

    if (type === 'textarea' || type === 'input') {
      const proto = type === 'textarea' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const valueSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;

      if (valueSetter) {
        valueSetter.call(element, text);
      } else {
        element.value = text;
      }

      element.dispatchEvent(new Event('focus', { bubbles: true }));
      element.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: text }));
      element.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: text }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      // Disparar keyup de una letra normal para que Angular habilite el botón Enviar si depende de (keyup)
      element.dispatchEvent(new KeyboardEvent('keyup', { key: 'a', code: 'KeyA', keyCode: 65, bubbles: true }));
    } else if (type === 'contenteditable') {
      element.focus();
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, text);
      element.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: text }));
      element.dispatchEvent(new KeyboardEvent('keyup', { key: 'a', code: 'KeyA', keyCode: 65, bubbles: true }));
    }

    return true;
  }

  function getInputCurrentText(target) {
    if (!target || !target.element) return '';
    if (target.type === 'textarea' || target.type === 'input') {
      return (target.element.value || '').trim();
    }
    return (target.element.innerText || '').trim();
  }

  function simulateRealClick(el) {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const clientX = rect.left + rect.width / 2;
    const clientY = rect.top + rect.height / 2;

    const eventInit = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX,
      clientY,
      button: 0,
      buttons: 1
    };

    try {
      el.dispatchEvent(new PointerEvent('pointerdown', eventInit));
      el.dispatchEvent(new MouseEvent('mousedown', eventInit));
      el.dispatchEvent(new PointerEvent('pointerup', eventInit));
      el.dispatchEvent(new MouseEvent('mouseup', eventInit));
    } catch (e) {}
    el.click();
  }

  function simulateEnterKey(el) {
    if (!el) return;
    el.focus();
    const keyOpts = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      charCode: 13,
      bubbles: true,
      cancelable: true
    };
    el.dispatchEvent(new KeyboardEvent('keydown', keyOpts));
    el.dispatchEvent(new KeyboardEvent('keypress', keyOpts));
    el.dispatchEvent(new KeyboardEvent('keyup', keyOpts));

    // NO invocar requestSubmit(): Laraigo puede enviar con Enter y se duplicaria el envio.
  }

  // Enviar mensaje priorizando la API directa (/api/ticket/reply) para no tocar la caja de texto ni interrumpir al usuario
  async function pasteAndSendSingleMessage(text, callback, forceManual = false) {
    const norm = normalizeText(text);
    const isGreeting = norm.includes('hola tecnico') || norm.includes('procederemos');
    const currentTkt = getCurrentTicketNumber();
    const meta = getActiveTicketMeta(currentTkt);
    const cId = meta?.conversationid || reduxSelectedConvId || null;

    // Protección férrea contra typing en DOM de mensajes ya enviados
    if (!forceManual) {
      if (isGreeting && (doesCurrentChatAlreadyHaveGreeting() || wasTicketAlreadyGreeted(null, currentTkt, cId))) {
        if (callback) callback(true);
        return true;
      }
      if (!isGreeting && wasTicketAlreadyAnsweredInStorage(null, currentTkt, null, cId).answered) {
        if (callback) callback(true);
        return true;
      }
    }

    // 1. Intentar primero envío 100% silencioso por API (sin tocar el input ni el foco del usuario)
    const apiSentFirst = await sendMessageViaApi(text, null, null, forceManual);
    if (apiSentFirst === null) {
      showToast('No se confirmó el envío; revisa el chat antes de reintentar', 'warning');
      if (callback) callback(false);
      return false; // No hacer segundo intento DOM cuando el resultado API es incierto.
    }
    if (apiSentFirst) {
      clearWaitingTimerOnTicketDom(getCurrentTicketNumber());
      if (callback) callback(true);
      return true;
    }

    // 2. Respaldo por DOM: verificar que el asesor no cambió de conversación.
    const originalTicket = currentTkt ? String(currentTkt).trim() : '';
    const originalConversation = cId ? Number(cId) : 0;
    const sameChat = () => {
      const selectedTicket = String(getCurrentTicketNumber() || '').trim();
      const selectedConv = Number(getActiveTicketMeta(selectedTicket)?.conversationid || reduxSelectedConvId || 0);
      return (!originalTicket || originalTicket === selectedTicket) &&
        (!originalConversation || !selectedConv || originalConversation === selectedConv);
    };
    if (!sameChat()) return false;
    const initialTarget = await waitForChatInputReady(2800);
    if (!sameChat()) return false;
    if (!initialTarget) {
      showToast("No se encontró la caja de chat habilitada", "warning");
      if (callback) callback(false);
      return false;
    }

    for (let attempt = 1; attempt <= 2; attempt++) {
      if (!sameChat()) return false;
      const target = findChatInput() || initialTarget;
      if (!target || !target.element) break;

      const currentVal = getInputCurrentText(target);
      if (attempt === 1 || currentVal.length === 0) {
        setInputValue(target, text);
      } else {
        target.element.focus();
        target.element.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: text }));
        target.element.dispatchEvent(new Event('change', { bubbles: true }));
      }

      await sleep(180);
      if (!sameChat()) return false;

      // 1. Intentar envío por tecla Enter y dar margen suficiente para que React limpie el input
      simulateEnterKey(target.element);
      await sleep(480);

      if (getInputCurrentText(target).length === 0) {
        if (callback) callback(true);
        return true;
      }

      // 2. Si el texto sigue en la caja, hacer clic en el botón Enviar junto al input (sin mezclar con API para no duplicar)
      const sendBtn = sameChat() ? findSendButtonNearInput(target.element) : null;
      if (sendBtn) {
        simulateRealClick(sendBtn);
        await sleep(500);
        if (getInputCurrentText(target).length === 0) {
          if (callback) callback(true);
          return true;
        }
      }

      await sleep(250);
    }

    // Comprobación final
    const finalTarget = findChatInput() || initialTarget;
    const sentOk = finalTarget ? getInputCurrentText(finalTarget).length === 0 : false;
    if (callback) callback(sentOk);
    return sentOk;
  }

  // ==============================================================
  // ENVÍO INTELIGENTE EN 2 PASOS:
  // 1° INMEDIATO (0s): Manda SÍ O SÍ "Hola Técnico, Procederemos con la atención"
  // 2° ESPERA 5 SEGUNDOS: Da tiempo a que lleguen las fotos/cintillos/mensajes del técnico
  // 3° RE-ANALIZA EL CHAT COMPLETO y envía la 2° respuesta exacta
  // ==============================================================
  async function safeSendTwoStepSmartReply(ruleOrQuestion, detectedContext = null, force = false, onComplete = null, silentAuto = false) {
    if (isDisabledInThisTab) return false;

    if (isSendingLock) {
      if (!silentAuto) showToast("Envío o espera de 5s en curso...", "warning");
      if (onComplete) onComplete(false);
      return false;
    }

    if (isConversationBlockedByHSM()) {
      if (!silentAuto) showToast("Conversación bloqueada por HSM", "warning");
      if (onComplete) onComplete(false);
      return false;
    }

    const initialDetected = detectedContext || scanScreenForSubmotivo();
    const initialSot = initialDetected?.sot || null;
    const initialTicketNum = initialDetected?.ticketNum || getCurrentTicketNumber();
    const initialSig = initialDetected?.signature || null;
    const cleanInitTkt = initialTicketNum ? String(initialTicketNum).trim() : null;
    const activeMeta = getActiveTicketMeta(initialTicketNum);
    const activeConvId = activeMeta?.conversationid || reduxSelectedConvId || lastOpenedConvId || null;

    // Evitar colisión si el motor de 2° plano ya está procesando este ticket o conversación
    if (
      (cleanInitTkt && backgroundTicketsInProgress.has(cleanInitTkt)) ||
      (activeConvId && backgroundConvsInProgress.has(Number(activeConvId)))
    ) {
      if (onComplete) onComplete(false);
      return false;
    }

    const target = await waitForChatInputReady(2500);
    if (!target && !activeMeta) {
      if (!silentAuto) showToast("Abre un chat habilitado primero", "warning");
      if (onComplete) onComplete(false);
      return false;
    }

    if (!force) {
      if (doesCurrentChatAlreadyHaveSecondQuestion()) {
        if (!silentAuto) {
          askAgentConfirmation(
            `Este chat ya tiene la respuesta enviada en pantalla. ¿Seguro que deseas volver a enviar?`,
            () => safeSendTwoStepSmartReply(ruleOrQuestion, initialDetected, true, onComplete)
          );
        }
        return false;
      }

      const storageCheck = wasTicketAlreadyAnsweredInStorage(initialSot, initialTicketNum, initialSig, activeConvId);
      if (storageCheck.answered) {
        if (!silentAuto) {
          askAgentConfirmation(
            `Filtro Anti-Duplicado: ${storageCheck.reason} ¿Deseas enviarlo de todas formas?`,
            () => safeSendTwoStepSmartReply(ruleOrQuestion, initialDetected, true, onComplete)
          );
        }
        return false;
      }
    }

    isSendingLock = true;
    if (cleanInitTkt) backgroundTicketsInProgress.add(cleanInitTkt);
    if (activeConvId) backgroundConvsInProgress.add(Number(activeConvId));
    const releaseLocks = () => {
      isSendingLock = false;
      if (cleanInitTkt) backgroundTicketsInProgress.delete(cleanInitTkt);
      if (activeConvId) backgroundConvsInProgress.delete(Number(activeConvId));
    };

    const badge = document.getElementById('sy-scanner-status');

    if (activeConvId && !apiInteractionsByConvId.has(Number(activeConvId))) {
      await fetchConversationDetailsViaBridge(activeConvId, activeMeta?.personid, initialTicketNum);
    }
    const cachedIntsBeforeStep1 = activeConvId ? (apiInteractionsByConvId.get(Number(activeConvId)) || []) : [];

    const greetingAlreadyPresent =
      doesCurrentChatAlreadyHaveGreeting() ||
      wasTicketAlreadyGreeted(initialSot, initialTicketNum, activeConvId) ||
      doesInteractionsListHaveGreeting(cachedIntsBeforeStep1) ||
      doesInteractionsListAlreadyContainMessage(cachedIntsBeforeStep1, INITIAL_CONTACT_TEXT) ||
      doesDomChatContainMessage(INITIAL_CONTACT_TEXT);

    // PASO 1: Enviar el saludo DE INMEDIATO (0s) SOLO si aún no fue enviado en este ticket
    if (!greetingAlreadyPresent) {
      showToast(`1/2 Enviando saludo inmediato...`, "info");
      if (badge) badge.innerText = ` Enviando saludo inmediato...`;

      const step1Success = await pasteAndSendSingleMessage(INITIAL_CONTACT_TEXT, null, false);

      if (!step1Success) {
        showToast("No se pudo confirmar el envío del saludo, reintentará...", "warning");
        releaseLocks();
        if (onComplete) onComplete(false);
        return false;
      }
      markTicketAsGreeted(initialSot, initialTicketNum, activeConvId);
    } else {
      markTicketAsGreeted(initialSot, initialTicketNum, activeConvId);
      showToast(`Saludo ya enviado previamente. Evaluando 2° mensaje...`, "info");
    }

    // PASO 2: Esperar 5 segundos (si recién se envió el saludo)
    const totalSeconds = greetingAlreadyPresent ? 1 : Math.round(FOLLOW_UP_INTERVAL_MS / 1000);
    for (let remaining = totalSeconds; remaining >= 1; remaining--) {
      if (isDisabledInThisTab) {
        releaseLocks();
        if (onComplete) onComplete(false);
        return false;
      }
      if (badge) {
        badge.innerText = `Esperando ${remaining}s para recibir mensajes/fotos del técnico...`;
      }
      showToast(`Esperando mensajes del técnico (${remaining}s)...`, "info");

      if (remaining === 1) {
        await scrollChatAndCollectFullData();
      } else {
        await sleep(1000);
      }
    }

    const currentTicketAfterWait = getCurrentTicketNumber();
    if (initialTicketNum && currentTicketAfterWait && initialTicketNum !== currentTicketAfterWait) {
      showToast("Se cambió de chat durante la espera; cancelando 2° envío", "warning");
      releaseLocks();
      if (onComplete) onComplete(false);
      return false;
    }

    const freshDetected = scanScreenForSubmotivo() || initialDetected;
    const freshStats = await analyzeFullTicketContext(freshDetected);
    updateDetectedPreview(freshDetected, freshStats);

    const activeRule = typeof ruleOrQuestion === 'object' ? ruleOrQuestion : freshDetected?.rule;
    const secondMessageText = typeof ruleOrQuestion === 'string'
      ? ruleOrQuestion
      : resolveSecondMessage(activeRule, freshStats);

    if (!secondMessageText) {
      releaseLocks();
      if (onComplete) onComplete(false);
      return false;
    }

    const finalSot = freshDetected?.sot || initialSot;
    const finalTicket = freshDetected?.ticketNum || initialTicketNum;
    const finalSig = freshDetected?.signature || initialSig;
    const cachedIntsBeforeStep2 = activeConvId ? (apiInteractionsByConvId.get(Number(activeConvId)) || []) : [];

    // Verificar antes de enviar que el 2° mensaje no haya sido enviado ya en la conversación
    if (
      !force &&
      (doesCurrentChatAlreadyHaveSecondQuestion() ||
        doesInteractionsListHaveSecondQuestion(cachedIntsBeforeStep2) ||
        doesInteractionsListAlreadyContainMessage(cachedIntsBeforeStep2, secondMessageText) ||
        doesDomChatContainMessage(secondMessageText))
    ) {
      markTicketAsAnswered(finalSot, finalTicket, finalSig, activeConvId);
      releaseLocks();
      if (onComplete) onComplete(true);
      return true;
    }

    if (badge) {
      badge.innerText = `2/2 Enviando: "${secondMessageText}"`;
    }
    showToast(`2/2 Enviando: "${secondMessageText}"`, "info");

    const step2Success = await pasteAndSendSingleMessage(secondMessageText, null, Boolean(force));
    if (step2Success) {
      markTicketAsAnswered(finalSot, finalTicket, finalSig, activeConvId);
      showToast(`Atención completada${finalSot ? ' (SOT ' + finalSot + ')' : ''}`, "success");
    } else {
      showToast(`El 2° mensaje quedó en caja; verifica el envío`, "warning");
    }

    setTimeout(() => {
      releaseLocks();
      if (onComplete) onComplete(step2Success);
    }, 1200);

    return step2Success;
  }

  // ==========================================================================
  // BLOQUE 9: EXTRACCIÓN DE METADATOS ("Submotivo:", SOT, TICKET)
  // ==========================================================================
  function getVisibleDomHeaderTicketNumber() {
    if (reduxSelectedTicketNum) {
      return reduxSelectedTicketNum;
    }
    const bounds = typeof getChatColumnBounds === 'function' ? getChatColumnBounds() : null;
    const minLeft = bounds ? bounds.minLeft - 20 : 350;

    // Buscar el número de ticket únicamente dentro del panel central/chat, nunca en la barra lateral izquierda
    const candidates = document.querySelectorAll('[class*="header"], [class*="Header"], [class*="chat"], [class*="ticket"], h1, h2, h3, h4, h5, h6, span, p, div');
    for (const el of candidates) {
      if (isElementInOurOverlay(el)) continue;
      if (el.offsetParent === null) continue;
      const r = el.getBoundingClientRect();
      if (r.left < minLeft || r.top > 260) continue;
      const txt = (el.innerText || '').trim();
      const m = txt.match(/\bTicket\s*:?\s*(\d{5,12})\b/i);
      if (m) return m[1].trim();
    }

    if (lastOpenedTicketNum) return lastOpenedTicketNum;
    return null;
  }

  function getCurrentTicketNumber() {
    if (reduxSelectedTicketNum) return reduxSelectedTicketNum;
    const domTkt = getVisibleDomHeaderTicketNumber();
    if (domTkt) return domTkt;
    if (lastOpenedTicketNum && (findChatInput() || isConversationBlockedByHSM())) {
      return lastOpenedTicketNum;
    }
    return null;
  }

  function extractSubmotivoFromText(rawText, explicitTicketNum = null) {
    if (!rawText) return null;

    const allSubmotivoMatches = [...rawText.matchAll(/submotivo\s*:\s*([^\r\n]+)/gi)];
    if (allSubmotivoMatches.length === 0) return null;

    const lastMatch = allSubmotivoMatches[allSubmotivoMatches.length - 1];
    const rawSubmotivoValue = (lastMatch[1] || '').trim();
    const normalizedValue = normalizeText(rawSubmotivoValue);

    const sotMatches = [...rawText.matchAll(/SOT\s*[:#-]?\s*(\d{5,12})/gi)];
    const sotNumber = sotMatches.length > 0 ? sotMatches[sotMatches.length - 1][1] : null;

    const ticketNum = explicitTicketNum || getCurrentTicketNumber();

    const techMatch = rawText.match(/t[eé]cnico\s+([A-ZÁÉÍÓÚÑ\s]{5,50}?)\s+del\s+departamento/i);
    const techName = techMatch ? techMatch[1].trim() : null;

    const signature = `${ticketNum || 'NOTKT'}_${sotNumber || 'NOSOT'}_${normalizedValue}`;

    const uniqueSubmotivos = new Set(allSubmotivoMatches.map(m => normalizeText(m[1])));
    const hasMultipleDifferentSubmotivos = uniqueSubmotivos.size > 1;

    if (!normalizedValue || normalizedValue === 'null' || normalizedValue === 'ninguno') {
      return {
        rule: null,
        rawSubmotivo: rawSubmotivoValue || 'null (vacío)',
        sot: sotNumber,
        ticketNum,
        techName,
        signature,
        casuistica: `El campo Submotivo vino vacío o "null"${sotNumber ? ' en la SOT ' + sotNumber : ''}.`
      };
    }

    let matchedRules = [];
    for (const rule of SERVICE_REASON_RULES) {
      if (rule.keywords.some(kw => normalizedValue.includes(normalizeText(kw)))) {
        matchedRules.push(rule);
      }
    }

    if (hasMultipleDifferentSubmotivos) {
      return {
        rule: matchedRules[0] || null,
        rawSubmotivo: rawSubmotivoValue,
        sot: sotNumber,
        ticketNum,
        techName,
        signature,
        casuistica: `El técnico envió ${uniqueSubmotivos.size} plantillas con submotivos distintos (${Array.from(uniqueSubmotivos).join(' / ')}). Confirma cuál responder.`
      };
    }

    if (matchedRules.length === 0) {
      return {
        rule: null,
        rawSubmotivo: rawSubmotivoValue,
        sot: sotNumber,
        ticketNum,
        techName,
        signature,
        casuistica: `Submotivo no reconocido en las 6 reglas: "${rawSubmotivoValue}".`
      };
    }

    return {
      rule: matchedRules[0],
      rawSubmotivo: rawSubmotivoValue,
      sot: sotNumber,
      ticketNum,
      techName,
      signature,
      casuistica: null
    };
  }

  function scanScreenForSubmotivo(extraCollectedText = '', explicitTicketNum = null, forceApiOnly = false) {
    const apiText = getApiCollectedTextForTicket(explicitTicketNum);
    let combinedChatText = (apiText ? apiText + '\n' : '') + (extraCollectedText || '');

    // Solo inspeccionamos el DOM si NO estamos en modo API puro y el ticket coincide con el encabezado visible
    const visibleDomTkt = getVisibleDomHeaderTicketNumber();
    const shouldInspectDom =
      !forceApiOnly &&
      (!explicitTicketNum || (visibleDomTkt && String(explicitTicketNum).trim() === String(visibleDomTkt).trim()));

    if (shouldInspectDom) {
      const { minLeft, maxRight } = getChatColumnBounds();
      const candidateNodes = document.querySelectorAll(
        '[class*="message"], [class*="bubble"], [class*="chat"], p, div, span'
      );

      for (const node of candidateNodes) {
        if (isElementInOurOverlay(node)) continue;
        if (node.offsetParent === null) continue;
        const r = node.getBoundingClientRect();
        if (r.left < minLeft - 30 || r.left > maxRight) continue;
        const text = node.innerText || '';
        if (/submotivo\s*:/i.test(text)) {
          combinedChatText += '\n' + text;
        }
      }
    }

    if (combinedChatText) {
      return extractSubmotivoFromText(combinedChatText, explicitTicketNum);
    }

    return null;
  }

  // ==========================================
  // COMPROBAR SI EL CHAT YA TIENE SALUDO O 2° RESPUESTA
  // ==========================================
  function getCentralChatBubbleNodes() {
    const { minLeft, maxRight } = getChatColumnBounds();
    const candidates = Array.from(document.querySelectorAll(
      '[class*="message"], [class*="bubble"], [class*="chat-item"], div[class*="msg"], p, span'
    ));

    const filtered = candidates.filter(el => {
      if (isElementInOurOverlay(el)) return false;
      if (el.offsetParent === null) return false;
      if (el.children.length > 5) return false;
      const r = el.getBoundingClientRect();
      return r.left >= minLeft - 20 && r.right <= maxRight + 20 && r.top > 90;
    });

    // Cortar solo desde la última burbuja con "Submotivo:" hacia abajo (evita leer tickets antiguos del mismo técnico)
    let lastSubIdx = -1;
    for (let i = filtered.length - 1; i >= 0; i--) {
      const txt = filtered[i].innerText || '';
      if (/submotivo\s*:/i.test(txt)) {
        lastSubIdx = i;
        break;
      }
    }
    return lastSubIdx >= 0 ? filtered.slice(lastSubIdx) : filtered;
  }

  function doesInteractionsListAlreadyContainMessage(interactions, targetText) {
    if (!targetText || !Array.isArray(interactions) || interactions.length === 0) return false;
    const normTarget = normalizeText(targetText).replace(/\b\d{1,2}:\d{2}\b/g, '').trim();
    if (!normTarget) return false;

    const currentSlice = getCurrentTicketInteractionsSlice(interactions);

    for (const item of currentSlice) {
      if (!item || String(item.interactiontype || '').toUpperCase() === 'LOG') continue;
      const rawTxt = getInteractionRawText(item);
      const normItem = normalizeText(rawTxt).replace(/\b\d{1,2}:\d{2}\b/g, '').trim();
      if (!normItem) continue;
      if (normItem === normTarget || normItem.includes(normTarget)) {
        if (normTarget.length <= 15) {
          if (isHumanAdvisorInteraction(item)) return true;
        } else {
          return true;
        }
      }
    }
    return false;
  }

  function doesDomChatContainMessage(targetText) {
    if (!targetText) return false;
    const normTarget = normalizeText(targetText).replace(/\b\d{1,2}:\d{2}\b/g, '').trim();
    if (!normTarget) return false;
    const bubbles = getCentralChatBubbleNodes();
    for (const msg of bubbles) {
      const normBubble = normalizeText(msg.innerText || '').replace(/\b\d{1,2}:\d{2}\b/g, '').trim();
      if (normBubble && (normBubble === normTarget || normBubble.includes(normTarget))) {
        return true;
      }
    }
    return false;
  }

  function doesInteractionsListHaveGreeting(interactions) {
    if (!Array.isArray(interactions) || interactions.length === 0) return false;
    const currentSlice = getCurrentTicketInteractionsSlice(interactions);

    for (const item of currentSlice) {
      if (!item || String(item.interactiontype || '').toUpperCase() === 'LOG') continue;
      const iText = normalizeText(getInteractionRawText(item));
      if (
        iText.includes("hola tecnico") ||
        iText.includes("procederemos con la atencion") ||
        (iText.includes("hola") && iText.includes("procederemos"))
      ) {
        return true;
      }
    }
    return false;
  }

  function doesInteractionsListHaveSecondQuestion(interactions) {
    if (!Array.isArray(interactions) || interactions.length === 0) return false;
    const currentSlice = getCurrentTicketInteractionsSlice(interactions);
    const secondStepPhrases = [
      "enviar error de toa",
      "enviar captura de reenvio desde su toa",
      "enviar captura de imagen de fat/tap y cintillos",
      "enviar captura de imagen de fat/tap",
      "enviar cintillos",
      "enviar imagen del repetidor",
      "enviar motivo de sot de manto",
      "enviar evidencias porfavor",
      "enviar repetidor a activar",
      "cual es el motivo de la sot de manto",
      "enviar evidencias y motivo de la derivacion"
    ];

    for (const item of currentSlice) {
      if (!item || String(item.interactiontype || '').toUpperCase() === 'LOG') continue;
      const text = normalizeText(getInteractionRawText(item));
      if (secondStepPhrases.some(phrase => text.includes(phrase))) {
        return true;
      }
    }

    let hasAdvisorGreeting = false;
    let hasAdvisorClosingReply = false;

    for (const item of currentSlice) {
      if (!item || String(item.interactiontype || '').toUpperCase() === 'LOG') continue;
      if (!isHumanAdvisorInteraction(item)) continue;
      const rawTxt = getInteractionRawText(item).trim();
      if (!rawTxt || /^https?:\/\//i.test(rawTxt)) continue;

      const text = normalizeText(rawTxt);
      const textNoTime = text.replace(/\b\d{1,2}:\d{2}\b/g, '').trim();

      if (secondStepPhrases.some(phrase => text.includes(phrase))) {
        return true;
      }
      if (text.includes("hola tecnico") || text.includes("procederemos con la atencion")) {
        hasAdvisorGreeting = true;
      }
      if (textNoTime === "un momento" || textNoTime === "se revisa") {
        hasAdvisorClosingReply = true;
      }
    }

    return hasAdvisorGreeting && hasAdvisorClosingReply;
  }

  function doesCurrentChatAlreadyHaveGreeting() {
    const currentTkt = getCurrentTicketNumber();
    const meta = getActiveTicketMeta(currentTkt);
    const convId = meta?.conversationid || lastOpenedConvId || null;

    if (wasTicketAlreadyGreeted(null, currentTkt, convId)) {
      return true;
    }

    if (convId && apiInteractionsByConvId.has(Number(convId))) {
      const interactions = apiInteractionsByConvId.get(Number(convId)) || [];
      if (doesInteractionsListHaveGreeting(interactions)) {
        markTicketAsGreeted(null, currentTkt, convId);
        return true;
      }
    }

    const bubbles = getCentralChatBubbleNodes();
    for (const msg of bubbles) {
      const text = normalizeText(msg.innerText || '');
      if (text.includes("hola tecnico") || text.includes("procederemos con la atencion")) {
        markTicketAsGreeted(null, currentTkt, convId);
        return true;
      }
    }
    return false;
  }

  function doesCurrentChatAlreadyHaveSecondQuestion() {
    const currentTkt = getCurrentTicketNumber();
    const meta = getActiveTicketMeta(currentTkt);
    if (meta && meta.conversationid && apiInteractionsByConvId.has(Number(meta.conversationid))) {
      const interactions = apiInteractionsByConvId.get(Number(meta.conversationid)) || [];
      if (doesInteractionsListHaveSecondQuestion(interactions)) {
        return true;
      }
    }

    const bubbles = getCentralChatBubbleNodes();

    const secondStepPhrases = [
      "enviar error de toa",
      "enviar captura de reenvio desde su toa",
      "enviar captura de imagen de fat/tap y cintillos",
      "enviar captura de imagen de fat/tap",
      "enviar cintillos",
      "enviar imagen del repetidor",
      "enviar motivo de sot de manto",
      "enviar evidencias porfavor",
      "enviar repetidor a activar",
      "cual es el motivo de la sot de manto",
      "enviar evidencias y motivo de la derivacion"
    ];

    let hasGreeting = false;
    let hasShortClosingReply = false;

    for (const msg of bubbles) {
      const text = normalizeText(msg.innerText || '');
      if (secondStepPhrases.some(phrase => text.includes(phrase))) {
        return true;
      }
      if (text.includes("hola tecnico, procederemos con la atencion") || text.includes("procederemos con la atencion")) {
        hasGreeting = true;
      }
      const textNoTime = text.replace(/\b\d{1,2}:\d{2}\b/g, '').trim();
      if (textNoTime === "un momento" || textNoTime === "se revisa") {
        hasShortClosingReply = true;
      }
    }

    return hasGreeting && hasShortClosingReply;
  }

  // ==========================================
  // SISTEMA DE PREGUNTA / CONFIRMACIÓN EN CASUÍSTICAS
  // ==========================================
  function askAgentConfirmation(questionText, onConfirm, onSkip = null) {
    isPausedForQuestion = true;
    const modal = document.getElementById('sy-casuistica-modal');
    const msgEl = document.getElementById('sy-casuistica-text');
    const btnConfirm = document.getElementById('sy-casuistica-confirm');
    const btnCancel = document.getElementById('sy-casuistica-cancel');

    if (!modal || !msgEl) return;

    msgEl.innerText = questionText;
    modal.style.display = 'block';

    if (onConfirm) {
      btnConfirm.style.display = 'inline-block';
      btnConfirm.onclick = () => {
        modal.style.display = 'none';
        isPausedForQuestion = false;
        onConfirm();
      };
    } else {
      btnConfirm.style.display = 'none';
    }

    btnCancel.onclick = () => {
      modal.style.display = 'none';
      isPausedForQuestion = false;
      if (onSkip) onSkip();
    };
  }

  // ==============================================================
  // DETECCIÓN Y APERTURA AUTOMÁTICA DE TICKETS EN "Asignados(N)"
  // ==============================================================
  function getInboxTicketElements() {
    const asigInfo = getAsignadosColumnInfo();

    if (asigInfo) {
      const { colLeft, colRight, tabBarBottom, leftColumnContainer } = asigInfo;

      const allLeftEls = Array.from(leftColumnContainer.querySelectorAll('div, li, a, mat-list-item')).filter(el => {
        if (isElementInOurOverlay(el)) return false;
        if (el.offsetParent === null) return false;
        const r = el.getBoundingClientRect();

        if (r.top < tabBarBottom - 3) return false;
        if (r.top > window.innerHeight - 35) return false;
        if (r.left < colLeft - 12 || r.left > colRight - 40) return false;
        if (r.right > colRight + 25) return false;

        if (r.width < 90) return false;
        if (r.height < 38 || r.height > 155) return false;

        const text = (el.innerText || '').trim();
        if (text.length < 2 || text.length > 350) return false;

        return true;
      });

      if (allLeftEls.length > 0) {
        const pointerEls = allLeftEls.filter(el => {
          try {
            return window.getComputedStyle(el).cursor === 'pointer';
          } catch (e) {
            return false;
          }
        });

        const basePool = pointerEls.length > 0 ? pointerEls : allLeftEls;

        const innerCards = basePool.filter(el => {
          const rA = el.getBoundingClientRect();
          const hasTightInnerCard = basePool.some(other => {
            if (other === el || !el.contains(other)) return false;
            const rB = other.getBoundingClientRect();
            return Math.abs(rA.height - rB.height) < 18 && rB.width > rA.width * 0.7;
          });
          return !hasTightInnerCard;
        });

        const sortedByTop = (innerCards.length > 0 ? innerCards : basePool).sort(
          (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top
        );

        const distinctRows = [];
        for (const item of sortedByTop) {
          const r = item.getBoundingClientRect();
          const centerY = r.top + r.height / 2;
          const alreadyHasRowAtThisY = distinctRows.some(existing => {
            const er = existing.getBoundingClientRect();
            const eCenterY = er.top + er.height / 2;
            return Math.abs(centerY - eCenterY) < 36;
          });
          if (!alreadyHasRowAtThisY) {
            distinctRows.push(item);
          }
        }

        if (distinctRows.length > 0) {
          return distinctRows;
        }
      }
    }

    const candidateSelectors = [
      'div[class*="conversation-item"]',
      'div[class*="chat-item"]',
      'div[class*="ticket-item"]',
      'div[class*="inbox-item"]',
      'div[class*="user-item"]',
      'li[class*="conversation"]',
      'li[class*="chat"]',
      'div[role="listitem"]',
      'div[class*="item_chat"]',
      'div[class*="itemChat"]'
    ];

    for (const sel of candidateSelectors) {
      const list = Array.from(document.querySelectorAll(sel)).filter(
        el => !isElementInOurOverlay(el) && el.offsetParent !== null
      );
      if (list.length > 0) {
        return list;
      }
    }

    return [];
  }

  // ==========================================================================
  // BLOQUE 10: FLUJO DE ATENCIÓN EN 2° PLANO POR API (SALUDO 0s + 5s)
  // Permite atender tickets en segundo plano sin cambiar de chat ni scrollear
  // ==========================================================================
  async function processTicketInBackgroundViaApi(ticketMeta) {
    if (!ticketMeta || !ticketMeta.conversationid || !ticketMeta.ticketnum || isDisabledInThisTab || isAutoreplyActive()) return false;

    const tNum = String(ticketMeta.ticketnum).trim();
    const convId = Number(ticketMeta.conversationid);
    if (!tNum || !convId) return false;

    if (backgroundTicketsInProgress.has(tNum) || backgroundConvsInProgress.has(convId)) return false;
    if (wasTicketAlreadyAnsweredInStorage(null, tNum, null, convId).answered) return false;

    backgroundTicketsInProgress.add(tNum);
    backgroundConvsInProgress.add(convId);
    const badge = document.getElementById('sy-scanner-status');

    const buildDirectApiText = (fetchRes) => {
      let txt = '';
      const latestMeta = apiTicketsByTicketNum.get(tNum) || ticketMeta;
      if (latestMeta && latestMeta.lastmessage && /submotivo\s*:/i.test(String(latestMeta.lastmessage))) {
        txt += '\n' + String(latestMeta.lastmessage);
      }
      const p =
        fetchRes?.person ||
        apiPersonByTicketNum.get(tNum) ||
        apiPersonByConvId.get(convId) ||
        null;
      if (p) {
        txt += extractTextFromPersonContext(p, tNum, convId);
      }
      if (Array.isArray(fetchRes?.interactions) && fetchRes.interactions.length > 0) {
        const currentSlice = getCurrentTicketInteractionsSlice(fetchRes.interactions);
        for (const item of currentSlice) {
          if (!item) continue;
          const iType = String(item.interactiontype || item.typemessage || '').toLowerCase();
          if (iType === 'log') continue;
          const iTxt = getInteractionRawText(item);
          if (!iTxt) continue;
          const isBotUser = String(item.usertype || '').toUpperCase() === 'BOT' || Number(item.userid) === 2;
          if (iType === 'text' && (!isBotUser || /submotivo\s*:/i.test(iTxt) || /sot\s*[:#-]/i.test(iTxt))) {
            txt += '\n' + iTxt;
          }
        }
      }
      return txt;
    };

    try {
      // Notificar en Windows al instante sin necesidad de entrar al ticket (1 sola vez por ticket)
      notifyNewTicketOnce(tNum, ticketMeta.displayname || '');

      // 1. Verificación rápida preliminar en metadatos y estado del ticket
      // IMPORTANTE: No usar ticketMeta.isAnswered ni ticketMeta.lastreplyuser porque en la plataforma
      // el Bot (userid=2, usertype='agent') los llena antes de transferir el ticket al asesor.
      const normLastMsg = normalizeText(ticketMeta.lastmessage || '');
      const hasGreetingInLastMsg =
        normLastMsg.includes('hola tecnico') ||
        normLastMsg.includes('procederemos con la atencion');

      let alreadyGreeted =
        wasTicketAlreadyGreeted(null, tNum, convId) ||
        hasGreetingInLastMsg;

      // 2. Consultar historial e información del ticket en 2° plano vía API (/api/main/multi)
      let initFetch = await fetchConversationDetailsViaBridge(convId, ticketMeta.personid, tNum);
      for (
        let histRetry = 0;
        histRetry < 2 && (!Array.isArray(initFetch?.interactions) || initFetch.interactions.length === 0);
        histRetry++
      ) {
        await sleep(500);
        initFetch = await fetchConversationDetailsViaBridge(convId, ticketMeta.personid, tNum);
      }

      if (
        doesInteractionsListHaveGreeting(initFetch?.interactions) ||
        doesInteractionsListAlreadyContainMessage(initFetch?.interactions, INITIAL_CONTACT_TEXT) ||
        (getVisibleDomHeaderTicketNumber() === tNum && (doesCurrentChatAlreadyHaveGreeting() || doesDomChatContainMessage(INITIAL_CONTACT_TEXT)))
      ) {
        alreadyGreeted = true;
        markTicketAsGreeted(null, tNum, convId);
      }

      // Si ya tiene tanto el saludo como la segunda respuesta en el historial del ticket actual:
      if (
        alreadyGreeted &&
        (doesInteractionsListHaveSecondQuestion(initFetch?.interactions) ||
          (getVisibleDomHeaderTicketNumber() === tNum && doesCurrentChatAlreadyHaveSecondQuestion()))
      ) {
        const dInit = scanScreenForSubmotivo(buildDirectApiText(initFetch), tNum, true);
        markTicketAsAnswered(dInit?.sot || null, tNum, dInit?.signature || null, convId);
        markTicketAsGreeted(null, tNum, convId);
        if (badge) {
          badge.innerText = `Ticket #${tNum}: Ya atendido previamente (reasignado)`;
        }
        return true;
      }

      const dPre = scanScreenForSubmotivo(buildDirectApiText(initFetch), tNum, true);
      if (dPre && dPre.sot) {
        if (wasTicketAlreadyGreeted(dPre.sot, tNum, convId)) {
          alreadyGreeted = true;
          markTicketAsGreeted(dPre.sot, tNum, convId);
        }
        if (alreadyGreeted && wasTicketAlreadyAnsweredInStorage(dPre.sot, tNum, dPre.signature, convId).answered) {
          return true;
        }
      }
      if (dPre && skippedTickets.has(dPre.signature)) {
        return false;
      }

      // 3. PRIMORDIAL: Enviar 1° Saludo ("Hola Técnico, Procederemos con la atención") SÍ O SÍ primero
      let greetedNow = false;
      if (!alreadyGreeted) {
        if (badge) {
          badge.innerText = `[2° Plano] Ticket #${tNum}: Enviando 1° Saludo...`;
        }
        const freshestMeta1 = apiTicketsByTicketNum.get(tNum) || ticketMeta;
        let sent1 = await sendMessageViaApi(INITIAL_CONTACT_TEXT, freshestMeta1, true);
        if (!sent1) {
          await sleep(600);
          sent1 = await sendMessageViaApi(INITIAL_CONTACT_TEXT, apiTicketsByTicketNum.get(tNum) || ticketMeta, true);
        }
        if (!sent1 && getVisibleDomHeaderTicketNumber() === tNum) {
          sent1 = await pasteAndSendSingleMessage(INITIAL_CONTACT_TEXT, null, false);
        }
        if (sent1) {
          clearWaitingTimerOnTicketDom(tNum);
          markTicketAsGreeted(dPre?.sot || null, tNum, convId);
          greetedTimestampByTicket.set(tNum, Date.now());
          greetedNow = true;
          showToast(`Ticket #${tNum}: 1° Saludo enviado en 2° plano (esperando 5s...)`, "info");
        } else {
          return false;
        }
      } else {
        markTicketAsGreeted(dPre?.sot || null, tNum, convId);
      }

      // PASO 2 (5s): Esperar los 5 segundos desde el envío del saludo
      let waitMs = FOLLOW_UP_INTERVAL_MS;
      if (!greetedNow) {
        const greetedAt = greetedTimestampByTicket.get(tNum);
        if (greetedAt) {
          waitMs = Math.max(600, FOLLOW_UP_INTERVAL_MS - (Date.now() - greetedAt));
        } else {
          waitMs = 1200;
        }
      }

      if (badge) {
        badge.innerText = `Ticket #${tNum}: Esperando ${Math.ceil(waitMs / 1000)}s por fotos/cintillos...`;
      }
      await sleep(waitMs);

      if (isDisabledInThisTab || !isScanningQueue) return false;

      // PASO 3: Re-consultar mensajes/adjuntos del ticket vía API tras los 5 segundos (con hasta 3 reintentos automáticos)
      let secondFetch = await fetchConversationDetailsViaBridge(convId, ticketMeta.personid, tNum);
      if (
        doesInteractionsListHaveSecondQuestion(secondFetch.interactions) ||
        (getVisibleDomHeaderTicketNumber() === tNum && doesCurrentChatAlreadyHaveSecondQuestion())
      ) {
        const dDone = scanScreenForSubmotivo(buildDirectApiText(secondFetch), tNum, true);
        markTicketAsAnswered(dDone?.sot || null, tNum, dDone?.signature || null, convId);
        return true;
      }

      let detected = scanScreenForSubmotivo(buildDirectApiText(secondFetch), tNum, true) || dPre;
      for (let retry = 0; retry < 3 && (!detected || !detected.rule); retry++) {
        await sleep(1200);
        if (isDisabledInThisTab || !isScanningQueue) return false;
        secondFetch = await fetchConversationDetailsViaBridge(convId, ticketMeta.personid, tNum);
        const isVisibleOnScreen = getVisibleDomHeaderTicketNumber() === tNum;
        detected = scanScreenForSubmotivo(buildDirectApiText(secondFetch), tNum, !isVisibleOnScreen) || dPre;
      }

      if (!detected || !detected.rule) {
        if (badge) {
          badge.innerText = `Ticket #${tNum}: Sin Submotivo reconocido (${detected?.rawSubmotivo || 'reintentando...'})`;
        }
        return false;
      }

      markTicketAsGreeted(detected.sot, tNum, convId);

      if (wasTicketAlreadyAnsweredInStorage(detected.sot, tNum, detected.signature, convId).answered) {
        return true;
      }

      // Analizar fotos (TOA vs equipo), videos, cintillos y texto directamente desde la API del ticket actual
      const isTicketVisibleInCenter = getVisibleDomHeaderTicketNumber() === tNum;
      const finalStats = await analyzeFullTicketContext(
        detected,
        buildDirectApiText(secondFetch),
        tNum,
        secondFetch.interactions,
        !isTicketVisibleInCenter
      );
      const secondMessageText = resolveSecondMessage(detected.rule, finalStats);
      if (!secondMessageText) return false;

      // Verificar explícitamente que este mismo 2° mensaje no esté ya en el historial del ticket (ej. reasignado)
      if (
        doesInteractionsListHaveSecondQuestion(secondFetch.interactions) ||
        doesInteractionsListAlreadyContainMessage(secondFetch.interactions, secondMessageText) ||
        (isTicketVisibleInCenter && (doesCurrentChatAlreadyHaveSecondQuestion() || doesDomChatContainMessage(secondMessageText)))
      ) {
        markTicketAsAnswered(detected.sot, tNum, detected.signature, convId);
        if (badge) {
          badge.innerText = `Ticket #${tNum}: Respuesta "${secondMessageText}" ya presente (sin repetir)`;
        }
        return true;
      }

      if (badge) {
        badge.innerText = `Ticket #${tNum}: Enviando 2° "${secondMessageText}"...`;
      }

      // Enviar 2° mensaje 100% por API en 2° plano (page-bridge garantiza idempotencia por convId)
      const latestMeta = apiTicketsByTicketNum.get(tNum) || ticketMeta;
      let sent2 = await sendMessageViaApi(secondMessageText, latestMeta, true, false);
      if (!sent2) {
        await sleep(900);
        sent2 = await sendMessageViaApi(secondMessageText, latestMeta, true, false);
      }
      if (!sent2 && getVisibleDomHeaderTicketNumber() === tNum) {
        sent2 = await pasteAndSendSingleMessage(secondMessageText, null, false);
      }

      if (sent2) {
        clearWaitingTimerOnTicketDom(tNum);
        markTicketAsAnswered(detected.sot, tNum, detected.signature, convId);
        if (badge) {
          badge.innerText = `Ticket #${tNum} (${detected.rule.name}): "${secondMessageText}" enviado sin cambiar de chat`;
        }
        showToast(`Ticket #${tNum}: "${secondMessageText}" enviado en 2° plano`, "success");
        return true;
      }

      return false;
    } finally {
      backgroundTicketsInProgress.delete(tNum);
      backgroundConvsInProgress.delete(convId);
    }
  }

  function startInstantInboxArrivalWatcher() {
    if (inboxArrivalObserver) inboxArrivalObserver.disconnect();

    let arrivalDebounce = null;
    inboxArrivalObserver = new MutationObserver(() => {
      if (!isScanningQueue || isPausedForQuestion || isDisabledInThisTab) return;

      const asigInfo = getAsignadosColumnInfo();
      if (asigInfo && asigInfo.assignedCount > 0) {
        clearTimeout(arrivalDebounce);
        arrivalDebounce = setTimeout(() => {
          if (isScanningQueue && !isStepInProgress && !isDisabledInThisTab && !isAutoreplyActive()) {
            clearTimeout(scannerLoopTimeout);
            runNextScannerStep();
          }
        }, 300);
      }
    });

    inboxArrivalObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  // ==========================================================================
  // BLOQUE 11: ESCÁNER AUTOMÁTICO DE COLA Y OBSERVADORES DE BANDEJA
  // ==========================================================================
  function updateCubeStatusUI() {
    const cubeDot = document.getElementById('sy-cube-dot');
    if (cubeDot) {
      cubeDot.className = `sy-cube-dot ${isScanningQueue && !isDisabledInThisTab ? 'active' : 'paused'}`;
    }
  }

  function pauseScanner() {
    isScanningQueue = false;
    isPausedForQuestion = false;
    isStepInProgress = false;
    clearTimeout(scannerLoopTimeout);
    if (inboxArrivalObserver) inboxArrivalObserver.disconnect();
    const badge = document.getElementById('sy-scanner-status');
    if (badge) {
      badge.innerText = "En pausa";
    }
    updateCubeStatusUI();
  }

  function stopScannerIfRunning() {
    if (isScanningQueue) pauseScanner();
  }

  function preventDualAutoReply() {
    if (isScanningQueue && isAutoreplyActive()) {
      pauseScanner();
      const status = document.getElementById('sy-scanner-status');
      if (status) status.textContent = 'Pausado: Autoreply activo';
    }
  }
  // Vigila la aparición tardía de la otra extensión sin modificar su interfaz.
  const cohabitationObserver = new MutationObserver(preventDualAutoReply);
  if (document.documentElement) {
    cohabitationObserver.observe(document.documentElement, {childList:true, subtree:true});
  }


  function toggleScanner() {
    if (isDisabledInThisTab) return;
    if (!isScanningQueue && isAutoreplyActive()) {
      showToast('Autoreply está activo: pausa su automatización antes de iniciar el escáner de SHYRLEY.', 'warning');
      return;
    }
    isScanningQueue = !isScanningQueue;
    isPausedForQuestion = false;
    isStepInProgress = false;
    const badge = document.getElementById('sy-scanner-status');

    if (isScanningQueue) {
      if (badge) {
        badge.innerText = "Vigilando";
      }
      showToast("Vigilando", "info");
      updateCubeStatusUI();
      startInstantInboxArrivalWatcher();
      runNextScannerStep();
    } else {
      pauseScanner();
      showToast("Auto-Atención en pausa", "warning");
    }
  }

  async function runNextScannerStep() {
    if (!isScanningQueue || isPausedForQuestion || isDisabledInThisTab || isStepInProgress || isAutoreplyActive()) return;

    isStepInProgress = true;
    const badge = document.getElementById('sy-scanner-status');

    try {
      // 1. Consultar la lista actualizada de tickets en "Asignados" vía API en 2° plano (sin hacer clic en la UI)
      await pollAssignedTicketsViaBridge();

      // 2. Lanzar atención en 2° plano para todos los tickets ASIGNADO pendientes
      const pendingAssigned = [];
      for (const t of apiTicketsByTicketNum.values()) {
        if (!t || !t.ticketnum || t.status !== 'ASIGNADO') continue;
        const tNum = String(t.ticketnum).trim();
        const cId = Number(t.conversationid || 0);
        if (backgroundTicketsInProgress.has(tNum) || (cId && backgroundConvsInProgress.has(cId))) continue;

        if (wasTicketAlreadyAnsweredInStorage(null, tNum, null, t.conversationid).answered) continue;
        pendingAssigned.push(t);
      }

      if (pendingAssigned.length > 0) {
        for (const ticketMeta of pendingAssigned) {
          processTicketInBackgroundViaApi(ticketMeta);
        }
      } else if (isAnyTicketCurrentlyOpenInCenter() && !isSendingLock) {
        // Si el ticket actualmente abierto aún no fue atendido y no está en proceso en 2° plano
        const openTkt = getCurrentTicketNumber();
        const openMeta = getActiveTicketMeta(openTkt);
        if (openMeta && openMeta.conversationid && openMeta.ticketnum) {
          const openNum = String(openMeta.ticketnum).trim();
          const openConv = Number(openMeta.conversationid);
          const alreadyDoneForMode = wasTicketAlreadyAnsweredInStorage(null, openNum, null, openConv).answered;

          if (!alreadyDoneForMode && !backgroundTicketsInProgress.has(openNum) && !backgroundConvsInProgress.has(openConv)) {
            processTicketInBackgroundViaApi(openMeta);
          }
        }
      } else if (badge && backgroundTicketsInProgress.size === 0) {
        badge.innerText = "Vigilando";
      }
    } finally {
      isStepInProgress = false;
      if (isScanningQueue && !isDisabledInThisTab) {
        scannerLoopTimeout = setTimeout(runNextScannerStep, 2200);
      }
    }
  }

  async function processCurrentOpenTicket(onDone) {
    if (isDisabledInThisTab) {
      if (onDone) onDone();
      return;
    }
    const openTkt = getCurrentTicketNumber();
    const openMeta = getActiveTicketMeta(openTkt);
    if (openMeta && openMeta.conversationid) {
      await processTicketInBackgroundViaApi(openMeta);
      if (onDone) onDone();
      return;
    }
    if (onDone) onDone();
  }

  function updateDetectedPreview(detected, contextStats = null) {
    if (isDisabledInThisTab) return;
    const previewEl = document.getElementById('sy-live-detected');
    if (!previewEl) return;

    document.querySelectorAll('.sy-submotivo-btn').forEach(b => b.classList.remove('highlighted'));

    if (isConversationBlockedByHSM()) {
      previewEl.innerHTML = `
        <div class="sy-detected-box unknown">
           <b>Bloqueado por HSM</b>
        </div>
      `;
      return;
    }

    const alreadyInDom = doesCurrentChatAlreadyHaveSecondQuestion();
    const alreadyInStorage = detected ? wasTicketAlreadyAnsweredInStorage(detected.sot, detected.ticketNum, detected.signature).answered : false;
    const isAlreadyAttended = alreadyInDom || alreadyInStorage;

    if (detected && isAlreadyAttended) {
      previewEl.innerHTML = `
        <div class="sy-detected-box attended">
           <b>Ya atendido</b> ${detected.sot ? `· SOT ${detected.sot}` : ''}
        </div>
      `;
      return;
    }

    if (detected && detected.casuistica) {
      previewEl.innerHTML = `
        <div class="sy-detected-box unknown">
           <b>Casuística:</b> ${detected.casuistica}
        </div>
      `;
      return;
    }

    if (detected && detected.rule) {
      const sotBadge = detected.sot ? ` | <b>SOT: ${detected.sot}</b>` : '';
      const secondMsg = resolveSecondMessage(detected.rule, contextStats);
      const contextSummaryHtml = buildContextSummaryHtml(detected.rule, contextStats);

      previewEl.innerHTML = `
        <div class="sy-detected-box found">
          <div> <b>${detected.rawSubmotivo}</b>${sotBadge}</div>
          ${contextSummaryHtml}
          <button id="sy-quick-send-detected" class="sy-quick-send-btn">
             Saludo ➔ 5s ➔ "${secondMsg}"
          </button>
        </div>
      `;
      const qBtn = document.getElementById('sy-quick-send-detected');
      if (qBtn) {
        qBtn.onclick = () => safeSendTwoStepSmartReply(detected.rule, detected, false);
      }

      const matchingBtn = document.querySelector(`.sy-submotivo-btn[data-id="${detected.rule.id}"]`);
      if (matchingBtn) matchingBtn.classList.add('highlighted');
    } else {
      previewEl.innerHTML = `
        <div class="sy-detected-box waiting">
           Abre un chat
        </div>
      `;
    }
  }

  function startManualTicketMonitor() {
    if (manualObserver) manualObserver.disconnect();
    if (isDisabledInThisTab) return;

    let debounceTimer = null;
    manualObserver = new MutationObserver(() => {
      if (isSendingLock || isDisabledInThisTab) return;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(async () => {
        if (isDisabledInThisTab || isSendingLock) return;
        const detected = scanScreenForSubmotivo();
        const contextStats = await analyzeFullTicketContext(detected);
        updateDetectedPreview(detected, contextStats);

        // Si la vigilancia está activa y hay un ticket abierto sin responder aún:
        if (isScanningQueue && !isPausedForQuestion && !isAutoreplyActive()) {
          const tNum = detected?.ticketNum ? String(detected.ticketNum).trim() : getCurrentTicketNumber();
          let openMeta = getActiveTicketMeta(tNum);
          if (!openMeta && tNum) {
            await pollAssignedTicketsViaBridge();
            openMeta = getActiveTicketMeta(tNum);
          }

          const convId = openMeta?.conversationid ? Number(openMeta.conversationid) : reduxSelectedConvId;

          // GUARDIA FUNDAMENTAL: Si el ticket abierto ya fue atendido o saludado previamente, salir de inmediato sin tocar el chat
          if (wasTicketAlreadyAnsweredInStorage(detected?.sot || null, tNum, detected?.signature || null, convId).answered) {
              return;
            }

          if (openMeta && openMeta.conversationid && openMeta.ticketnum) {
            const cleanTkt = String(openMeta.ticketnum).trim();
            const inBgProgress =
              backgroundTicketsInProgress.has(cleanTkt) ||
              (convId && backgroundConvsInProgress.has(convId));

            if (!inBgProgress) {
              if (detected && detected.rule && !detected.casuistica) {
                const alreadyInDom = doesCurrentChatAlreadyHaveSecondQuestion();
                const alreadyInStorage = wasTicketAlreadyAnsweredInStorage(detected.sot, cleanTkt, detected.signature, convId).answered;
                if (!alreadyInDom && !alreadyInStorage && !skippedTickets.has(detected.signature)) {
                  processTicketInBackgroundViaApi(openMeta);
                }
              }
            }
          } else if (tNum && !backgroundTicketsInProgress.has(tNum)) {
            // Respaldo seguro en DOM si la pestaña estaba abierta antes de cargar la extensión
            if (detected && detected.rule && !detected.casuistica) {
              const alreadyInDom = doesCurrentChatAlreadyHaveSecondQuestion();
              const alreadyInStorage = wasTicketAlreadyAnsweredInStorage(detected.sot, tNum, detected.signature, null).answered;
              if (!alreadyInDom && !alreadyInStorage && !skippedTickets.has(detected.signature)) {
                safeSendTwoStepSmartReply(detected.rule, detected, false, null, true);
              }
            }
          }
        }
      }, 650);
    });
    manualObserver.observe(document.body, { childList: true, subtree: true });
  }

  // ==========================================
  // MINIMIZADO A "CUADRITO"
  // ==========================================
  function setMinimizedToCube(minimized) {
    isMinimizedToCube = Boolean(minimized);
    localStorage.setItem('shyrley_minimized', isMinimizedToCube ? 'true' : 'false');

    const container = document.getElementById('shyrley-copilot-container');
    if (!container) return;

    if (isMinimizedToCube) {
      container.classList.add('sy-cube-mode');
    } else {
      container.classList.remove('sy-cube-mode');
    }
    // La anchura cambia al minimizar/restaurar: volver a limitar posición.
    requestAnimationFrame(() => clampWidgetToViewport(container));
    updateCubeStatusUI();
  }

  // ==========================================================================
  // BLOQUE 12: INTERFAZ GRÁFICA DE USUARIO (PANEL LUCARIO, MINI-CUBO & POPUP)
  // ==========================================================================
  function setTabDisabledState(disabled) {
    isDisabledInThisTab = disabled;
    sessionStorage.setItem('shyrley_tab_disabled', disabled ? 'true' : 'false');

    const mainWidget = document.getElementById('shyrley-copilot-container');
    const miniPill = document.getElementById('shyrley-disabled-pill');

    if (disabled) {
      lcStopOcr();
      stopScannerIfRunning();
      if (manualObserver) manualObserver.disconnect();
      if (mainWidget) mainWidget.style.display = 'none';
      if (miniPill) miniPill.style.display = 'flex';
      showToast("No activo en esta pestaña", "warning");
    } else {
      if (miniPill) miniPill.style.display = 'none';
      if (mainWidget) mainWidget.style.display = 'block';
      startManualTicketMonitor();
      if (!isScanningQueue) {
        toggleScanner();
      }
      updateCubeStatusUI();
      showToast("Activo en esta pestaña (Auto-atención 2° plano activa)", "success");
    }
  }

  // Escuchar mensajes desde el Popup de la extensión (Activo / No activo)
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!message) return;
      if (message.type === 'GET_TAB_STATUS') {
        sendResponse({
          active: !isDisabledInThisTab,
          scanning: isScanningQueue,
          minimized: isMinimizedToCube,
          profileLoading: !advisorProfile
        });
        return true;
      }
      if (message.type === 'SET_TAB_STATUS') {
        if (!advisorProfile) {
          sendResponse({ active: false, scanning: false, profileLoading: true });
          return true;
        }
        const shouldBeActive = Boolean(message.active);
        setTabDisabledState(!shouldBeActive);
        sendResponse({
          active: !isDisabledInThisTab,
          scanning: isScanningQueue,
          minimized: isMinimizedToCube
        });
        return true;
      }
    });
  }

  // Mantiene el panel completo dentro de la ventana, incluso cuando crece,
  // se minimiza, cambia el tamaño de la ventana o se desplaza con el mouse.
  const LC_VIEWPORT_MARGIN = 8;
  function clampWidgetToViewport(widgetEl) {
    if (!widgetEl || widgetEl.style.display === 'none') return;
    const margin = LC_VIEWPORT_MARGIN;
    const viewportW = Math.max(1, window.innerWidth);
    const viewportH = Math.max(1, window.innerHeight);
    let rect = widgetEl.getBoundingClientRect();
    // En monitores estrechos, el CSS reduce el ancho del widget.
    const width = Math.min(rect.width, viewportW - Math.min(margin * 2, viewportW));
    const height = Math.min(rect.height, viewportH - Math.min(margin * 2, viewportH));
    const left = Math.max(margin, Math.min(viewportW - width - margin, rect.left));
    const bottom = Math.max(margin, Math.min(viewportH - height - margin, viewportH - rect.bottom));
    widgetEl.style.top = 'auto';
    widgetEl.style.right = 'auto';
    widgetEl.style.left = `${left}px`;
    widgetEl.style.bottom = `${bottom}px`;
    widgetEl.style.setProperty('--sy-safe-bottom', `${bottom}px`);
  }

  function makeWidgetDraggable(widgetEl, handleEl, onClickWithoutDrag = null) {
    let dragging = false, moved = false;
    let startX = 0, startY = 0, startLeft = 0, startTop = 0;
    handleEl.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || event.target.closest('button, input, select, textarea, a')) return;
      clampWidgetToViewport(widgetEl);
      const rect = widgetEl.getBoundingClientRect();
      dragging = true; moved = false;
      startX = event.clientX; startY = event.clientY;
      startLeft = rect.left; startTop = rect.top;
      widgetEl.style.transition = 'none';
      event.preventDefault();
    });
    document.addEventListener('mousemove', (event) => {
      if (!dragging) return;
      const dx = event.clientX - startX, dy = event.clientY - startY;
      if (Math.hypot(dx, dy) > 4) moved = true;
      const width = widgetEl.getBoundingClientRect().width;
      const height = widgetEl.getBoundingClientRect().height;
      const margin = LC_VIEWPORT_MARGIN;
      const left = Math.max(margin, Math.min(window.innerWidth - width - margin, startLeft + dx));
      const top = Math.max(margin, Math.min(window.innerHeight - height - margin, startTop + dy));
      const bottom = window.innerHeight - top - height;
      widgetEl.style.left = `${left}px`;
      widgetEl.style.bottom = `${bottom}px`;
      widgetEl.style.setProperty('--sy-safe-bottom', `${bottom}px`);
    });
    document.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      clampWidgetToViewport(widgetEl);
      widgetEl.style.transition = 'width 0.18s ease, height 0.18s ease, box-shadow 0.2s ease';
      if (!moved && typeof onClickWithoutDrag === 'function') onClickWithoutDrag();
    });
  }

  // ==========================================
  // INTERFAZ DE USUARIO (WIDGET + CUADRITO MINIMIZADO + PASTILLA APAGADA)
  // ==========================================
  // ==========================================================================
  // BLOQUE SHYRLEY: FORMULARIO DE CIERRE POR CHAT + CIERRE AUTOMÁTICO A LOS 3 MIN
  //   1) Por cada ticket se guarda: contacto (efectivo / no efectivo), cierre
  //      (completado / irrelevante) y la plantilla (se copia sola del chat).
  //   2) Al detectar tu pregunta "¿Tiene alguna consulta adicional? ... 3 min"
  //      se arranca un contador de 3:00 (con la hora del servidor).
  //   3) Si el técnico NO responde y el formulario está completo -> se clasifica y
  //      se cierra solo. Si responde -> no se cierra.
  // ==========================================================================
  const CLOSURE_FORM_STORAGE_KEY = 'shyrley_forms_v1';
  const CUSTOMER_REPLY_TIMEOUT_MS = 180000;     // 3 minutos
  const CLOSURE_TIMER_MARGIN_MS = 0;        // sin margen: 3:00 exactos
  const closureFormsByTicket = new Map();     // ticketnum -> formulario
  let closureFormsLoaded = false;
  let closurePanelRefreshTimer = null;
  let closureConversationScanTimer = null;
  let closureConversationScanBusy = false;
  let closureCurrentTicket = null;
  let closurePendingConfirmation = null;          // { ticket, at } confirmación pendiente de "Cerrar ya"

  function shyNewForm(tNum) {
    return {
      ticketnum: tNum, conversationid: null,
      classification: 'efectivo', motivo: 'completado', defaultClosure: true, obs: '', obsEdited: false, obsDirty: false, obsAuto: false, rejectionReason: '', closureDrafts: { completado: null, irrelevante: null },
      qStart: null, state: 'idle', cancelled: false, msg: '',
      updated: Date.now(), lastScan: 0, busy: false, notifiedDue: false, classifiedAs: null,
      qSource: null, stickyReply: false, pextType: null, authCode: null, authVoided: false, authSequenceNumber: null, authReclaimed: false
    };
  }

  function shyLoad() {
    if (closureFormsLoaded) return;
    closureFormsLoaded = true;
    try {
      const raw = JSON.parse(localStorage.getItem(CLOSURE_FORM_STORAGE_KEY) || '{}');
      const now = Date.now();
      for (const [tNum, f] of Object.entries(raw)) {
        if (!f || now - (f.updated || 0) > 7 * 24 * 3600 * 1000) continue;
        if (f.state === 'closed') continue;
        const form = Object.assign(shyNewForm(tNum), f, { busy: false, obsDirty: true });
        if (!form.closureDrafts || typeof form.closureDrafts !== 'object') form.closureDrafts = { completado: null, irrelevante: null };
        // Migración: la plantilla de versiones anteriores corresponde al estado guardado.
        if (f.obs && !form.closureDrafts[f.motivo === 'irrelevante' ? 'irrelevante' : 'completado']) {
          form.closureDrafts[f.motivo === 'irrelevante' ? 'irrelevante' : 'completado'] = shySnapshot(form);
        }
        if (form.state === 'closing') form.state = 'idle';
        if (f.defaultClosure === undefined && !form.motivo) {
          form.motivo = 'completado'; form.classification = 'efectivo'; form.defaultClosure = true;
        }
        closureFormsByTicket.set(tNum, form);
      }
    } catch (e) { }
  }

  function shySave() {
    try {
      const out = {};
      for (const [tNum, f] of closureFormsByTicket.entries()) {
        out[tNum] = {
          conversationid: f.conversationid, classification: f.classification, motivo: f.motivo,
          obs: f.obs, obsEdited: f.obsEdited, obsAuto: f.obsAuto, rejectionReason: f.rejectionReason, closureDrafts: f.closureDrafts, obsCapturedKey: f.obsCapturedKey, obsEditedAt: f.obsEditedAt, qStart: f.qStart, state: f.state,
          cancelled: f.cancelled, updated: f.updated, notifiedDue: f.notifiedDue,
          qSource: f.qSource, stickyReply: f.stickyReply, pextType: f.pextType, defaultClosure: f.defaultClosure,
          authCode: f.authCode, authVoided: f.authVoided,
          authSequenceNumber: f.authSequenceNumber, authReclaimed: f.authReclaimed
        };
      }
      localStorage.setItem(CLOSURE_FORM_STORAGE_KEY, JSON.stringify(out));
    } catch (e) { }
  }

  function shyEnsureForm(tNum) {
    tNum = String(tNum || '').trim();
    if (!tNum) return null;
    let f = closureFormsByTicket.get(tNum);
    if (!f) { f = shyNewForm(tNum); closureFormsByTicket.set(tNum, f); }
    if (!f.conversationid) {
      const meta = apiTicketsByTicketNum.get(tNum);
      if (meta && meta.conversationid) f.conversationid = Number(meta.conversationid);
      else if (reduxSelectedTicketNum === tNum && reduxSelectedConvId) f.conversationid = Number(reduxSelectedConvId);
    }
    return f;
  }

  // Motivos de rechazo, intocables por el usuario. Los personalizados se guardan
  // únicamente en el navegador, nunca en las claves de la otra extensión.
  const LC_REJECTION_DEFAULTS = Object.freeze([
    'ERROR DE TOA NO VALIDO',
    'TECNICO NO ENVIA ERROR DE TOA',
    'TECNICO NO CONTESTA',
    'TECNICO NO ENVIA EVIDENCIAS SUFICIENTES',
    'TECNICO NO ENVIA EQUIPOS CORRECTOS',
    'SOT INCORRECTA',
    'SOT EN ESTADO RECHAZADA',
    'SOT EN ESTADO ATENDIDA',
    'SOT MAL GENERADA',
    'SE CIERRA TICKET A SOLICITUD DEL TECNICO'
  ]);
  const LC_REJECTION_CUSTOM_KEY = 'shyrley_rejection_reasons_v1';
  function lcCustomReasons() {
    try {
      const values = JSON.parse(localStorage.getItem(LC_REJECTION_CUSTOM_KEY) || '[]');
      return Array.isArray(values) ? values.filter(x => typeof x === 'string' && x.trim()).slice(0, 100) : [];
    } catch (_) { return []; }
  }
  function lcSaveCustomReasons(values) {
    try { localStorage.setItem(LC_REJECTION_CUSTOM_KEY, JSON.stringify(values)); } catch (_) { }
  }
  function shySnapshot(f) {
    return { obs: f.obs || '', obsEdited: !!f.obsEdited, obsAuto: !!f.obsAuto,
      obsCapturedKey: f.obsCapturedKey || null, obsEditedAt: f.obsEditedAt || 0 };
  }
  function shySaveDraft(f) {
    if (!f || !['completado', 'irrelevante'].includes(f.motivo)) return;
    if (!f.closureDrafts) f.closureDrafts = { completado: null, irrelevante: null };
    f.closureDrafts[f.motivo] = shySnapshot(f);
  }
  function lcRejectionTemplate(f) {
    const name = (typeof tplGetName === 'function' ? tplGetName() : '');
    return ['MESA MULTISKILL HITSS – RECHAZO', 'N. TICKET: ' + f.ticketnum,
      'MOTIVO: ' + (f.rejectionReason || ''), 'ESTADO: DENEGADO', 'REALIZADO POR: ' + name].join('\n');
  }
  function shyRestoreDraft(f, mode) {
    const snap = f.closureDrafts && f.closureDrafts[mode];
    const obj = snap || (mode === 'irrelevante'
      ? { obs: lcRejectionTemplate(f), obsEdited: false, obsAuto: true }
      : { obs: '', obsEdited: false, obsAuto: false });
    f.obs = obj.obs || ''; f.obsEdited = !!obj.obsEdited; f.obsAuto = !!obj.obsAuto;
    f.obsCapturedKey = obj.obsCapturedKey || null; f.obsEditedAt = obj.obsEditedAt || 0;
    f.obsDirty = true;
  }
  function lcSetRejectionReason(f, reason) {
    if (!f || f.motivo !== 'irrelevante') return;
    f.rejectionReason = reason;
    const current = String(f.obs || '');
    if (/^MOTIVO\s*:/im.test(current)) {
      f.obs = current.replace(/^MOTIVO\s*:[^\r\n]*/im, 'MOTIVO: ' + reason);
    } else if (!f.obsEdited) {
      f.obs = lcRejectionTemplate(f);
    }
    f.obsDirty = true;
    shySaveDraft(f); f.updated = Date.now(); shySave(); shyRender();
  }
  function lcRenderRejection(f) {
    const wrap = document.getElementById('sy-rejection-wrap');
    const select = document.getElementById('sy-rejection-reason');
    const customWrap = document.getElementById('sy-rejection-new-wrap');
    const deleteBtn = document.getElementById('sy-rejection-delete');
    if (!wrap || !select) return;
    const showing = !!(f && f.motivo === 'irrelevante');
    wrap.style.display = showing ? 'block' : 'none';
    if (!showing) { if (customWrap) customWrap.style.display = 'none'; return; }
    if (wrap.dataset.ticket !== f.ticketnum) {
      wrap.dataset.ticket = f.ticketnum;
      if (customWrap) customWrap.style.display = 'none';
    }
    const customs = lcCustomReasons();
    const selected = f.rejectionReason || '';
    const signature = JSON.stringify(customs);
    if (select.dataset.list !== signature) {
      select.dataset.list = signature;
      select.replaceChildren();
      const add = (value, label) => {
        const opt = document.createElement('option'); opt.value = value; opt.textContent = label; select.append(opt);
      };
      add('', 'Selecciona el motivo');
      LC_REJECTION_DEFAULTS.forEach(x => add(x, x));
      customs.forEach(x => add(x, x));
      add('__other__', 'Otro / Escribir motivo manualmente');
    }
    if (select.value !== '__other__' || !customWrap || customWrap.style.display !== 'flex') {
      if (select.value !== selected) select.value = selected;
    }
    if (!LC_REJECTION_DEFAULTS.includes(selected) && !customs.includes(selected)) select.value = '';
    if (deleteBtn) deleteBtn.style.display = customs.includes(selected) ? 'inline-flex' : 'none';
  }

  function shyNorm(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }

  function shyParseDate(s) {
    if (!s) return NaN;
    let x = String(s).trim().replace(' ', 'T').replace(/(\.\d{3})\d*/, '$1');
    if (!/[zZ]$|[+-]\d\d:?\d\d$/.test(x)) x += 'Z';
    return Date.parse(x);
  }

  function shyApplyTemplateClosure(f, text) {
    if (f.defaultClosure === false) return;
    const rejected = /\brechazo\s+general\b/i.test(text);
    f.motivo = rejected ? 'irrelevante' : 'completado';
    f.classification = rejected ? 'no_efectivo' : 'efectivo';
    if (rejected) f.rejectionReason = (text.match(/^MOTIVO\s*:[ \t]*([^\r\n]*)/im) || [,''])[1].trim();
  }

  function shyMissing(f) {
    const m = [];
    if (!f.classification) m.push('contacto');
    if (!f.motivo) m.push('cierre');
    if (!String(f.obs || '').trim()) m.push('plantilla');
    if (f.motivo === 'irrelevante' && !String(f.rejectionReason || '').trim()) m.push('motivo de rechazo');
    return m;
  }
  function shyIsComplete(f) { return shyMissing(f).length === 0 && String(f.obs).length <= 1024; }

  function shyNotify(title, body) {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({ action: 'shyNotify', title, body });
      }
    } catch (e) { }
  }

  // ¿Este mensaje tuyo parece una plantilla de cierre? Acepta varias formas:
  //   1) empieza con "TICKET: 0912...", "Ticket 0912...", "TICKET N° 0912...", "TICKET #0912..."
  //   2) menciona "MESA MULTISKILL" o "REALIZADO POR:"
  //   3) es un mensaje de 3+ líneas con al menos 2 líneas tipo "CAMPO: valor"
  // Nunca toma la pregunta de los 3 minutos.
  const CLOSURE_CONFIRMATION_PROMPT = '¿Tiene alguna consulta adicional? De no responder en 3 min, este ticket procederá a cerrarse. Gracias';

  // ¿Es el aviso de los 3 minutos? Vale el texto completo ("¿Tiene alguna consulta adicional? ... 3 min")
  // o solo la frase "De no responder en 3 min, este ticket procederá a cerrarse. Gracias".
  function shyIsQuestionText(text) {
    const n = shyNorm(text);
    if (!n) return false;
    if (/consulta\s+adicional/.test(n) && /3\s*min/.test(n)) return true;
    return /no\s+responder\s+en\s+3\s*min/.test(n);
  }

  function shyIsTemplate(text) {
    const t = String(text || '').trim();
    if (!t) return false;
    const n = shyNorm(t);
    if (shyIsQuestionText(t)) return false;
    if (/consulta\s+adicional/.test(n)) return false;
    return /\bmesa\s+multiskill\s+hitss\b/.test(n) ||
      /(?:^|\n)\s*[*_]*realizado\s+por\s*:/im.test(t);
  }

  // Extrae el texto visible de un mensaje que incluye imagen + descripción/plantilla.
  // Los adjuntos no se interpretan como texto: únicamente se usan campos textuales.
  function shyMessageText(message) {
    if (typeof message === 'string') return shyDecodeMessageText(message);
    if (!message || typeof message !== 'object') return '';
    const candidates = [];
    const add = (v) => { if (typeof v === 'string' && v.trim()) candidates.push(shyDecodeMessageText(v)); };
    for (const field of ['interactiontext', 'lastmessage', 'text', 'messagetext', 'caption', 'description', 'body']) add(message[field]);
    for (const key of ['message', 'payload', 'content', 'data']) {
      const node = message[key];
      if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
      for (const field of ['text', 'caption', 'interactiontext', 'messagetext', 'body', 'description']) add(node[field]);
    }
    return candidates.filter(Boolean).sort((a,b) => Number(shyIsTemplate(b)) - Number(shyIsTemplate(a)) || b.length - a.length)[0] || '';
  }

  function shyDecodeMessageText(raw) {
    let text = String(raw || '').trim();
    if (!text) return '';
    // Algunos mensajes mixtos llegan como JSON serializado con la descripción en caption/text.
    if (text.length < 40000 && /^[\[{]/.test(text)) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object') {
          const nested = [parsed.text, parsed.caption, parsed.interactiontext, parsed.messagetext,
            parsed.message?.text, parsed.message?.caption, parsed.content?.text, parsed.content?.caption]
            .filter(v => typeof v === 'string' && v.trim());
          if (nested.length) text = nested.sort((a,b) => b.length - a.length)[0];
        }
      } catch (e) { /* No es JSON, conservar el texto normal. */ }
    }
    // En mensajes HTML, retirar elementos multimedia sin perder sus leyendas o párrafos.
    if (/<(?:img|figure|p|div|br|span)\b/i.test(text)) {
      try {
        const doc = new DOMParser().parseFromString(text, 'text/html');
        doc.querySelectorAll('img,video,audio,source,script,style').forEach(el => el.remove());
        doc.querySelectorAll('br').forEach(el => el.replaceWith(doc.createTextNode('\n')));
        doc.querySelectorAll('p,div').forEach(el => el.append(doc.createTextNode('\n')));
        text = doc.body.textContent || '';
      } catch (e) { /* Conservar texto original si el HTML no se puede procesar. */ }
    }
    return text.trim();
  }

  // Captura una plantilla realmente ENVIADA por el asesor.
  // Una edición local no bloquea un mensaje posterior, pero un mensaje
  // antiguo no debe reemplazar una edición más reciente en el editor.
  function shyCaptureAdvisorTemplate(f, rawText, messageKey, sentAt = Date.now()) {
    if (!f || f.state === 'closed' || f.state === 'closing') return false;
    const text = shyDecodeMessageText(rawText);
    if (!shyIsTemplate(text)) return false;
    if (messageKey && f.obsCapturedKey === messageKey) return false;
    if (f.obsEditedAt && Number.isFinite(sentAt) && sentAt <= f.obsEditedAt) return false;
    shyApplyTemplateClosure(f, text);
    // Nunca copiar un texto de cierre completado encima del borrador de rechazo.
    if (f.defaultClosure === false && f.motivo === 'irrelevante' && !/MESA\s+MULTISKILL\s+HITSS\s*[-–]\s*RECHAZO/i.test(text)) return false;
    if (f.obs !== text) { f.obs = text; f.obsDirty = true; }
    f.obsEdited = true;       // protege el texto enviado de la plantilla automática
    f.obsAuto = false;
    f.obsCapturedKey = messageKey || ('text:' + text);
    f.obsEditedAt = 0;
    shySaveDraft(f);
    f.updated = Date.now();
    return true;
  }

  // Lee el historial y actualiza: plantilla, pregunta de los 3 min y si el técnico respondió.
  function shyAnalyze(f, rows) {
    if (!f || !Array.isArray(rows)) return;
    if (f.state === 'closed' || f.state === 'closing') return;

    const list = rows
      .filter((r) => r && r.createdate)
      .map((r) => ({ r, t: shyParseDate(r.createdate) }))
      .filter((x) => !isNaN(x.t))
      .sort((a, b) => a.t - b.t);
    const isAdvisorText = (x) => isHumanAdvisorInteraction(x.r);

    // 1) Plantilla: captura el último envío REAL del asesor, haya o no imagen.
    // El historial se consulta también cuando el mensaje no pasó por el evento en vivo.
    const tpl = [...list].reverse().find((x) => isAdvisorText(x) && shyIsTemplate(shyMessageText(x.r)));
    if (tpl) {
      const txt = shyMessageText(tpl.r);
      const key = `history:${tpl.r.uuid || tpl.r.id || tpl.t}:${txt}`;
      shyCaptureAdvisorTemplate(f, txt, key, tpl.t);
    }

    // 2) Pregunta de los 3 minutos (la última)
    const q = [...list].reverse().find((x) => {
      if (!isAdvisorText(x)) return false;
      return shyIsQuestionText(x.r.interactiontext);
    });
    const liveRecent = f.qSource === 'live' && f.qStart && Date.now() - f.qStart < 30000;
    if (!q) {
      if (liveRecent) return;   // el servidor aún no la muestra: se conserva la hora en vivo
      f.qStart = null; f.qSource = null; f.stickyReply = false;
      if (f.state !== 'error') f.state = 'idle';
      return;
    }
    if (liveRecent) {
      // se conserva la hora local de la pregunta vista en vivo
    } else if (f.qSource === 'live' && f.qStart && Math.abs(q.t - f.qStart) < 120000) {
      // es la misma pregunta que vimos en vivo: se conserva la hora local (evita desfases de reloj)
    } else if (f.qSource === 'live' && f.qStart && q.t < f.qStart - 120000) {
      // el servidor muestra una pregunta más antigua: se ignora
    } else {
      if (f.qStart !== q.t) f.stickyReply = false;
      f.qStart = q.t; f.qSource = 'server';
    }

    // 3) ¿Se cerró por fuera (a mano en la plataforma)?
    const closedOutside = list.some((x) => x.t > q.t && x.r.interactiontype === 'LOG' && /cerrad/.test(shyNorm(x.r.interactiontext)));
    if (closedOutside) { f.state = 'closed'; f.msg = 'Cerrado fuera de la extensión'; return; }

    // 4) ¿El técnico respondió después de la pregunta? (se ignoran los LOG: "MENSAJE ENTREGADO", etc.)
    const reply = list.find((x) => x.t > q.t && x.r.interactiontype !== 'LOG' && x.r.usertype !== 'ASESOR' && x.r.usertype !== 'BOT');
    if (reply || f.stickyReply) { f.state = 'replied'; return; }

    if (f.state === 'idle' || f.state === 'replied') { f.state = 'waiting'; f.notifiedDue = false; }
  }

  function shyReasonText(res) {
    const r = String((res && res.reason) || '');
    const map = {
      NO_BEARER_TOKEN: 'Sin sesión: recarga la página',
      MISSING_TICKET_META: 'Faltan datos del ticket',
      MISSING_CHANNEL_KEY: 'Falta el dato del canal',
      MISSING_OBS: 'Falta la plantilla',
      OBS_TOO_LONG: 'Plantilla de más de 1024',
      CLASSIFY_FAILED: 'No se pudo clasificar',
      CLOSE_FAILED: 'Clasificó, pero no cerró',
      NETWORK_ERROR: 'Error de red',
      TIMEOUT: 'Sin respuesta: revisa en la plataforma',
      ALREADY_CLOSING: 'Ya se está cerrando'
    };
    return map[r] || r || 'Error';
  }

  function closeTicketViaBridge(ticketMeta, classification, motivo, obs, skipClassify) {
    const reqId = 'close_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingBridgeRequests.delete(reqId);
        resolve({ ok: false, reason: 'TIMEOUT' });
      }, 25000);
      pendingBridgeRequests.set(reqId, (res) => {
        clearTimeout(timer);
        resolve(res || { ok: false });
      });
      window.postMessage({
        source: 'SHYRLEY_CONTENT',
        action: 'CLOSE_TICKET',
        requestId: reqId,
        _nonce: getBridgeNonce(),
        payload: { ticketMeta, classification, motivo, obs, skipClassify: Boolean(skipClassify) }
      }, '*');
    });
  }

  async function shyFetchAndAnalyze(f) {
    const meta = apiTicketsByTicketNum.get(f.ticketnum);
    if (!meta || !f.conversationid) return false;
    f.lastScan = Date.now();
    const res = await fetchConversationDetailsViaBridge(f.conversationid, meta.personid, f.ticketnum);
    if (res && res.ok && Array.isArray(res.interactions) && res.interactions.length > 0) {
      shyAnalyze(f, res.interactions);
      return true;
    }
    return false;
  }

  async function shyCloseTicket(f, auto) {
    if (!f || f.busy || f.state === 'closing' || f.state === 'closed') return;
    shyApplyTemplateClosure(f, String(f.obs || ''));
    if (!shyIsComplete(f)) return;
    const meta = apiTicketsByTicketNum.get(f.ticketnum);
    if (!meta) { f.state = 'error'; f.msg = 'Faltan datos del ticket'; shyRender(); return; }

    f.busy = true;
    try {
      if (auto) {
        // Última comprobación con datos frescos: si respondió, NO se cierra.
        const verified = await shyFetchAndAnalyze(f);
        if (!verified) {
          f.state = 'expired';
          f.msg = 'No se pudo verificar respuesta del técnico';
          return; // Nunca cerrar sin consultar de nuevo al servidor.
        }
        if (f.state !== 'waiting' || f.cancelled || !f.qStart) return;
        if (Date.now() < f.qStart + CUSTOMER_REPLY_TIMEOUT_MS + CLOSURE_TIMER_MARGIN_MS) return;
      }
      // Candado entre pestañas de la plataforma (solo para el cierre automático; el manual lo decides tú)
      const lockKey = 'shy_lock_' + f.conversationid;
      try {
        if (auto && Date.now() - Number(localStorage.getItem(lockKey) || 0) < 30000) return;
        localStorage.setItem(lockKey, String(Date.now()));
      } catch (e) { }

      f.state = 'closing'; f.msg = '';
      shyRender();
      const res = await closeTicketViaBridge(meta, f.classification, f.motivo, String(f.obs).trim(), f.classifiedAs === f.classification);
      if (res && res.ok) {
        f.state = 'closed';
        f.msg = auto ? 'Cerrado solo' : 'Cerrado';
        // Notificar a la página para reconciliar únicamente la bandeja,
        // sin recargar ni cambiar el chat seleccionado.

        shyNotify(`Ticket #${f.ticketnum} cerrado`, auto ? 'Cerrado solo a los 3 min ' : 'Cerrado ');
      } else {
        try { localStorage.removeItem(lockKey); } catch (e) { }
        if (res && res.step === 'CLOSE' && res.classified) f.classifiedAs = f.classification;
        f.state = 'error';
        f.msg = shyReasonText(res);
        shyNotify(`Ticket #${f.ticketnum} sin cerrar`, f.msg);
      }
    } finally {
      f.busy = false;
      f.updated = Date.now();
      shySave();
      shyRender();
    }
  }

  // Mensaje nuevo en vivo (WebSocket/Redux): reacciona al instante, sin esperar al sondeo
  function shyOnLiveMessage(m) {
    if (isDisabledInThisTab || !m) return;
    const cId = Number(m.conversationid || 0);
    if (!cId) return;
    const text = shyMessageText(m);
    const ut = String(m.usertype || '').toLowerCase();
    const uid = Number(m.userid || 0);
    if (String(m.interactiontype || '').toUpperCase() === 'LOG' || ut === 'bot' || uid === 2) return;
    if (/^\s*mensaje\s+(entregado|leido|enviado)/.test(shyNorm(text))) return;
    const isAgent = ut === 'agent' || ut === 'asesor';
    const isClient = ['client', 'cliente', 'person', 'customer', 'user'].includes(ut);
    if (!isAgent && !isClient) return; // No iniciar ni cancelar temporizadores con un remitente ambiguo

    let tNum = String(m.ticketnum || '').trim();
    if (!tNum) { const meta = apiTicketsByConvId.get(cId); if (meta && meta.ticketnum) tNum = String(meta.ticketnum).trim(); }
    if (!tNum) { for (const x of closureFormsByTicket.values()) { if (Number(x.conversationid) === cId) { tNum = x.ticketnum; break; } } }
    if (!tNum) return;

    if (isAgent) {
      const isQuestion = shyIsQuestionText(text);
      const isTemplate = !isQuestion && shyIsTemplate(text);
      if (!isQuestion && !isTemplate) return;
      const f = shyEnsureForm(tNum);
      if (!f) return;
      if (!f.conversationid) f.conversationid = cId;
      if (isTemplate) {
        shyCaptureAdvisorTemplate(f, text, `live:${m.uuid || ''}:${text}`, Date.now());
      }
      if (isQuestion && f.state !== 'closing' && f.state !== 'closed') {
        const duplicate = f.state === 'waiting' && f.qSource === 'live' && f.qStart && Date.now() - f.qStart < 20000;
        if (!duplicate) {
          f.qStart = Date.now(); f.qSource = 'live'; f.stickyReply = false; f.notifiedDue = false;
          f.state = 'waiting';
        }
      }
      f.updated = Date.now(); shySave(); shyRender();
    } else {
      // El técnico escribió algo: si hay cuenta atrás, se detiene al instante
      const f = closureFormsByTicket.get(tNum);
      if (f && f.qStart && (f.state === 'waiting' || f.state === 'expired')) {
        f.stickyReply = true; f.state = 'replied';
        f.updated = Date.now(); shySave(); shyRender();
      }
    }

    // Sincroniza en segundo plano con el servidor (ya no es lo urgente)
    const fx = closureFormsByTicket.get(tNum);
    if (fx) setTimeout(() => { if (!fx.busy) shyFetchAndAnalyze(fx).then(() => { shySave(); shyRender(); }); }, 700);
  }

  function shyOnDue(f) {
    if (f.busy) return;
    if (f.cancelled) { f.state = 'expired'; return; }
    if (shyIsComplete(f)) { shyCloseTicket(f, true); return; }
    f.state = 'expired';
    if (!f.notifiedDue) {
      f.notifiedDue = true;
      shyNotify(`Ticket #${f.ticketnum} venció`, `Falta: ${shyMissing(f).join(', ')}`);
    }
    shySave();
  }

  function shyFmt(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function shyStatusText(f) {
    const miss = shyMissing(f);
    const now = Date.now();
    switch (f.state) {
      case 'waiting': {
        const left = f.qStart + CUSTOMER_REPLY_TIMEOUT_MS + CLOSURE_TIMER_MARGIN_MS - now;
        if (f.cancelled) return `Cancelado · ${shyFmt(left)}`;
        return miss.length ? ` ${shyFmt(left)} · falta: ${miss.join(', ')}` : ` ${shyFmt(left)} · cierra solo`;
      }
      case 'replied': return 'Respondió · no se cierra';
      case 'expired': return f.cancelled ? 'Cancelado' : (miss.length ? `Venció · falta: ${miss.join(', ')}` : 'Venció · listo para cerrar');
      case 'closing': return 'Cerrando…';
      case 'closed': return ` ${f.msg || 'Cerrado'}`;
      case 'error': return ` ${f.msg || 'Error'}`;
      default: return miss.length ? `Falta: ${miss.join(', ')}` : 'Listo · esperando tu pregunta';
    }
  }

  // Convierte el contenido REAL del editor a mayúsculas, no solo su apariencia.
  // Conserva la posición del cursor al escribir o pegar texto.
  function normalizeTemplateEditor(editor) {
    if (!editor) return '';
    const before = String(editor.value || '');
    const after = before.toLocaleUpperCase('es-PE');
    if (after !== before) {
      const from = editor.selectionStart;
      const to = editor.selectionEnd;
      editor.value = after;
      if (typeof from === 'number' && typeof to === 'number') {
        try {
          editor.setSelectionRange(
            before.slice(0, from).toLocaleUpperCase('es-PE').length,
            before.slice(0, to).toLocaleUpperCase('es-PE').length
          );
        } catch (e) { }
      }
    }
    return after;
  }

  // El cuadro crece o se encoge según la plantilla (sin scroll interno)
  function shyAutoSize(ta, force) {
    if (!ta || !ta.clientWidth) return;
    const k = ta.value.length + '|' + ta.clientWidth;
    if (!force && ta.dataset.sz === k) return;
    ta.style.height = 'auto';
    ta.style.height = (ta.scrollHeight + 2) + 'px';
    ta.dataset.sz = k;
  }

  // TOA: consulta sin datos persistentes; la sesión y el modelo de petición permanecen en la pestaña TOA.
  const lcToa = {sot:'',at:0,busy:false,result:null,request:0};
  function lcToaRowsOccupied(entry) {const rows=entry.state();return rows.length>1||rows.some(r=>r.some(Boolean));}
  function lcEquipmentInstallEntry() {
    const host=document.getElementById('sy-template-fields');
    if(!host||host.hidden||lcModes.mode!=='fields')return null;
    return lcModes.entries.find(e=>e.equipment&&e.prepare&&/^(?:EQUIPOS\s+(?:A\s+)?INSTALAR|EQUIPOS\s+ACTIVADOS)$/.test(e.label)&&e.group&&!e.group.hidden)||null;
  }
  function lcRenderToaEquipment(sot,value,busy) {
    const pane=document.getElementById('sy-toa-equipment');if(!pane)return;
    const data=value?.equipment;
    const ticket=lcCurrentTicket();
    const same=Boolean(sot&&ticket&&tplSotFor(ticket)===String(sot));
    const found=Boolean(same&&!busy&&value?.status==='found'&&value.equipmentEligible===true&&value.kind!=='fuera');
    pane.hidden=!found;
    pane.dataset.sot=same?String(sot):'';
    const status=document.getElementById('sy-toa-equipment-status'), cards=document.getElementById('sy-toa-equipment-counts'), apply=document.getElementById('sy-toa-equipment-prepare');
    if(!found){cards.hidden=true;apply.hidden=true;status.textContent='';return;}
    const available=data?.status==='available';
    const counts=['routers','decos','repetidores'].map(key=>{const n=Number(data?.counts?.[key]);return Number.isInteger(n)&&n>=0?Math.min(640,n):0;});
    const total=counts.reduce((a,b)=>a+b,0);
    cards.hidden=!available;
    const badges=cards.querySelectorAll('strong');counts.forEach((n,i)=>{if(badges[i])badges[i].textContent=String(n);});
    status.hidden=available&&total>0;
    status.textContent=available?'Sin equipos para instalar.':'Sin datos de equipos. Abre el detalle en TOA y vuelve a consultar.';
    const target=available&&total?lcEquipmentInstallEntry():null;
    apply.hidden=!target;
    if(target){apply.disabled=lcToaRowsOccupied(target);apply.textContent=total>24?'Preparar hasta 24 filas':'Preparar filas para instalar';}
  }
  function lcPrepareFromToa() {
    const ticket=lcCurrentTicket(),f=ticket?shyEnsureForm(ticket):null;
    if(!lcCanEditFields(f)||lcToa.busy||tplSotFor(ticket)!==lcToa.sot||lcToa.result?.equipmentEligible!==true||lcToa.result?.kind==='fuera')return;
    const data=lcToa.result?.equipment, entry=lcEquipmentInstallEntry();
    if(!entry||data?.status!=='available'||!Array.isArray(data.items)||lcToaRowsOccupied(entry))return;
    const approved=new Set(['EMTA','ONT','DECO IPTV','DECO HFC','REPETIDOR']);
    const types=[];
    for(const item of data.items.slice(0,80)){
      if(!['routers','decos','repetidores'].includes(item?.group)||!Number.isInteger(item.qty)||item.qty<1||item.qty>8)continue;
      for(let i=0;i<item.qty&&types.length<24;i++)types.push(approved.has(item.type)?item.type:'');
    }
    if(!types.length)return;
    entry.prepare(types);
    showToast('Filas preparadas. Confirma modelo y serie o MAC.', 'info');
    lcRenderToaEquipment(lcToa.sot,lcToa.result,false);
  }

  function lcToaRender(sot) {
    const box=document.getElementById('sy-toa-status');
    if (!box) return;
    box.style.display=sot?'flex':'none';
    const value=lcToa.sot===sot?lcToa.result:null;
    lcRenderToaEquipment(sot,value,lcToa.sot===sot&&lcToa.busy);
    if (!sot) return;
    const mark=box.querySelector('.sy-toa-dot');
    const text=box.querySelector('.sy-toa-message');
    const desc=box.querySelector('.sy-toa-worktype');
    const statuses={started:'INICIADA',pending:'PENDIENTE',suspended:'SUSPENDIDA',completed:'COMPLETADA',notdone:'NO REALIZADA',cancelled:'CANCELADA'};
    const colors={started:'#25a75a',pending:'#e6b44b',suspended:'#ea9d42',completed:'#459de4',notdone:'#c46d6d',cancelled:'#8792a6'};
    const loading = lcToa.busy && lcToa.sot === sot;
    const activityStatus = String(value?.activityStatus || '').trim().toLowerCase();
    box.dataset.toaState = loading ? 'loading' : value?.status === 'found' ? activityStatus : (value?.status || 'idle');
    if (loading) {
      text.textContent='Consultando TOA…';desc.textContent='';mark.style.background='#71849e';return;
    }
    if (!value) {text.textContent='TOA: pendiente de consulta';desc.textContent='';mark.style.background='#71849e';return;}
    if (value.status==='found') {
      text.textContent=value.kind==='fuera' ? 'Fuera de TOA' : `TOA · ${statuses[activityStatus] || activityStatus.toUpperCase()}`;
      desc.textContent=value.workType || (value.kind==='fuera' ? 'Servicio no disponible' : 'Tipo de Orden no disponible');
      mark.style.background=colors[activityStatus]||'#8792a6';
      return;
    }
    mark.style.background='#8792a6';desc.textContent='';
    if (value.status==='not_found') text.textContent='SOT no encontrada en TOA';
    else if (value.status==='needs_calibration') text.textContent='Busca una SOT una vez en la pestaña de TOA y pulsa ↻ aquí.';
    else if (value.status==='no_tab') text.textContent='Abre TOA e inicia sesión en este navegador';
    else if (value.status==='reload_toa') text.textContent='Recarga la pestaña de TOA y vuelve a intentarlo';
    else if (value.status==='auth') text.textContent='TOA: revisa tu sesión y vuelve a buscar manualmente';
    else text.textContent='TOA: consulta no disponible';
  }
  function lcToaLookup(sot,force=false) {
    if (!/^\d{5,12}$/.test(String(sot||''))) return;
    const now=Date.now();
    if (!force && lcToa.sot===sot && (lcToa.busy || now-lcToa.at<60000)) return;
    lcToa.sot=sot;lcToa.at=now;lcToa.busy=true;lcToa.result=null;
    const request=++lcToa.request;
    lcToaRender(sot);
    try {
      chrome.runtime.sendMessage({action:'shyrleyToaLookup',sot},(res)=>{
        if (request!==lcToa.request || lcToa.sot!==sot) return;
        lcToa.busy=false;
        const error=chrome.runtime.lastError;
        lcToa.result=error?{status:'error'}:(res && res.ok?res.result:{status:res?.status||'error'});
        const ticket=lcCurrentTicket();
        if(ticket&&tplSotFor(ticket)===sot&&!isDisabledInThisTab)lcToaRender(sot);
      });
    } catch (_) {lcToa.busy=false;lcToa.result={status:'error'};lcToaRender(sot);}
  }

  // Únicamente para el HTML local; nunca expone controles de consulta en Laraigo.
  if (location.protocol === 'file:') window.__shyrleySimRefreshToa = (sot) => lcToaLookup(sot, true);

  function shyRender() {
    const card = document.getElementById('shy-card');
    if (!card) return;
    const sel = reduxSelectedTicketNum || getCurrentTicketNumber() || null;
    const f = sel ? shyEnsureForm(sel) : null;
    const $ = (id) => document.getElementById(id);
    if (f) tplAutoFill(f);
    lcRenderRejection(f);
    tplRenderPext(f);
    tplRenderAuth(f);
    lcAssistModeRender(f);

    $('shy-ticket').textContent = f ? `#${f.ticketnum}` : '—';
    const sotEl = $('shy-sot');
    if (sotEl) {
      const sotVal = f ? tplSotFor(f.ticketnum) : '';
      sotEl.style.display = sotVal ? 'inline-block' : 'none';
      sotEl.textContent = sotVal ? `SOT ${sotVal}` : '';
      sotEl.dataset.copy = sotVal || '';
      lcToaRender(sotVal);
      if (sotVal && !isDisabledInThisTab) lcToaLookup(sotVal);
    }
    $('shy-ticket').dataset.copy = f ? String(f.ticketnum) : '';
    const ta = $('shy-obs');
    const setSel = (id, on) => { const el = $(id); if (el) el.classList.toggle('selected', Boolean(on)); };

    if (!f) {
      setSel('shy-efectivo', false); setSel('shy-noefectivo', false);
      setSel('shy-completado', false); setSel('shy-irrelevante', false);
      if (document.activeElement !== ta) ta.value = '';
      $('shy-status').textContent = 'Abre un chat';
      $('shy-close').disabled = true; $('shy-cancel').disabled = true;
    } else {
      setSel('shy-efectivo', f.classification === 'efectivo');
      setSel('shy-noefectivo', f.classification === 'no_efectivo');
      setSel('shy-completado', f.motivo === 'completado');
      setSel('shy-irrelevante', f.motivo === 'irrelevante');
      const changedChat = closureCurrentTicket !== f.ticketnum;
      if (changedChat || f.obsDirty || (document.activeElement !== ta && ta.value !== f.obs)) {
        ta.value = String(f.obs || '').toLocaleUpperCase('es-PE'); f.obsDirty = false;
      }
      closureCurrentTicket = f.ticketnum;
      $('shy-status').textContent = shyStatusText(f);
      $('shy-status').dataset.state = f.state;
      const finished = f.state === 'closing' || f.state === 'closed';
      $('shy-close').disabled = finished || !shyIsComplete(f);
      $('shy-cancel').disabled = finished;
      $('shy-cancel').textContent = f.cancelled ? 'Reactivar' : 'Cancelar auto';
    }

    // Confirmación de "Cerrar ya" (dentro del panel, se oculta sola a los 6 s)
    const conf = Boolean(f && closurePendingConfirmation && closurePendingConfirmation.ticket === f.ticketnum && Date.now() - closurePendingConfirmation.at < 6000 &&
      shyIsComplete(f) && f.state !== 'closing' && f.state !== 'closed');
    if (!conf) closurePendingConfirmation = null;
    $('shy-confirm').style.display = conf ? 'flex' : 'none';
    $('shy-actions').style.display = conf ? 'none' : 'flex';
    // La confirmación ya tiene su propia pregunta: ocultar el estado
    // temporalmente evita mostrar dos veces «¿Cerrar #ticket?».
    // Al aceptar, cancelar o caducar vuelve a mostrarse el estado normal.
    $('shy-status').style.display = conf ? 'none' : '';
    if (conf) {
      $('shy-confirm-text').textContent = `¿Cerrar #${f.ticketnum}?`;
    }

    shyAutoSize($('shy-obs'));

    // Lista de pendientes (todos los chats con cuenta atrás o vencidos)
    const pend = [...closureFormsByTicket.values()].filter((x) => ['waiting', 'expired', 'error'].includes(x.state) && (!f || x.ticketnum !== f.ticketnum));
    $('shy-pending').innerHTML = pend.slice(0, 6).map((x) => `<div class="shy-pend-row" data-state="${x.state}"><b>#${x.ticketnum}</b><span>${shyStatusText(x)}</span></div>`).join('');
  }

  function shyUiTick() {
    if (isDisabledInThisTab) { shyRender(); return; }
    const now = Date.now();
    for (const f of closureFormsByTicket.values()) {
      if (f.state === 'waiting' && f.qStart && now >= f.qStart + CUSTOMER_REPLY_TIMEOUT_MS + CLOSURE_TIMER_MARGIN_MS) shyOnDue(f);
    }
    shyRender();
  }

  function shyScanInterval(f, isSelected) {
    if (isSelected) return 1500;
    if (f.state === 'waiting') return 5000;
    return 45000;
  }

  async function shyScan() {
    if (closureConversationScanBusy || isDisabledInThisTab) return;
    closureConversationScanBusy = true;
    try {
      const sel = reduxSelectedTicketNum || getCurrentTicketNumber() || null;
      if (sel) shyEnsureForm(sel);
      const now = Date.now();
      for (const [tNum, f] of [...closureFormsByTicket.entries()]) {
        if (!f.conversationid) shyEnsureForm(tNum);
        const touched = (!f.defaultClosure && (f.classification || f.motivo)) || f.obsEdited || f.qStart;
        if (!touched && tNum !== sel && now - f.updated > 20 * 60 * 1000) { closureFormsByTicket.delete(tNum); continue; }
        if (!f.conversationid || ['closed', 'closing'].includes(f.state) || f.busy) continue;
        if (now - f.lastScan < shyScanInterval(f, tNum === sel)) continue;
        await shyFetchAndAnalyze(f);
        await new Promise((r) => setTimeout(r, 400));
      }
      shySave();
      shyRender();
    } catch (e) {
    } finally {
      closureConversationScanBusy = false;
    }
  }

  // ==========================================================================
  // PLANTILLAS (v2.2): captura el N° de ticket y el nombre del asesor.
  // ==========================================================================
  const TPL_SUFFIX = ' - ADP MULTISKILL HITSS';
  const TPL_NAME_KEY = 'lc_asesor_name';

  const TPL_DEFS = [
    { key: 'activacion',   label: 'Activación' },
    { key: 'plan',         label: 'Cambio de plan' },
    { key: 'equipo',       label: 'Cambio de equipo' },
    { key: 'mesh',         label: 'Registro de repetidor / Activación Mesh' },
    { key: 'registro',     label: 'Registro de equipo' },
    { key: 'reenvio',      label: 'Reenvío' },
    { key: 'traslado',     label: 'Traslado externo' },
    { key: 'traslado_interno', label: 'Traslado interno' },
    { key: 'desactivacion_mesh', label: 'Desactivación Mesh' },
    { key: 'cintillo_hfc', label: 'Cintillos HFC' },
    { key: 'cintillo_ftth', label: 'Cintillos FTTH' },
    { key: 'pext_ftth_sin', label: 'PEXT FTTH · Sin servicio' },
    { key: 'pext_ftth_niveles', label: 'PEXT FTTH · Niveles fuera de rango' },
    { key: 'pext_hfc_inter', label: 'PEXT HFC · Problemas de intermitencia' },
    { key: 'pext_hfc_sin', label: 'PEXT HFC · Sin servicio' },
    { key: 'pext_hfc_catv', label: 'PEXT HFC · Mala señal CATV básico/digital' },
    { key: 'mantto', label: 'Generación de Mantto' }
  ];

  // Tipos de derivación a PEXT según la tecnología (alimentan el combo del panel de Cierre).
  const TPL_PEXT = {
    ftth: [
      { key: 'pext_ftth_sin', label: 'SIN SERVICIO' },
      { key: 'pext_ftth_niveles', label: 'NIVELES FUERA DE RANGO' }
    ],
    hfc: [
      { key: 'pext_hfc_inter', label: 'PROBLEMAS DE INTERMITENCIA' },
      { key: 'pext_hfc_sin', label: 'SIN SERVICIO' },
      { key: 'pext_hfc_catv', label: 'MALA SEÑAL CATV BASICO/DIGITAL' }
    ]
  };

  // Plantillas por defecto. {TICKET} y {ASESOR} se reemplazan solos.
  // El usuario puede cambiarlas desde la tuerca (⚙) y se guardan en este navegador.
  const TPL_CUSTOM_KEY = 'lc_tpl_custom';
  const TPL_WHO = 'REALIZADO POR: {ASESOR}' + TPL_SUFFIX;
  const TPL_HEAD = 'MESA MULTISKILL HITSS - ';
  const TPL_DEFAULTS = {
    registro: ['TICKET: {TICKET}', TPL_HEAD + 'REGISTRO DE EQUIPO', 'EQUIPOS REGISTRADOS: ', 'ESTADO: REGISTRADO', TPL_WHO].join('\n'),
    activacion: ['TICKET: {TICKET}', TPL_HEAD + 'ACTIVACION', 'EQUIPOS ACTIVADOS: ', '', 'ESTADO:  ACTIVADO', TPL_WHO].join('\n'),
    plan: ['TICKET: {TICKET}', TPL_HEAD + 'CAMBIO DE PLAN', '', 'EQUIPOS ACTIVOS: ', '', 'EQUIPOS RETIRAR: ', '', 'EQUIPOS INSTALAR: ', '', 'ESTADO: ATENDIDO', TPL_WHO].join('\n'),
    equipo: ['TICKET: {TICKET}', TPL_HEAD + 'CAMBIO DE EQUIPO', 'EQUIPOS RETIRAR: ', '', 'EQUIPOS INSTALAR: ', '', 'CODIGO DE AUT.: ', 'ESTADO:  ACTIVADO', 'REALIZADO POR: {ASESOR}'].join('\n'),
    mesh: ['TICKET: {TICKET}', TPL_HEAD + 'ACTIVACION MESH', 'SERIE REPETIDOR: ', 'ESTADO: REGISTRADO', TPL_WHO].join('\n'),
    reenvio: ['TICKET: {TICKET}', TPL_HEAD + 'REENVÍO', 'EQUIPOS CON REENVIO DE SEÑAL: ', '', 'CONFORMIDAD:  EXITOSO', TPL_WHO].join('\n'),
    traslado: ['TICKET: {TICKET}', TPL_HEAD + 'TRASLADO EXTERNO', 'EQUIPOS ACTIVADOS: ', '', 'ESTADO:  ACTIVADO', TPL_WHO].join('\n'),
    traslado_interno: ['TICKET: {TICKET}', TPL_HEAD + 'TRASLADO INTERNO', 'EQUIPOS ACTIVADOS: ', '', 'ESTADO:  ACTIVADO', TPL_WHO].join('\n'),
    desactivacion_mesh: ['TICKET: {TICKET}', TPL_HEAD + 'DESACTIVACION MESH', 'SERIE REPETIDOR: ', 'ESTADO: ATENDIDO', TPL_WHO].join('\n'),
    cintillo_hfc: ['TICKET: {TICKET}', TPL_HEAD + 'CONSULTA DE CINTILLOS HFC', 'PLANO: ', 'TAP:   X   SATURADO', TPL_WHO].join('\n'),
    cintillo_ftth: ['TICKET: {TICKET}', TPL_HEAD + 'CONSULTA DE CINTILLOS FTTH', 'PLANO: ', 'FAT    SATURADO', TPL_WHO].join('\n'),

    // ---- Derivación a PEXT · FTTH ----
    pext_ftth_sin: [
      'MESA MULTISKILL HITSS - DERIVACIÓN PEXT', 'SIN SERVICIO FTTH', 'N. TICKET: {TICKET}',
      'FAT: ', 'BORNE DE FAT: ', 'SERIE PON: ', 'POTENCIA ÓPTICA: ', 'DIRECCIÓN FAT: ', 'PLANO: ',
      'SOT derivada: ', 'CINTILLO CLI: ', 'CINTILLO REF: ', 'TÉCNICO: ', 'CONTRATA: ', 'RPC TEC: ', 'OBS: ', TPL_WHO
    ].join('\n'),
    pext_ftth_niveles: [
      'MESA MULTISKILL - DERIVACION PEXT', 'NIVELES FUERA DE RANGO', 'N. TICKET: {TICKET}',
      'ONT: ', 'PLANO: ', 'FAT: ', 'BORNE DE FAT: ', 'POTENCIA ÓPTICA: ', 'DIRECCIÓN DE FAT: ',
      'CINTILLO CLI: ', 'CINTILLO REF: ', 'ATIENDE EN DOMICILIO: ', 'TÉCNICO: ', 'CONTRATA: ', 'RPC TEC: ', 'OBS: ', TPL_WHO
    ].join('\n'),

    // ---- Derivación a PEXT · HFC ----
    pext_hfc_inter: [
      'MESA MULTISKILL - DERIVACION PEXT', 'PROBLEMAS DE INTERMITENCIA', 'N. TICKET: {TICKET}',
      'MAC CM:', 'Niveles TAP: Us= Ds=', 'Niveles CM: Us= Ds=', 'SNR: Us-Ds: ', 'Modulación: Us-Ds: ',
      'Atenuación: mts.', 'Ubicacion TAP:', 'TORRE: PISO:', 'Plano:', 'Valor TAP: ',
      'Cintillo CLI:', 'Cintillo REF:', 'OBS:'
    ].join('\n'),
    pext_hfc_sin: [
      'MESA MULTISKILL - DERIVACION PEXT', 'SIN SERVICIO HFC', 'N. TICKET: {TICKET}',
      'Tipo SOT:', 'CMTS:', 'VALOR TAP:', 'MAC:', 'NIVELES: US / DS', 'DIRECCIÓN TAP:', 'PLANO :',
      'Distrito:', 'TORRE: PISO:', 'CINTILLO CLI:', 'CINTILLO REF:', 'OBS:', TPL_WHO
    ].join('\n'),
    pext_hfc_catv: [
      'MESA MULTISKILL - DERIVACION PEXT', 'MALA SEÑAL CATV BASICO/DIGITAL', 'N. TICKET: {TICKET}',
      'IN BAND SNR = / SINGAL POWER=', 'FRECUENCIA INBAND=', 'ERRORES /CORRECCIONES=', 'CANAL TV PRUEBA=',
      'OBB SNR = / SINGAL POWER=', 'Valor TAP=', 'Ubicacion TAP=', 'TORRE= PISO=', 'Plano=',
      'Cintillo CLI=', 'Cintillo REF=', 'OBS:PRUEBA EN TAP IMAGEN PIXELEADO', TPL_WHO
    ].join('\n'),

    // ---- SOT Generación de Mantto ----
    mantto: [
      'MESA MULTISKILL HITSS - SOT GENERACION MANTTO', 'N. TICKET: {TICKET}', 'MOTIVO:', 'TECNICO:', 'CONTRATA:', TPL_WHO
    ].join('\n')
  };

  function tplLoadCustom() {
    try {
      const o = JSON.parse(localStorage.getItem(TPL_CUSTOM_KEY) || '{}');
      return (o && typeof o === 'object') ? o : {};
    } catch (e) { return {}; }
  }
  function tplSaveCustom(o) {
    try { localStorage.setItem(TPL_CUSTOM_KEY, JSON.stringify(o)); } catch (e) { }
  }
  function tplGetRaw(key) {
    const c = tplLoadCustom();
    return (typeof c[key] === 'string' && c[key].trim()) ? c[key] : (TPL_DEFAULTS[key] || '');
  }

  // Identificación del técnico y la contrata compartida entre PEXT FTTH
  // y SOT Generación Mantto. Un teléfono solo se usa si está etiquetado.
  function tplFtthContactFields(conversationText) {
    const text = String(conversationText || '');
    const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLocaleUpperCase('es-PE');
    const header = text.match(/\bhola\s*[,;:]?\s*soy\s+el\s+t[eé]cnico\s+([^\r\n]+?)\s+del\s+departamento\b/i);
    const contract = text.match(/\b(?:de\s+la\s+contrata|contrata)\s*:?\s*([^\r\n,]+?)(?=\s*,?\s*(?:necesito\s+ayuda|solicito\s+apoyo|para\s+gesti[oó]n|con\s+la\s+sot|\bregi[oó]n\s*:)|[\r\n]|$)/i);
    const phone = text.match(/\b(?:RPC\s*(?:TEC|T[EÉ]CNICO)?|TEL[EÉ]FONO\s*(?:DEL\s+)?T[EÉ]CNICO|CELULAR\s*(?:DEL\s+)?T[EÉ]CNICO|N[UÚ]MERO\s*(?:DEL\s+)?T[EÉ]CNICO)\s*[:=]\s*([+\d][\d\s()+.-]{5,22})/i);
    // Si no viene "RPC TEC" en el chat, usar el Teléfono de la ficha del contacto
    // actualmente visible. No confundir con "Teléfono alternativo" ni con el
    // número del canal de WhatsApp de la empresa.
    const readContactPhone = () => {
      const panel = document.querySelector('.jss184');
      if (!panel) return '';
      for (const label of panel.querySelectorAll('.jss191')) {
        if (label.textContent.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase() !== 'telefono') continue;
        const raw = (label.nextElementSibling?.textContent || '').trim();
        const digits = raw.replace(/\D/g, '');
        if (digits.length >= 9 && digits.length <= 15) return digits;
      }
      return '';
    };
    const labeledRpc = phone ? phone[1].trim().replace(/\s+/g, ' ') : '';
    return {
      tecnico: clean(header && header[1]),
      contrata: clean(contract && contract[1]),
      rpc: labeledRpc || readContactPhone()
    };
  }

  function tplFillFtthFields(key, rawText, context) {
    if (key !== 'pext_ftth_sin' && key !== 'pext_ftth_niveles' && key !== 'mantto') return rawText;
    const info = tplFtthContactFields(context);
    const obs = key === 'pext_ftth_sin' ? 'FAT SIN SERVICIO' : 'FAT CON NIVELES FUERA DE RANGO';
    return String(rawText).split('\n').map((line) => {
      const match = line.match(/^(\s*)(T[EÉ]CNICO|CONTRATA|RPC\s*TEC|OBS)\s*:\s*(.*)$/i);
      if (!match) return line;
      const field = match[2].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ');
      // Mantenimiento solo completa TECNICO y CONTRATA; MOTIVO permanece editable.
      if (key === 'mantto' && field !== 'TECNICO' && field !== 'CONTRATA') return line;
      const value = field === 'TECNICO' ? info.tecnico : field === 'CONTRATA' ? info.contrata : field === 'RPC TEC' ? info.rpc : obs;
      // Conservar cualquier valor preconfigurado en una plantilla personalizada.
      return match[3].trim() ? line : `${match[1]}${match[2]}: ${value}`.trimEnd();
    }).join('\n');
  }

  function tplBuild(key, ticket, name, context = '') {
    const raw = tplGetRaw(key).split('{TICKET}').join(ticket).split('{ASESOR}').join(name);
    return tplFillFtthFields(key, raw, context).toLocaleUpperCase('es-PE');
  }

  function tplGetName() {
    return advisorProfile?.name || '';
  }

  // Las plantillas se eligen por el Submotivo del formato y, cuando corresponde,
  // el Servicio define la operación específica. Los mensajes libres del chat no
  // constituyen por sí solos un nuevo submotivo.
  function tplTech(servicio, sub, full) {
    let tech = (servicio.match(/\b(hfc|ftth)\b/) || [])[1] || (sub.match(/\b(hfc|ftth)\b/) || [])[1];
    if (!tech && full) {
      const all = [...full.matchAll(/\b(hfc|ftth)\b/g)];
      if (all.length) tech = all[all.length - 1][1];
    }
    return tech || null;
  }

  // Tipo de trabajo indicado por "Servicio:". No se infiere del nombre del submotivo.
  function tplServiceKind(servicio) {
    if (/baja\s+de\s+accesorio/.test(servicio)) return 'baja_accesorio';
    if (/accesorio\s+adicional/.test(servicio)) return 'accesorio';
    if (/cambio\s+de\s+plan/.test(servicio)) return 'plan';
    if (/cambio\s+de\s+equipo/.test(servicio)) return 'equipo';
    if (/traslado\s+interno/.test(servicio)) return 'traslado_interno';
    if (/traslado\s+externo/.test(servicio)) return 'traslado';
    if (/entrega\s+mesh|registro\s+(?:de\s+)?repetidor(?:es)?/.test(servicio)) return 'entrega_mesh';
    return null;
  }

  // Selección basada en los campos del formato técnico.
  // Submotivos específicos admitidos: Reenvío, Consulta de cintillos,
  // Generación de Mantto y Derivación PEXT. Activaciones y Registro de Mesh
  // requieren la información de Servicio para distinguir variantes.
  // "Cambio de plan/equipo", "Traslado" y "Mesh" no se aceptan como
  // submotivos independientes para generar plantillas.
  function tplKeyFromText(sub, servicio, full) {
    if (!sub) return null;
    const kind = tplServiceKind(servicio);

    if (/reenvio/.test(sub)) return 'reenvio';
    if (/(?:generar|generacion)(?:\s+de)?(?:\s+sot)?\s+(?:mantto|manto|mantenimiento)/.test(sub)) return 'mantto';
    if (/derivacion\s+(?:a\s+)?pext|derivacion\s+a\s+planta\s+externa/.test(sub)) {
      const tech = tplTech(servicio, sub, full);
      return tech ? 'pext_' + tech : 'pext_?';
    }
    if (/consulta\s+de\s+cintillos?/.test(sub)) {
      const tech = tplTech(servicio, sub, full);
      if (tech === 'hfc') return 'cintillo_hfc';
      if (tech === 'ftth') return 'cintillo_ftth';
      return 'cintillo_?';
    }
    if (/registro\s+(?:de\s+)?(?:mesh|medh|repetidor(?:es)?)/.test(sub)) {
      if (kind === 'baja_accesorio') return 'desactivacion_mesh';
      // Registro de Mesh / Repetidor identifica la categoría incluso si
      // el campo Servicio usa un nombre diferente al de ENTREGA MESH.
      return 'mesh';
    }
    if (/activaciones?/.test(sub)) {
      switch (kind) {
        case 'plan': return 'plan';
        case 'equipo': return 'equipo';
        case 'traslado': return 'traslado';
        case 'traslado_interno': return 'traslado_interno';
        case 'accesorio':
        case 'entrega_mesh': return 'mesh';
        case 'baja_accesorio': return 'desactivacion_mesh';
        default: return 'activacion';
      }
    }
    return null;
  }

  // Opciones del combo de derivación según el grupo detectado
  function tplPextOptions(group) {
    if (group === 'pext_ftth') return TPL_PEXT.ftth;
    if (group === 'pext_hfc') return TPL_PEXT.hfc;
    return null;
  }

  let tplCache = { ticket: null, at: 0, key: null };

  // Texto de las solicitudes del técnico (historial por API + burbujas visibles del chat)
  function tplCollectText(sel) {
    let text = getApiCollectedTextForTicket(sel) || '';
    if (!/servicio\s*:/i.test(text) || !/sub\s*motivo\s*:\s*\S/i.test(text)) {
      try {
        const { minLeft, maxRight } = getChatColumnBounds();
        const nodes = document.querySelectorAll('[class*="message"], [class*="bubble"], [class*="chat"], p, div, span');
        for (const node of nodes) {
          if (isElementInOurOverlay(node)) continue;
          if (node.offsetParent === null) continue;
          const r = node.getBoundingClientRect();
          if (r.left < minLeft - 30 || r.left > maxRight) continue;
          const t = node.innerText || '';
          if (/(servicio|sub\s*motivo)\s*:/i.test(t)) text += '\n' + t;
        }
      } catch (e) { }
    }
    return text;
  }

  // El tipo de plantilla lo decide "Submotivo:"; "Servicio:" aporta FTTH/HFC (cintillos y PEXT)
  // y afina los submotivos genéricos. Se toma siempre la ÚLTIMA solicitud del chat.
  function tplDetect(sel) {
    const now = Date.now();
    if (tplCache.ticket === sel && now - tplCache.at < (tplCache.key ? 3000 : 150)) return tplCache.key;
    let key = null;
    let sot = '';
    try {
      const text = tplCollectText(sel);
      const lastOf = (re) => {
        const all = [...text.matchAll(re)];
        return all.length ? all[all.length - 1][1].trim() : '';
      };
      const servicio = shyNorm(lastOf(/(?<![\p{L}])servicio[ \t]*:[ \t]*([^\r\n]+)/giu));
      const sub = shyNorm(lastOf(/sub[ \t]*motivo[ \t]*:[ \t]*([^\r\n]+)/gi));
      key = lcRefineTemplate(tplKeyFromText(sub, servicio, ""), servicio, sub, text);
      const sots = [...text.matchAll(/SOT\s*[:#-]?\s*(\d{5,12})/gi)];
      sot = sots.length ? sots[sots.length - 1][1] : '';
    } catch (e) { }
    tplCache = { ticket: sel, at: now, key, sot };
    return key;
  }

  function tplSotFor(sel) {
    tplDetect(sel);
    return (tplCache.ticket === sel && tplCache.sot) || '';
  }

  // Copia texto al portapapeles (con respaldo para páginas sin permiso directo)
  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) { }
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  // Reconocimiento inmediato: se llama apenas llega algo del ticket (al abrirlo, al llegar
  // el historial, el contexto de la persona o un mensaje en vivo), sin esperar el tic de 1 s.
  let tplKickTimer = null;
  function tplKickSoon() {
    if (tplKickTimer) return;
    tplKickTimer = setTimeout(() => {
      tplKickTimer = null;
      try {
        if (isDisabledInThisTab) return;
        const sel = reduxSelectedTicketNum || getCurrentTicketNumber() || null;
        if (!sel) return;
        const f = shyEnsureForm(sel);
        if (!f) return;
        tplCache = { ticket: null, at: 0, key: null };
        tplAutoFill(f);
        shyRender();
      } catch (e) { }
    }, 40);
  }

  // Reconoce plantillas predeterminadas que hayan quedado almacenadas de otra
  // prueba / sesión con el mismo número de ticket. Solo considera un formato
  // generado EXACTAMENTE por la extensión; los cambios manuales se respetan.
  function tplIsKnownGeneratedText(f) {
    const current = String(f?.obs || '').trim();
    if (!current || !f?.ticketnum) return false;
    const name = tplGetName();
    return TPL_DEFS.some(({ key }) =>
      current === tplBuild(key, f.ticketnum, name).trim()
    );
  }

  // Al entrar el ticket, reconoce el tipo (Servicio/Submotivo) y deja la plantilla
  // correspondiente DENTRO del editor. Respeta las ediciones manuales y evita
  // conservar un formato PEXT de una prueba anterior al abrir Reenvío de señal.
  function tplAutoFill(f) {
    if (!f || f.motivo === 'irrelevante' || f.obsEdited || f.state === 'closed' || f.state === 'closing') return;
    const isPreviousGenerated = tplIsKnownGeneratedText(f);
    if (String(f.obs || '').trim() && !f.obsAuto && !isPreviousGenerated) return;
    const name = tplGetName();
    const key = tplResolvedKey(f);
    if (!key) return;

    const text = tplBuild(key, f.ticketnum, name, (key.startsWith('pext_ftth_') || key === 'mantto') ? tplCollectText(f.ticketnum) : '');
    if (text && text !== f.obs) {
      f.obs = text; f.obsAuto = true; f.obsDirty = true;
      shySaveDraft(f); f.updated = Date.now(); shySave();
    }
  }

  // Muestra el combo "Tipo de derivación" solo cuando el ticket es una derivación a PEXT
  function tplRenderPext(f) {
    const wrap = document.getElementById('tpl-pext-wrap');
    const sel = document.getElementById('tpl-pext-select');
    if (!wrap || !sel) return;
    const group = f ? tplDetect(f.ticketnum) : null;
    const isPext = Boolean(f && lcCanEditFields(f) && ['pext_ftth','pext_hfc','pext_?'].includes(group));
    wrap.style.display = isPext ? 'block' : 'none';
    if (!isPext) return;
    if (sel.dataset.group !== group) {
      sel.dataset.group = group;
      sel.innerHTML = '';
      const add = (parent, value, text) => {
        const o = document.createElement('option');
        o.value = value; o.textContent = text; parent.appendChild(o);
      };
      add(sel, '', 'Selecciona el tipo de derivación…');
      const single = tplPextOptions(group);
      if (single) single.forEach((o) => add(sel, o.key, o.label));
      else [['FTTH', TPL_PEXT.ftth], ['HFC', TPL_PEXT.hfc]].forEach(([n, list]) => {
        const g = document.createElement('optgroup'); g.label = n;
        list.forEach((o) => add(g, o.key, o.label));
        sel.appendChild(g);
      });
      const techEl = document.getElementById('tpl-pext-tech');
      if (techEl) techEl.textContent = group === 'pext_ftth' ? 'FTTH' : group === 'pext_hfc' ? 'HFC' : '';
    }
    if (document.activeElement !== sel) sel.value = f.pextType || '';
    if (sel.value !== (f.pextType || '')) sel.value = '';
  }

  // Autorizaciones: numeración independiente por asesor y fecha de Perú.
  // Para cambiar de equipo: importar respaldo de contadores o indicar cuántos
  // códigos se confirmaron hoy. No contiene datos de tickets ni de clientes.
  const AUTH_ADVISOR_KEY = 'lc_auth_advisor_id_v1';
  const AUTH_SEQUENCE_KEY = 'lc_auth_issued_v1'; // solo lectura para migración antigua
  const AUTH_DAILY_KEY = 'lc_auth_daily_counters_v2';
  const AUTH_REASONS = [
    'EQUIPO CON DAÑO FISICO', 'EQUIPO NO REGISTRA',
    'EQUIPO CON INTERMITENCIA', 'EQUIPO NO ENGANCHA',
    'CAMBIO A DOCSIS 3.0 A 3.1', 'SOT DE MANTO GENERADA'
  ];

  function authDailySlot(advisor = authAdvisorId(), day = authTodayPeru()) {
    return `${advisor.toUpperCase()}|${day}`;
  }
  function authDailyData() {
    try {
      const parsed = JSON.parse(localStorage.getItem(AUTH_DAILY_KEY) || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (e) { return {}; }
  }
  function authWriteDaily(data) {
    localStorage.setItem(AUTH_DAILY_KEY, JSON.stringify(data));
  }
  function authReadSequence() {
    const saved = Number(authDailyData()[authDailySlot()] || 0);
    return Number.isSafeInteger(saved) && saved >= 0 ? saved : 0;
  }
  function authWriteSequence(n) {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('Contador inválido');
    const data = authDailyData();
    data[authDailySlot()] = n;
    authWriteDaily(data);
  }
  function authIssuedNumber(f) {
    if (Number.isSafeInteger(f?.authSequenceNumber) && f.authSequenceNumber > 0) return f.authSequenceNumber;
    const match = String(f?.authCode || '').match(/^(\d+)(?=[A-Z])/);
    return match ? Number(match[1]) : null;
  }
  function authReleaseLatest(f) {
    const issued = authIssuedNumber(f);
    // Una anulación de días anteriores nunca altera la secuencia actual.
    if (!f?.authCode || !String(f.authCode).includes(authTodayPeru()) ||
        !Number.isSafeInteger(issued) || issued <= 0 || authReadSequence() !== issued) return false;
    for (const other of closureFormsByTicket.values()) {
      if (other !== f && !other.authVoided && authIssuedNumber(other) === issued &&
          String(other.authCode || '').includes(authTodayPeru())) return false;
    }
    try { authWriteSequence(issued - 1); return authReadSequence() === issued - 1; }
    catch (e) { return false; }
  }

  function authMigrateLegacy() {
    // Si se detectan códigos del día en tickets aún guardados, migra el máximo
    // al nuevo contador sin asumir que una secuencia antigua pertenece a hoy.
    const data = authDailyData(), slot = authDailySlot();
    if (Object.prototype.hasOwnProperty.call(data, slot)) return;
    let max = 0;
    const day = authTodayPeru(), advisor = authAdvisorId();
    for (const f of closureFormsByTicket.values()) {
      if (f.authCode && String(f.authCode).includes(advisor + day))
        max = Math.max(max, authIssuedNumber(f) || 0);
    }
    if (max > 0) { data[slot] = max; try { authWriteDaily(data); } catch (e) {} }
  }

  function authAdvisorId() {
    return advisorProfile?.account || '';
  }

  function authTodayPeru() {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric'
    }).formatToParts(new Date());
    const pick = (t) => parts.find((x) => x.type === t)?.value || '';
    return pick('day') + pick('month') + pick('year');
  }

  function authFormatCode(n) {
    return `${n}${authAdvisorId()}${authTodayPeru()}${n % 2 ? 'A' : 'B'}`;
  }

  function authBuildTemplate(code, removeMac, installMac, reason, isMantto = false, ticket = '') {
    const lines = [
      ...(ticket ? ['TICKET: ' + ticket] : []),
      'MESA MULTISKILL HITSS - CODIGO AUTORIZACION',
      'SE AUTORIZA CÓDIGO: ' + code,
      'SN/MAC A RETIRAR:', removeMac
    ];
    // Mantenimiento solo retira el equipo: no se solicita ni imprime instalación.
    if (!isMantto) lines.push('SN/MAC A INSTALAR:', installMac);
    lines.push('MOTIVO: ' + reason, 'REALIZADO POR: ' + (tplGetName()));
    return lines.join('\n').toLocaleUpperCase('es-PE');
  }

  function tplRenderAuth(f) {
    const wrap = document.getElementById('sy-auth-wrap');
    const modal = document.getElementById('sy-auth-modal');
    if (!wrap || !modal) return;
    const eligible = Boolean(f && ['reenvio', 'mantto'].includes(tplResolvedKey(f))); 
    wrap.style.display = eligible ? 'block' : 'none';
    const disabled = !eligible || f.state === 'closed' || f.state === 'closing';
    const openButton = document.getElementById('sy-auth-open');
    if (openButton) openButton.disabled = disabled;
    const restoreButton = document.getElementById('sy-auth-mantto-restore');
    const isMantto = eligible && tplResolvedKey(f) === 'mantto';
    if (restoreButton) {
      restoreButton.style.display = isMantto && f.authCode && !f.authVoided ? 'block' : 'none';
      restoreButton.disabled = disabled;
    }
    const installWrap = document.getElementById('sy-auth-install-wrap');
    if (installWrap) installWrap.style.display = isMantto ? 'none' : 'block';
    if (!eligible) {
      modal.style.display = 'none'; modal.dataset.ticket = '';
      const voidDialog = document.getElementById('sy-auth-void-dialog');
      if (voidDialog) { voidDialog.style.display = 'none'; voidDialog.dataset.ticket = ''; }
      return;
    }
    const voidDialog = document.getElementById('sy-auth-void-dialog');
    if (voidDialog && voidDialog.style.display !== 'none' && voidDialog.dataset.ticket !== String(f.ticketnum)) {
      voidDialog.style.display = 'none'; voidDialog.dataset.ticket = '';
    }
    const info = document.getElementById('sy-auth-info');
    const voidBtn = document.getElementById('sy-auth-void');
    if (voidBtn) voidBtn.style.display = f.authCode && !f.authVoided ? 'block' : 'none';
    if (info) {
      info.textContent = '';
      info.style.display = 'none';
    }
  }

  function authIdentifier(raw) {
    let value = String(raw).trim().toUpperCase().replace(/^[\s:"']+|[\s"']+$/g,'');
    value = value.replace(/^(?:(?:D\s*-\s*)?S\s*[/.]?\s*N|SERIAL(?:\s+NUMBER)?|SERIE(?:\s+(?:ONT|REPETIDOR))?|C[M]?[\s-]*MAC|MAC|U\.?A\.?)[\s.:=#-]+/, '').replace(/^[\s:"']+|[\s"']+$/g, '');
    if (/^(?:[\dA-F]{2}[:-]){5}[\dA-F]{2}$|^(?:[\dA-F]{4}\.){2}[\dA-F]{4}$/.test(value)) return value.replace(/[:.-]/g,'');
    return /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(value) ? value : '';
  }

  function authRepeaterModel(raw, type = '') {
    const id = authIdentifier(raw);
    if (/^ZTEY[A-Z0-9-]{3,}$/.test(id)) return 'ZXHN H3601P';
    // Una serie Huawei también puede ser de una ONT: solo sugerir K562E-10 en un campo de repetidor.
    if (type === 'REPETIDOR' && /^(?:4[A-Z0-9]{6,22}|HWTC[A-Z0-9]{6,19})$/.test(id)) return 'K562E-10';
    return '';
  }

  function authShortRepeaterName(label) {
    return (/\bZXHN\s+H3601P\b/i.test(label) ? 'ZXHN H3601P' :
      /\bK562E-10\b/i.test(label) ? 'K562E-10' : String(label || ''));
  }

  function lcRepeaterFieldText(raw) {
    const value = String(raw || '').trim();
    const [series, ...suffix] = value.split(/\s+\/\s+/);
    const id = authIdentifier(series);
    if (!id) return value;
    const model = authRepeaterModel(id, 'REPETIDOR') || authShortRepeaterName(suffix.join(' / '));
    return model ? id + ' / ' + model : value;
  }

  function formattedCableMac(raw) {
    const id = authIdentifier(raw);
    return /^[A-F0-9]{12}$/.test(id) ? id.match(/../g).join(':') : '';
  }

  function initMacConverter(catalog) {
    const panel = document.getElementById('sy-mac-panel');
    const toggle = document.getElementById('sy-mac-toggle');
    const input = panel.querySelector('input');
    const status = panel.querySelector('[role="status"]');
    const rows = [...panel.querySelectorAll('.sy-mac-row')];
    const handle = panel.querySelector('header');
    let position;
    let drag;
    function place(x, y) {
      position = {
        x: Math.max(0, Math.min(x, innerWidth - panel.offsetWidth)),
        y: Math.max(0, Math.min(y, innerHeight - panel.offsetHeight))
      };
      panel.style.left = position.x + 'px';
      panel.style.top = position.y + 'px';
    }
    function show(open) {
      if (open) {
        panel.showPopover();
        const anchor = (toggle.closest('.sy-tool-row') || toggle).getBoundingClientRect();
        place(position?.x ?? anchor.left - panel.offsetWidth - 8, position?.y ?? anchor.top);
      } else {
        panel.hidePopover();
      }
      toggle.setAttribute('aria-expanded', String(open));
      (open ? input : toggle).focus();
    }
    toggle.onclick = () => show(!panel.matches(':popover-open'));
    handle.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary || event.target.closest('button')) return;
      drag = { id: event.pointerId, x: event.clientX - position.x, y: event.clientY - position.y };
      handle.setPointerCapture(event.pointerId);
    };
    handle.onpointermove = event => {
      if (drag?.id === event.pointerId) place(event.clientX - drag.x, event.clientY - drag.y);
    };
    handle.onlostpointercapture = () => { drag = null; };
    window.addEventListener('resize', () => {
      if (position && panel.matches(':popover-open')) place(position.x, position.y);
    });
    panel.onkeydown = event => {
      if (event.key === 'Escape') { event.stopPropagation(); show(false); }
    };
    panel.querySelector('[data-close]').onclick = () => show(false);
    function render(values = []) {
      rows.forEach((row, i) => {
        row.querySelector('input').value = values[i] || '';
        row.querySelector('button').disabled = !values[i];
      });
      status.textContent = '';
    }
    rows.forEach(row => {
      row.querySelector('button').onclick = async () => {
        const field = row.querySelector('input');
        try {
          await navigator.clipboard.writeText(field.value);
          status.textContent = field.getAttribute('aria-label') + ' copiado';
        } catch {
          field.select();
          status.textContent = 'Presiona Ctrl+C para copiar';
        }
      };
    });
    input.oninput = () => render();
    panel.querySelector('[data-clear]').onclick = () => { input.value = ''; render(); input.focus(); };
    panel.onsubmit = event => {
      event.preventDefault();
      const mac = formattedCableMac(input.value);
      if (!mac) { render(); status.textContent = 'Ingresa una C MAC de 12 caracteres hexadecimales'; return; }
      const hex = mac.replace(/:/g, '');
      const model = catalog.ouiHfc[hex.slice(0, 6)];
      function offset(n) {
        const value = (BigInt('0x' + hex) + BigInt(n)) & 0xffffffffffffn;
        return formattedCableMac(value.toString(16).padStart(12, '0'));
      }
      input.value = mac;
      render([mac, model, offset(1), offset(/infinity\s*601/i.test(model || '') ? 3 : 2)]);
      if (!model) status.textContent = 'Modelo desconocido. WAN calculada con la regla general (+2).';
    };
    render();
  }

  function authEquipmentList(container, catalog, allowOcr = false) {
    const types = {
      EMTA: [...new Set(catalog.modelos.hfc.flatMap(x => x.split(' / ')))],
      ONT: catalog.modelos.ftth,
      'DECO IPTV': catalog.decos.iptv,
      'DECO HFC': catalog.decos.hfc,
      REPETIDOR: [...new Set(['ZXHN H3601P', 'K562E-10', ...(catalog.repetidores || []).map(authShortRepeaterName)])]
    };
    const rows = document.createElement('div');
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'sy-auth-equipment-add';
    add.textContent = container.dataset.addLabel || (container.id.endsWith('remove') ? '+ Retiro' : '+ Instalación');
    container.append(rows, add);
    function suggest(raw) {
      const id = authIdentifier(raw);
      const mac = id.replace(/[:.\s-]/g,'');
      const hit = /^[A-F0-9]{12}$/.test(mac) && catalog.ouiHfc[mac.slice(0,6)];
      if (hit) return ['EMTA',hit.split(' / ')];
      if (/^M[A-Z0-9-]*$/.test(id)) return ['DECO HFC', []];
      const repeater = authRepeaterModel(id);
      if (repeater) return ['REPETIDOR',[repeater]];
      if (/^ZTEATV/.test(id)) return ['DECO IPTV', ['B866V2','B866V2-H']];
      if (/^GZ/.test(id)) return ['DECO IPTV', ['SEI800AMXPE']];
      if (/^(?:HWTC|48575443)/.test(id)) return ['ONT',catalog.ontHuawei];
      if (/^(?:ZTEG|5A544547)/.test(id)) return ['ONT',catalog.ontZte];
      return ['',[]];
    }
    function addRow() {
      const row = document.createElement('div');
      row.className = 'sy-auth-equipment-row';
      row.innerHTML = '<input class="sy-auth-input" aria-label="Serie o MAC" placeholder="Serie o MAC" autocomplete="off" spellcheck="false"><select class="tpl-select" aria-label="Tipo de equipo"></select><select class="tpl-select" aria-label="Modelo del equipo"></select><button type="button" aria-label="Quitar este equipo">Quitar</button>';
      const [serial,type,model,remove] = row.children;
      const ua = document.createElement('input');
      ua.className = 'sy-auth-input';
      ua.placeholder = 'UA del deco HFC';
      ua.setAttribute('aria-label',ua.placeholder);
      serial.after(ua);
      function showDecoFields() {
        ua.hidden = type.value !== 'DECO HFC';
        serial.placeholder = type.value === 'DECO HFC' ? 'Serie del deco HFC' : 'Serie o MAC';
      }
      function clean(input) {
        const normalized = authIdentifier(input.value);
        if (normalized) input.value = normalized;
      }
      serial.onblur = () => {
        clean(serial);
        if (type.value === 'EMTA' || !type.value) serial.value = formattedCableMac(serial.value) || serial.value;
      };
      ua.onblur = () => clean(ua);
      type.add(new Option('Detectar tipo',''));
      Object.keys(types).forEach(k => type.add(new Option(k,k)));
      let pinned = false;
      function update() {
        const [detected,hits] = suggest(serial.value);
        const zte = authRepeaterModel(serial.value);
        if (zte) {
          if (type.value !== 'REPETIDOR') pinned = false;
          type.value = 'REPETIDOR';
        } else if (!pinned) {
          type.value = detected;
        }
        showDecoFields();
        const options = types[type.value] || [];
        const previousModel = model.value;
        const repeater = type.value === 'REPETIDOR' ? authRepeaterModel(serial.value, type.value) : '';
        model.replaceChildren(new Option('Elegir modelo',''));
        options.forEach(k => model.add(new Option(k,k)));
        model.add(new Option('Modelo sin identificar','SIN IDENTIFICAR'));
        if (repeater) model.value = repeater;
        else if (type.value === 'REPETIDOR' && options.includes(previousModel)) model.value = previousModel;
        else if (detected === type.value && hits.length === 1) model.value = hits[0];
        if (detected === type.value && hits.length > 1) model.options[0].text = 'Posibles: '+hits.join(' / ');
      }
      serial.oninput = () => {
        if (/^\s*U\.?A\.?\s*[:=#]/i.test(serial.value) && authIdentifier(serial.value)) {
          type.value = 'DECO HFC'; pinned = true;
          ua.value = authIdentifier(serial.value); serial.value = '';
        }
        const mac = formattedCableMac(serial.value);
        if (mac && (type.value === 'EMTA' || suggest(serial.value)[0] === 'EMTA')) serial.value = mac;
        else {
          const id = authIdentifier(serial.value);
          if (id && id !== serial.value.trim().toUpperCase()) serial.value = id;
        }
        update();
      };
      type.onchange = () => { pinned = !!type.value; update(); };
      remove.onclick = () => { row.remove(); if (!rows.children.length) addRow(); };
      if (allowOcr) {
        const scan=document.createElement('button');scan.type='button';scan.className='sy-template-ocr';scan.textContent='🎯 Escanear';scan.setAttribute('aria-pressed','false');scan.title='Selecciona una foto del chat (Esc para cancelar)';
        scan.onclick=()=>lcOpenOcr(serial,type.value==='EMTA'?'MAC':type.value?'Serie':'equipo',ua,scan);row.append(scan);
      }
      rows.append(row);
      update();
      return serial;
    }
    add.onclick = () => addRow().focus();
    for (const ev of ['keydown','keypress','keyup']) container.addEventListener(ev,e=>e.stopPropagation());
    return {
      reset() { rows.replaceChildren(); addRow(); },
      read(silent = false) {
        const lines = [];
        for (const row of rows.children) {
          const [serial,ua,type,model] = row.children;
          const deco = type.value.startsWith('DECO');
          const idField = type.value === 'DECO HFC' ? ua : serial;
          const id = authIdentifier(idField.value);
          const repeatModel = authRepeaterModel(serial.value, type.value);
          const missing = !type.value ? type : !model.value && !repeatModel ? model : null;
          if (missing || !id) { if(silent)continue; (missing || idField).focus(); return ''; }
          if (deco) {
            const sn = authIdentifier(serial.value);
            if (type.value === 'DECO HFC' && !sn) { if(silent)continue; serial.focus(); return ''; }
            const parts = type.value === 'DECO HFC' ? [sn, id, model.value] : [sn,model.value];
            lines.push('DECO: '+parts.join(' / '));
          } else {
            lines.push(type.value+': '+(type.value === 'EMTA' ? formattedCableMac(id) || id : id)+' / '+(type.value === 'REPETIDOR' ? repeatModel || model.value : model.value));
          }
        }
        return lines.join('\n');
      }
    };
  }

  function authInit() {
    const get = (id) => document.getElementById(id);
    authMigrateLegacy();
    const counterPanel = get('sy-auth-counter-panel');
    get('sy-auth-counter-toggle')?.addEventListener('click', () => {
      counterPanel.style.display = counterPanel.style.display === 'none' ? 'block' : 'none';
      get('sy-auth-counter-toggle').setAttribute('aria-expanded', String(counterPanel.style.display !== 'none'));
      const resetConfirm = get('sy-auth-counter-reset-confirm');
      if (resetConfirm) resetConfirm.style.display = 'none';
      authRefreshCounters();
    });
    const resetConfirm = get('sy-auth-counter-reset-confirm');
    const hideResetConfirm = () => { if (resetConfirm) resetConfirm.style.display = 'none'; };
    get('sy-auth-counter-reset')?.addEventListener('click', () => {
      if (resetConfirm) resetConfirm.style.display = 'block';
    });
    get('sy-auth-counter-reset-cancel')?.addEventListener('click', hideResetConfirm);
    get('sy-auth-counter-reset-accept')?.addEventListener('click', () => {
      try { authWriteSequence(0); }
      catch (e) { showToast('No se pudo reiniciar el contador', 'warning'); return; }
      authRefreshCounters(); authUpdatePreview(); hideResetConfirm();
      showToast('Contador diario reiniciado. Próximo código: 1', 'info');
    });
    get('sy-auth-counter-save')?.addEventListener('click', () => {
      const input = get('sy-auth-counter-used');
      const used = Number(input.value);
      if (!/^\d+$/.test(input.value.trim()) || !Number.isSafeInteger(used) || used > 1000000000) {
        showToast('Indica una cantidad válida de códigos usados hoy', 'warning'); return;
      }
      const previousCount = authReadSequence();
      // Ajuste manual explícito: permite aumentar y disminuir la secuencia diaria.
      // El asesor debe verificar que los números recuperados no se hayan comunicado.
      try { authWriteSequence(used); }
      catch (e) { showToast('No se pudo guardar el contador', 'warning'); return; }
      authRefreshCounters(); authUpdatePreview();
      showToast(used < previousCount
        ? `Contador reducido a ${used}; próximo código ${used + 1}. Verifica que no se haya utilizado antes.`
        : `Contador del día: ${used}; el próximo será ${used + 1}`,
        used < previousCount ? 'warning' : 'info');
    });
    function authRefreshCounters() {
      const today = get('sy-auth-counter-day');
      const used = get('sy-auth-counter-used');
      if (today) today.textContent = `${authTodayPeru().slice(0,2)}/${authTodayPeru().slice(2,4)}/${authTodayPeru().slice(4)} · ${authAdvisorId()}`;
      if (used) used.value = String(authReadSequence());
    }
    authRefreshCounters();
    const reason = get('sy-auth-reason');
    if (reason) {
      AUTH_REASONS.forEach((value) => {
        const o = document.createElement('option'); o.value = value; o.textContent = value; reason.appendChild(o);
      });
      const other = document.createElement('option'); other.value = 'OTHER';
      other.textContent = 'Otro / Agregar motivo manualmente…'; reason.appendChild(other);
      reason.addEventListener('change', () => {
        get('sy-auth-other-wrap').style.display = reason.value === 'OTHER' ? 'block' : 'none';
      });
    }
    const current = () => {
      const id = reduxSelectedTicketNum || getCurrentTicketNumber() || null;
      return id ? shyEnsureForm(id) : null;
    };
    const catalog = {"modelos": {"hfc": ["CGA2121 CM", "F@ST3686 CM", "FAST3686V2.2 CM", "FAST3890V3 CM", "Infinity601 CM", "TG2482AL CM", "TG3442A CM", "CGA4233CLP2 CM", "TC7300 / DPC3940L", "TC7300", "DPC3940L", "TG862A", "TG862G", "TG1662G / TG862G", "TG1672G / TG862G", "DPC3928S", "DPQ3925"], "ftth": ["HG8145V5", "F6600PV9.0.12", "F680V6.0.08", "HG8145X6-10", "HG8145X6-13", "HG8245W5-6T", "F@ST5670v2"]}, "ouiHfc": {"109397": "TG2482AL CM", "184859": "Infinity601 CM", "207355": "TG862G", "302478": "F@ST3686 CM", "407009": "TG862G", "482952": "FAST3890V3 CM", "509551": "TG2482AL CM", "589043": "F@ST3686 CM", "601971": "TG1662G / TG862G", "786559": "F@ST3686 CM", "CC00F1": "FAST3890V3 CM", "D0CF0E": "FAST3890V3 CM", "20B82B": "FAST3890V3 CM", "7C1689": "FAST3890V3 CM", "4C195D": "FAST3890V3 CM", "E4C0E2": "FAST3890V3 CM", "C4EB41": "FAST3890V3 CM", "E8D2FF": "FAST3890V3 CM", "ECBEDD": "FAST3890V3 CM", "F8084F": "FAST3890V3 CM", "D06EDE": "FAST3890V3 CM", "2C79D7": "FAST3890V3 CM", "65FD96": "FAST3686V2.2 CM", "3C585D": "FAST3686V2.2 CM", "B0FC88": "FAST3686V2.2 CM", "5447CC": "FAST3686V2.2 CM", "C03C04": "F@ST3686 CM", "506F0C": "FAST3686V2.2 CM", "345D9E": "FAST3686V2.2 CM", "C1689C": "FAST3686V2.2 CM", "D833B7": "FAST3686V2.2 CM", "64FD96": "FAST3686V2.2 CM", "8CFDDE": "FAST3686V2.2 CM", "44D454": "FAST3686V2.2 CM", "981E19": "FAST3686V2.2 CM", "3093BC": "FAST3686V2.2 CM", "582FF7": "FAST3686V2.2 CM", "E8ADA6": "FAST3686V2.2 CM", "700B01": "FAST3686V2.2 CM", "D05794": "FAST3686V2.2 CM", "5CB13E": "FAST3686V2.2 CM", "A86ABB": "FAST3686V2.2 CM", "6CBAB8": "FAST3686V2.2 CM", "A08E78": "F@ST3686 CM", "A039EE": "FAST3686V2.2 CM", "AC3B77": "FAST3686V2.2 CM", "AC4CA5": "CGA2121 CM", "F8D2AC": "CGA2121 CM", "D4E2CB": "CGA2121 CM", "B85E71": "CGA2121 CM", "B8A535": "CGA2121 CM", "10A793": "CGA2121 CM", "1C9ECC": "CGA4233CLP2 CM", "ECA81F": "CGA2121 CM", "8C6A8D": "CGA2121 CM", "4075C3": "CGA2121 CM", "989D5D": "CGA2121 CM", "484BD4": "CGA2121 CM", "E4BFFA": "CGA2121 CM", "08A7C0": "CGA2121 CM", "441C12": "CGA2121 CM", "8417EF": "CGA2121 CM", "5C7695": "CGA2121 CM", "10C25A": "CGA2121 CM", "80D04A": "CGA2121 CM", "383FB3": "CGA2121 CM", "889E68": "CGA2121 CM", "A0FF70": "CGA2121 CM", "705A9E": "TC7300 / DPC3940L", "FC528D": "TC7300", "F44B2A": "DPC3940L", "1C937C": "TG3442A CM", "8C763F": "TG3442A CM", "D46C6D": "TG3442A CM", "10E177": "TG3442A CM", "F8790A": "TG3442A CM", "C09435": "TG3442A CM", "ECA940": "TG2482AL CM", "A8705D": "TG3442A CM", "ACDB48": "TG3442A CM", "50A5DC": "TG2482AL CM", "189C27": "TG2482AL CM", "90C792": "TG2482AL CM", "8871B1": "TG2482AL CM", "901ACA": "TG2482AL CM", "9CC8FC": "TG2482AL CM", "FCAE34": "TG2482AL CM", "948FCF": "TG2482AL CM", "748A0D": "TG2482AL CM", "D43FCB": "TG2482AL CM", "C863FC": "TG2482AL CM", "F0AF85": "TG2482AL CM", "8C61A3": "TG2482AL CM", "D4AB82": "TG2482AL CM", "704FB8": "TG2482AL CM", "3C0461": "TG2482AL CM", "A811FC": "TG2482AL CM", "F8F532": "TG2482AL CM", "4C1265": "TG2482AL CM", "8C09F4": "TG862A", "C83FB4": "TG1672G / TG862G", "384C90": "TG862G", "ACEC80": "TG862G", "BCCAB5": "TG862G", "14ABF0": "TG862G", "E8ED05": "TG862G", "986B3D": "TG862G", "083E0C": "TG862G", "14CFE2": "TG862G", "E83EFC": "TG862G", "78719C": "TG862A", "94E8C5": "TG862A", "ACB313": "TG862A", "D40598": "TG862A", "481D70": "DPC3928S", "105F49": "DPQ3925"}, "decos": {"iptv": ["B866V2", "B866V2-H", "SEI800AMXPE"], "hfc": ["DCX525", "DTA 101", "DCX700"]}, "ontHuawei": ["HG8145V5", "HG8145X6-10", "HG8145X6-13", "HG8245W5-6T"], "ontZte": ["F6600PV9.0.12", "F680V6.0.08"], "repetidores": ["ZXHN H3601P", "K562E-10"]};
    lcModes.catalog=catalog; lcModes.rendered='';
    initMacConverter(catalog);
    const retire = authEquipmentList(get("sy-auth-remove"), catalog, true);
    const install = authEquipmentList(get("sy-auth-install"), catalog, true);
    get('sy-auth-open')?.addEventListener('click', () => {
      authMigrateLegacy();
      const f = current();
      if (!f || !['reenvio', 'mantto'].includes(tplResolvedKey(f)) || f.state === 'closed' || f.state === 'closing') return;
      const modal = get('sy-auth-modal');
      modal.dataset.ticket = f.ticketnum;
      retire.reset();
      install.reset();
      get('sy-auth-other').value = '';
      reason.value = AUTH_REASONS[0];
      get('sy-auth-other-wrap').style.display = 'none';
      modal.style.display = 'block';
      authUpdatePreview();
    });
    const cancel = () => { get('sy-auth-modal').style.display = 'none'; get('sy-auth-modal').dataset.ticket = ''; };
    get('sy-auth-cancel')?.addEventListener('click', cancel);
    ['sy-auth-other'].forEach((id) => {
      const el = get(id);
      if (!el) return;
      el.addEventListener('input', () => { el.value = el.value.toLocaleUpperCase('es-PE'); });
      ['keydown', 'keyup', 'keypress'].forEach((ev) => el.addEventListener(ev, (e) => e.stopPropagation()));
    });
    get('sy-auth-create')?.addEventListener('click', () => {
      const f = current(); const modal = get('sy-auth-modal');
      if (!f || String(f.ticketnum) !== modal.dataset.ticket || !['reenvio', 'mantto'].includes(tplResolvedKey(f))) return;
      if (f.state === 'closed' || f.state === 'closing') return;
      const removeMac = retire.read();
      const isMantto = tplResolvedKey(f) === 'mantto';
      const installMac = isMantto ? '' : install.read();
      const reasonText = (reason.value === 'OTHER' ? get('sy-auth-other').value : reason.value).trim().toUpperCase();
      if (!authAdvisorId() || !/^[A-Z0-9]+$/.test(authAdvisorId())) {
        showToast('Configura un código de asesor válido', 'warning'); return;
      }
      if (!removeMac || (!isMantto && !installMac) || !reasonText) {
        showToast('Completa serie/MAC, tipo y modelo de cada fila y el motivo', 'warning'); return;
      }
      // Mantto se autocompleta inicialmente. Resguardar ese borrador antes de
      // sustituirlo por autorización, para que se puedan usar ambas plantillas.
      if (f.obsEdited && f.obs.trim() && !window.confirm('¿Reemplazar el texto actual por la autorización?')) return;
      if (isMantto && !String(f.obs || '').includes('MESA MULTISKILL HITSS - CODIGO AUTORIZACION')) {
        f.manttoSavedText = f.obs || '';
      }
      // Confirmar consume la siguiente secuencia. Cancelar el formulario no consume nada.
      const next = authReadSequence() + 1;
      const code = authFormatCode(next);
      const template = authBuildTemplate(code, removeMac, installMac, reasonText, isMantto, f.ticketnum);
      try {
        authWriteSequence(next);
      } catch (e) { showToast('No se pudo guardar la secuencia; no se generó el código', 'warning'); return; }
      f.authCode = code; f.authVoided = false; f.authSequenceNumber = next; f.authReclaimed = false;
      if (isMantto) {
        // Mantto: mostrar AMBAS plantillas en el mismo recuadro.
        const manttoText = String(f.manttoSavedText || '').trim() ||
          tplBuild('mantto', f.ticketnum, tplGetName(), tplCollectText(f.ticketnum));
        f.obs = manttoText.trimEnd() + '\n\n' + template;
      } else {
        f.obs = template;
      }
      f.obsEdited = true; f.obsAuto = false; f.obsDirty = true;
      f.updated = Date.now(); shySave();
      cancel(); shyRender();
      showToast('Autorización preparada en el editor. Revisa antes de enviar.', 'info');
    });
    // Volver a la plantilla de mantenimiento en el MISMO recuadro de editor.
    get('sy-auth-mantto-restore')?.addEventListener('click', () => {
      const f = current();
      if (!f || tplResolvedKey(f) !== 'mantto' || f.state === 'closed' || f.state === 'closing') return;
      const previous = String(f.manttoSavedText || '').trim();
      f.obs = previous || tplBuild('mantto', f.ticketnum, tplGetName(), tplCollectText(f.ticketnum));
      f.obsEdited = true; f.obsAuto = false; f.obsDirty = true;
      f.updated = Date.now(); shySave(); shyRender();
    });
    // Confirmación en el propio panel de LUCARIO: no usar window.confirm.
    const voidDialog = get('sy-auth-void-dialog');
    const closeVoidDialog = () => {
      if (!voidDialog) return;
      voidDialog.style.display = 'none';
      voidDialog.dataset.ticket = '';
      voidDialog.dataset.code = '';
    };
    get('sy-auth-void')?.addEventListener('click', () => {
      const f = current();
      if (!f || !f.authCode || f.authVoided || !voidDialog) return;
      voidDialog.dataset.ticket = String(f.ticketnum);
      voidDialog.dataset.code = String(f.authCode);
      get('sy-auth-void-code').textContent = f.authCode;
      voidDialog.style.display = 'block';
    });
    get('sy-auth-void-cancel')?.addEventListener('click', closeVoidDialog);
    get('sy-auth-void-accept')?.addEventListener('click', () => {
      const f = current();
      if (!f || !f.authCode || f.authVoided ||
          String(f.ticketnum) !== voidDialog.dataset.ticket ||
          String(f.authCode) !== voidDialog.dataset.code) {
        closeVoidDialog(); return;
      }
      const reclaimed = authReleaseLatest(f);
      f.authVoided = true; f.authReclaimed = reclaimed; f.updated = Date.now();
      if (f.obs.includes(f.authCode)) {
        f.obs = ''; f.obsEdited = false; f.obsAuto = true; f.obsDirty = true;
      }
      closeVoidDialog();
      shySave(); shyRender();
      authUpdatePreview();
      showToast('Código anulado', 'warning');
    });
  }

  function authUpdatePreview() {
    const el = document.getElementById('sy-auth-next');
    if (el) el.textContent = authAdvisorId() ? authFormatCode(authReadSequence() + 1) : 'Configura el código de asesor';
  }

  function tplInit() {
    const pextSel = document.getElementById('tpl-pext-select');
    if (pextSel) {
      pextSel.addEventListener('change', () => {
        const tkt = reduxSelectedTicketNum || getCurrentTicketNumber() || null;
        const f = tkt ? shyEnsureForm(tkt) : null;
        if (!f) return;
        if (f.state === 'closed' || f.state === 'closing') return;
        if(f.motivo==='irrelevante')return;
        const hasManual = f.obsEdited && String(f.obs || '').trim();
        if (pextSel.value && hasManual && !window.confirm('Ya editaste el texto. ¿Reemplazarlo por la plantilla elegida?')) {
          pextSel.value = f.pextType || '';
          return;
        }
        f.pextType = pextSel.value || null;
        if (pextSel.value) { f.obsEdited = false; f.obsAuto = true; }
        f.updated = Date.now(); shySave();
        tplCache = { ticket: null, at: 0, key: null };
        tplAutoFill(f);
        shyRender();
      });
    }
    const gear = document.getElementById('tpl-gear');
    const panel = document.getElementById('tpl-settings');
    const selKey = document.getElementById('tpl-set-key');
    const setTa = document.getElementById('tpl-set-text');
    if (gear && panel && selKey && setTa) {
      TPL_DEFS.forEach((d) => {
        const o = document.createElement('option');
        o.value = d.key; o.textContent = d.label;
        selKey.appendChild(o);
      });
      const load = () => { setTa.value = tplGetRaw(selKey.value).toLocaleUpperCase('es-PE'); shyAutoSize(setTa, true); };
      gear.addEventListener('click', () => {
        const open = panel.style.display === 'none';
        panel.style.display = open ? 'block' : 'none';
        gear.classList.toggle('on', open);
        if (open) load();
      });
      selKey.addEventListener('change', load);
      setTa.addEventListener('input', () => { normalizeTemplateEditor(setTa); shyAutoSize(setTa, true); });
      ['keydown', 'keyup', 'keypress'].forEach((ev) => setTa.addEventListener(ev, (e) => e.stopPropagation()));
      panel.querySelectorAll('.tpl-ins').forEach((b) => b.addEventListener('click', () => {
        const t = b.dataset.ins;
        const a = setTa.selectionStart == null ? setTa.value.length : setTa.selectionStart;
        const z = setTa.selectionEnd == null ? a : setTa.selectionEnd;
        setTa.value = (setTa.value.slice(0, a) + t + setTa.value.slice(z)).toLocaleUpperCase('es-PE');
        setTa.focus(); setTa.setSelectionRange(a + t.length, a + t.length);
        shyAutoSize(setTa, true);
      }));
      document.getElementById('tpl-set-save').addEventListener('click', () => {
        const k = selKey.value;
        const v = normalizeTemplateEditor(setTa).replace(/\s+$/, '');
        const c = tplLoadCustom();
        if (!v.trim() || v === TPL_DEFAULTS[k]) delete c[k]; else c[k] = v;
        tplSaveCustom(c);
        showToast('Plantilla guardada', 'info');
        tplKickSoon();
      });
      document.getElementById('tpl-set-reset').addEventListener('click', () => {
        const c = tplLoadCustom();
        delete c[selKey.value];
        tplSaveCustom(c);
        load();
        showToast('Plantilla restaurada', 'info');
        tplKickSoon();
      });
    }

  }

  // Inicia (o reinicia) la cuenta de 3 minutos de un ticket
  function shyStartTimer(f) {
    if (!f || f.state === 'closing' || f.state === 'closed') return;
    const duplicate = f.state === 'waiting' && f.qSource === 'live' && f.qStart && Date.now() - f.qStart < 20000;
    if (duplicate) return;
    f.qStart = Date.now(); f.qSource = 'live'; f.stickyReply = false; f.notifiedDue = false;
    f.state = 'waiting';
    f.updated = Date.now(); shySave(); shyRender();
  }

  function shyInit() {
    shyLoad();
    if (closurePanelRefreshTimer) clearInterval(closurePanelRefreshTimer);
    if (closureConversationScanTimer) clearInterval(closureConversationScanTimer);

    const $ = (id) => document.getElementById(id);
    const current = () => {
      const sel = reduxSelectedTicketNum || getCurrentTicketNumber() || null;
      return sel ? shyEnsureForm(sel) : null;
    };
    const touch = (f) => { f.updated = Date.now(); shySave(); shyRender(); };
    const pick = (id, key, value) => {
      const el = $(id); if (!el) return;
      el.addEventListener('click', () => {
        const f = current(); if (!f) return;
        f[key] = f[key] === value ? null : value;
        touch(f);
      });
    };
    // Una sola selección establece tanto el motivo como la clasificación.
    const pickClosure = (id, motivo, classification) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('click', () => {
        const f = current();
        if (!f || f.state === 'closing' || f.state === 'closed') return;
        f.defaultClosure = false;
        // Conservar siempre el borrador actual antes de cambiar de pestaña.
        // Pulsar de nuevo el estado activo no lo deselecciona ni pierde el texto.
        if (f.motivo === motivo) return;
        shySaveDraft(f);
        f.motivo = motivo;
        f.classification = classification;
        shyRestoreDraft(f, motivo);
        closurePendingConfirmation = null;
        touch(f);
      });
    };
    pickClosure('shy-completado', 'completado', 'efectivo');
    pickClosure('shy-irrelevante', 'irrelevante', 'no_efectivo');

    const ta = $('shy-obs');
    if (ta) {
      ta.addEventListener('input', () => {
        normalizeTemplateEditor(ta);
        const f = current(); if (!f) return;
        shyApplyTemplateClosure(f, ta.value);
        f.obs = ta.value; f.obsEdited = true; f.obsDirty = false;
        if (f.motivo === 'irrelevante') {
          const match = f.obs.match(/^MOTIVO\s*:\s*([^\r\n]*)/im);
          f.rejectionReason = match ? match[1].trim() : '';
        } f.obsEditedAt = Date.now(); shySaveDraft(f); f.updated = Date.now(); shySave();
        shyAutoSize(ta);
      });
      ['keydown', 'keyup', 'keypress'].forEach((ev) => ta.addEventListener(ev, (e) => e.stopPropagation()));
    }
    const reasonSel = $('sy-rejection-reason');
    const newWrap = $('sy-rejection-new-wrap');
    const newInput = $('sy-rejection-new');
    if (reasonSel) reasonSel.addEventListener('change', () => {
      const f = current(); if (!f || f.motivo !== 'irrelevante') return;
      if (reasonSel.value === '__other__') {
        if (newWrap) newWrap.style.display = 'flex';
        if (newInput) { newInput.value = ''; newInput.focus(); }
      } else {
        if (newWrap) newWrap.style.display = 'none';
        lcSetRejectionReason(f, reasonSel.value);
      }
    });
    const addReason = () => {
      const f = current(); if (!f || f.motivo !== 'irrelevante' || !newInput) return;
      const value = newInput.value.trim().replace(/\s+/g, ' ').toLocaleUpperCase('es-PE').slice(0, 180);
      if (!value) { showToast('Escribe el motivo de rechazo', 'warning'); return; }
      const currentReasons = lcCustomReasons();
      if (!LC_REJECTION_DEFAULTS.includes(value) && !currentReasons.includes(value)) {
        currentReasons.push(value); lcSaveCustomReasons(currentReasons);
      }
      if (newWrap) newWrap.style.display = 'none';
      newInput.value = '';
      lcSetRejectionReason(f, value);
    };
    const addBtn = $('sy-rejection-add');
    if (addBtn) addBtn.addEventListener('click', addReason);
    if (newInput) {
      newInput.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); addReason(); }
      });
      ['keyup', 'keypress'].forEach(ev => newInput.addEventListener(ev, e => e.stopPropagation()));
    }
    const delReason = $('sy-rejection-delete');
    if (delReason) delReason.addEventListener('click', () => {
      const f = current(); if (!f || f.motivo !== 'irrelevante') return;
      const target = f.rejectionReason;
      if (!lcCustomReasons().includes(target)) return; // motivos predeterminados protegidos
      lcSaveCustomReasons(lcCustomReasons().filter(v => v !== target));
      lcSetRejectionReason(f, '');
    });
    const btnClose = $('shy-close');
    if (btnClose) btnClose.addEventListener('click', () => {
      const f = current(); if (!f || !shyIsComplete(f)) return;
      closurePendingConfirmation = { ticket: f.ticketnum, at: Date.now() };
      shyRender();
    });
    const btnYes = $('shy-confirm-yes');
    if (btnYes) btnYes.addEventListener('click', () => {
      const f = current();
      if (!f || !closurePendingConfirmation || closurePendingConfirmation.ticket !== f.ticketnum) return;
      closurePendingConfirmation = null;
      shyCloseTicket(f, false);
    });
    const btnNo = $('shy-confirm-no');
    if (btnNo) btnNo.addEventListener('click', () => { closurePendingConfirmation = null; shyRender(); });
    const btnCancel = $('shy-cancel');
    if (btnCancel) btnCancel.addEventListener('click', () => {
      const f = current(); if (!f) return;
      f.cancelled = !f.cancelled; touch(f);
    });

    ['shy-ticket', 'shy-sot'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('click', async () => {
        const v = el.dataset.copy;
        if (!v) return;
        const ok = await copyToClipboard(v);
        showToast(ok ? `Copiado: ${v}` : 'No se pudo copiar', ok ? 'info' : 'warning');
      });
    });
    const btnCopyTpl = $('shy-copy-tpl');
    if (btnCopyTpl) btnCopyTpl.addEventListener('click', async () => {
      const txt = normalizeTemplateEditor($('shy-obs')).trim();
      if (!txt) { showToast('No hay plantilla para copiar', 'warning'); return; }
      const ok = await copyToClipboard(txt);
      showToast(ok ? 'Plantilla copiada' : 'No se pudo copiar', ok ? 'info' : 'warning');
    });
    const btnSendTpl = $('shy-send-tpl');
    if (btnSendTpl) btnSendTpl.addEventListener('click', async () => {
      const f = current();
      if (!f) { showToast('Abre un chat primero', 'warning'); return; }
      if (f.state === 'closing' || f.state === 'closed') return;
      const txt = normalizeTemplateEditor($('shy-obs')).trim();
      if (!txt) { showToast('No hay plantilla para enviar', 'warning'); return; }
      btnSendTpl.disabled = true;
      try {
        const ok = await pasteAndSendSingleMessage(txt, null, true);
        showToast(ok ? 'Plantilla enviada' : 'No se pudo enviar la plantilla', ok ? 'info' : 'warning');
      } finally {
        btnSendTpl.disabled = false;
      }
    });

    const btnOneMoment = $('shy-one-moment');
    if (btnOneMoment) btnOneMoment.addEventListener('click', async () => {
      const f = current();
      if (!f) { showToast('Abre un chat primero', 'warning'); return; }
      if (f.state === 'closing' || f.state === 'closed' || btnOneMoment.disabled) return;
      const ticketMeta = getActiveTicketMeta(f.ticketnum);
      if (String(ticketMeta?.ticketnum) !== String(f.ticketnum)) {
        showToast('No se pudo identificar el chat abierto', 'warning');
        return;
      }

      btnOneMoment.disabled = true;
      try {
        const ok = await sendMessageViaApi('un momento', ticketMeta, null, true);
        if (ok === null) {
          showToast('No se confirmó el envío; revisa el chat antes de reintentar', 'warning');
        } else {
          showToast(ok ? 'Mensaje enviado' : 'No se pudo enviar el mensaje', ok ? 'info' : 'warning');
        }
      } finally {
        btnOneMoment.disabled = false;
      }
    });

    const btnAsk = $('shy-ask');
    if (btnAsk) btnAsk.addEventListener('click', async () => {
      const f = current();
      if (!f) { showToast('Abre un chat primero', 'warning'); return; }
      if (f.state === 'closing' || f.state === 'closed') return;
      btnAsk.disabled = true;
      try {
        const ticketAtStart = f.ticketnum;
        const ok = await pasteAndSendSingleMessage(CLOSURE_CONFIRMATION_PROMPT, null, true);
        if (ok && f.ticketnum === ticketAtStart) shyStartTimer(f);
        else showToast('No se pudo enviar el aviso', 'warning');
      } finally {
        btnAsk.disabled = false;
      }
    });

    tplInit();
    lcInitTools();
    authInit();

    closurePanelRefreshTimer = setInterval(shyUiTick, 400);
    closureConversationScanTimer = setInterval(shyScan, 1000);
    shyScan();
    shyRender();
  }

  function getAssetUrl(path) {
    try {
      return chrome.runtime.getURL(path);
    } catch (e) {
      return '';
    }
  }

  function initUI() {
    if (window.__shyrleyContentRuntimeVersion === '4.3.13-shyrley-isolated' && document.getElementById('shyrley-copilot-container')) {
      return;
    }
    window.__shyrleyContentRuntimeVersion = '4.3.13-shyrley-isolated';

    const oldContainer = document.getElementById('shyrley-copilot-container');
    if (oldContainer) oldContainer.remove();
    const oldPill = document.getElementById('shyrley-disabled-pill');
    if (oldPill) oldPill.remove();

    const disabledPill = document.createElement('button');
    disabledPill.id = 'shyrley-disabled-pill';
    disabledPill.className = 'shyrley-disabled-pill';
    disabledPill.title = 'Activar en esta pestaña';
    disabledPill.innerHTML = `<img class="sy-pill-img" src="${getAssetUrl('assets/blissey_happy.png')}" alt="">No activo`;
    disabledPill.style.display = isDisabledInThisTab ? 'flex' : 'none';
    disabledPill.addEventListener('click', () => setTabDisabledState(false));
    document.body.appendChild(disabledPill);

    const container = document.createElement('div');
    container.id = 'shyrley-copilot-container';
    container.className = `shyrley-copilot-widget ${isMinimizedToCube ? 'sy-cube-mode' : ''}`;
    container.style.display = isDisabledInThisTab ? 'none' : 'flex';
    // Anclaje inferior fijo: la altura variable se distribuye hacia arriba.
    container.style.top = 'auto';
    container.style.bottom = '20px';
    container.style.setProperty('--sh-bottom-offset', '20px');

    container.style.setProperty('--sh-fondo', `url("${getAssetUrl('assets/fondo.jpg')}")`);
    const imgHappy = getAssetUrl('assets/blissey_happy.png');
    const imgChibi = getAssetUrl('assets/blissey_icono.png');

    container.innerHTML = `
      <div class="sy-mini-cube" id="sy-mini-cube" title="SHYRLEY (arrastra para mover)">
        <span class="sy-flower" aria-hidden="true"><i class="sy-petal"></i><i class="sy-petal"></i><i class="sy-petal"></i><i class="sy-petal"></i><i class="sy-petal"></i><i class="sy-petal"></i><i class="sy-petal"></i><i class="sy-petal"></i></span>
        <span id="sy-cube-dot" class="sy-cube-dot ${isScanningQueue ? 'active' : 'paused'}"></span>
        <img id="sy-cube-icon" class="sy-cube-icon" src="${imgHappy}" alt="">
      </div>

      <div class="sy-header" id="sy-drag-handle" title="Arrastra para mover">
        <div class="sy-title">
          <img class="sy-title-img" src="${imgChibi}" alt="">
          <span class="sy-title-text">SHYRLEY</span>
        </div>
        <div class="sy-actions">
          <button id="sy-btn-disable-tab" class="sy-btn-disable-tab" title="Activo / No activo en esta pestaña">🟢 Activo</button>
          <button id="sy-btn-collapse" class="sy-btn-icon" title="Minimizar">🗕</button>
        </div>
      </div>

      <div class="sy-body" id="sy-body">
        <form id="sy-mac-panel" popover="manual" role="dialog" aria-labelledby="sy-mac-title">
          <header class="sy-header" title="Arrastra para mover">
            <span class="sy-title"><img class="sy-title-img" src="${imgChibi}" alt="" draggable="false"><strong class="sy-title-text" id="sy-mac-title">Convertidor EMTA</strong></span>
            <button type="button" class="sy-btn-icon" data-close aria-label="Cerrar convertidor" title="Cerrar">×</button>
          </header>
          <div class="sy-body sy-mac-body"><div class="sy-asesor-row"><input class="sy-asesor-input" aria-label="Ingresar C MAC" placeholder="Ej. 18485964A283" autocomplete="off"></div>
          <div class="sy-mac-actions"><button type="submit" class="shy-btn shy-btn-send">Buscar</button> <button type="button" class="shy-btn shy-btn-cancel" data-clear>Limpiar</button></div>
          ${['C MAC','MODELO','MTA MAC','WAN MAC'].map(label => `<div class="sy-mac-row sy-asesor-row"><label class="sy-asesor-label">${label}</label><input class="sy-asesor-input" readonly aria-label="${label}"><button type="button" class="shy-btn shy-btn-copy" aria-label="Copiar ${label}" title="Copiar ${label}">📋</button></div>`).join('')}
          <small role="status"></small></div>
        </form>

        <form id="sy-sac-panel" popover="manual" role="dialog" aria-labelledby="sy-sac-title">
          <header class="sy-sac-handle" id="sy-sac-handle" title="Arrastra para mover el panel">
            <img class="sy-sac-emblem" src="${imgChibi}" alt="" draggable="false">
            <div class="sy-sac-heading"><small>Shyrley</small><strong id="sy-sac-title">Historial SAC</strong></div>
            <span class="sy-sac-grip" aria-hidden="true">⋮⋮</span>
            <button type="button" id="sy-sac-close" aria-label="Cerrar SAC" title="Cerrar SAC">×</button>
          </header>
          <div class="sy-sac-body">
            
            
            <label for="sy-sac-serial">Serie de ONT</label>
            <div class="sy-sac-search-row"><input id="sy-sac-serial" class="sy-auth-input" placeholder="Escribe o pega la serie" autocomplete="off" spellcheck="false" maxlength="35">
              <button type="submit" id="sy-sac-search">Consultar</button>
            </div>
            <div id="sy-sac-filter-wrap" hidden><label for="sy-sac-filter">Filtrar historial</label><input id="sy-sac-filter" class="sy-auth-input" type="search" placeholder="Acción, fecha o estado" autocomplete="off"></div>
            <p id="sy-sac-status" role="status">Introduce una serie ONT.</p>
            <div class="sy-sac-scroll"><table id="sy-sac-table" hidden><thead><tr><th scope="col">Acción</th><th scope="col">Fecha</th></tr></thead><tbody id="sy-sac-body"></tbody></table></div>
          </div>
        </form>

        <nav class="sy-tool-row" aria-label="Herramientas de Shyrley">
          <button type="button" class="sy-tool-btn" id="sy-auth-counter-toggle" title="Ajustar contador diario" aria-controls="sy-auth-counter-panel" aria-expanded="false">Códigos</button>
          <button type="button" id="sy-mac-toggle" class="sy-tool-btn" title="Convertidor EMTA" aria-label="Convertidor EMTA" aria-expanded="false" aria-controls="sy-mac-panel">EMTA</button>
          <button type="button" id="sy-sac-toggle" class="sy-tool-btn" title="Historial SAC" aria-controls="sy-sac-panel" aria-expanded="false">SAC</button>
        </nav>
        <div class="sy-auth-counter-panel" id="sy-auth-counter-panel" style="display:none;">
          <div class="sy-auth-heading">Secuencia de autorización</div>
          <details class="sy-profile-editor"><summary>Editar perfil de asesor</summary>
            <form id="sy-profile-form">
              <div class="sy-asesor-row">
                <label class="sy-asesor-label" for="sy-asesor">Nombre</label>
                <input id="sy-asesor" class="sy-asesor-input" type="text" maxlength="60" autocomplete="off" required>
              </div>
              <div class="sy-auth-advisor-row">
                <label class="sy-asesor-label" for="sy-auth-advisor">Cuenta E</label>
                <input id="sy-auth-advisor" class="sy-asesor-input" type="text" maxlength="24" autocomplete="off" spellcheck="false" required>
              </div>
              <button type="submit" class="shy-btn shy-btn-send" id="sy-profile-save">Guardar perfil</button>
              <p id="sy-profile-status" role="status" aria-live="polite" hidden></p>
            </form>
          </details>
          <div class="sy-auth-next" id="sy-auth-counter-day"></div>
          <label class="shy-label" for="sy-auth-counter-used">Códigos usados hoy</label>
          <div class="sy-auth-counter-controls">
            <input class="sy-auth-input" id="sy-auth-counter-used" type="number" min="0" step="1" inputmode="numeric" value="0">
            <button type="button" class="shy-btn shy-btn-send" id="sy-auth-counter-save">Guardar</button>
            <button type="button" class="shy-btn sy-auth-counter-reset" id="sy-auth-counter-reset" title="Volver al código 1">Reiniciar</button>
          </div>
          <div class="sy-auth-counter-reset-confirm" id="sy-auth-counter-reset-confirm" style="display:none;">
            <div class="sy-auth-counter-reset-title">¿Reiniciar la secuencia de hoy?</div>
            <div class="sy-auth-counter-reset-actions">
              <button type="button" class="shy-btn shy-btn-cancel" id="sy-auth-counter-reset-cancel">Cancelar</button>
              <button type="button" class="shy-btn sy-auth-counter-reset-accept" id="sy-auth-counter-reset-accept">Sí, reiniciar</button>
            </div>
          </div>
        </div>

        <div id="sy-casuistica-modal" class="sy-casuistica-modal" style="display: none;">
          <div id="sy-casuistica-text" class="sy-casuistica-text"></div>
          <div class="sy-casuistica-actions">
            <button id="sy-casuistica-confirm" class="sy-btn-confirm">✅ Enviar</button>
            <button id="sy-casuistica-cancel" class="sy-btn-cancel">⏭️ Omitir</button>
          </div>
        </div>

        <div class="shy-card" id="shy-card">
          <div class="shy-head">
            <span class="shy-title">🌸 Cierre</span>
            <span class="shy-head-right">
              <span class="shy-ticket shy-copy" id="shy-ticket" title="Clic para copiar el ticket">—</span>
              <span class="shy-ticket shy-copy shy-sot" id="shy-sot" title="Clic para copiar la SOT" style="display: none;"></span>
              <button type="button" class="sy-gear" id="tpl-gear" title="Configurar plantillas">⚙️</button>
            </span>
          </div>

          <div id="sy-toa-status" class="shy-toa-status" style="display:none">
            <span class="sy-toa-dot"></span><div class="sy-toa-lines"><span class="sy-toa-message">TOA: pendiente de consulta</span><span class="sy-toa-worktype"></span></div>
            <button id="sy-toa-refresh" class="shy-toa-refresh" type="button" title="Consultar SOT">↻</button>
          </div>
          <section id="sy-toa-equipment" aria-labelledby="sy-toa-equipment-title" hidden>
            <div class="sy-toa-equip-line"><h3 id="sy-toa-equipment-title">A instalar</h3>
              <div id="sy-toa-equipment-counts" hidden><span title="Router, ONT o EMTA">Router <strong>0</strong></span><span>Deco <strong>0</strong></span><span title="Repetidor / Mesh">Mesh <strong>0</strong></span></div>
            </div>
            <p id="sy-toa-equipment-status" role="status" hidden></p>
            <button type="button" id="sy-toa-equipment-prepare" class="sy-template-ocr" hidden>Preparar filas para instalar</button>
          </section>
          <div class="tpl-settings" id="tpl-settings" style="display: none;">
            <div class="shy-label">✏️ Editar plantilla</div>
            <select class="tpl-select" id="tpl-set-key"></select>
            <textarea class="shy-obs tpl-set-text" id="tpl-set-text" spellcheck="false"></textarea>
            <div class="tpl-set-hint"><b>{TICKET}</b> y <b>{ASESOR}</b> se reemplazan solos.</div>
            <div class="tpl-set-chips">
              <button type="button" class="shy-opt tpl-ins" data-ins="{TICKET}">+ {TICKET}</button>
              <button type="button" class="shy-opt tpl-ins" data-ins="{ASESOR}">+ {ASESOR}</button>
            </div>
            <div class="tpl-set-actions">
              <button type="button" class="shy-btn tpl-btn-save" id="tpl-set-save">🌸 Guardar</button>
              <button type="button" class="shy-btn shy-btn-cancel" id="tpl-set-reset">↩️ Restaurar</button>
            </div>
          </div>
          <div class="shy-label">Tipo de cierre</div>
          <div class="shy-group">
            <button class="shy-opt" id="shy-completado">🌸 Completado</button>
            <button class="shy-opt" id="shy-irrelevante">🍃 Irrelevante</button>
          </div>

          <div id="sy-rejection-wrap" class="sy-rejection-wrap" style="display:none">
            <label for="sy-rejection-reason">Motivo de rechazo</label>
            <div class="sy-rejection-row">
              <select id="sy-rejection-reason" aria-label="Motivo de rechazo"></select>
              <button type="button" id="sy-rejection-delete" class="sy-rejection-delete" style="display:none" title="Eliminar motivo personalizado" aria-label="Eliminar motivo personalizado">×</button>
            </div>
            <div id="sy-rejection-new-wrap" class="sy-rejection-row" style="display:none">
              <input id="sy-rejection-new" maxlength="180" placeholder="Escribe un motivo nuevo" />
              <button type="button" id="sy-rejection-add" class="shy-btn">Guardar</button>
            </div>
          </div>
          <section id="sy-template-assist" hidden>
            <label class="shy-label" for="sy-template-mode">Modo</label>
            <select class="tpl-select" id="sy-template-mode"><option value="simple">Solo plantilla</option><option value="fields">Autocompletado</option></select>
            <div id="sy-template-fallback-wrap" hidden><label class="shy-label" for="sy-template-fallback">Tipo de gestión</label><select class="tpl-select" id="sy-template-fallback"></select></div>
            <div id="sy-template-fields" hidden></div>
          </section>

          <div class="tpl-pext" id="tpl-pext-wrap" style="display: none;">
            <div class="shy-label">Tipo de derivación <span id="tpl-pext-tech" class="tpl-pext-tech"></span></div>
            <select class="tpl-select" id="tpl-pext-select"></select>
          </div>
          <div class="sy-auth-wrap" id="sy-auth-wrap" style="display: none;">
            <button type="button" class="shy-btn sy-auth-trigger" id="sy-auth-open">🔑 Código de autorización</button>
            <button type="button" class="shy-btn sy-auth-mantto-restore" id="sy-auth-mantto-restore" style="display:none;">Solo plantilla SOT Mantto</button>
            <div class="sy-auth-status" id="sy-auth-info"></div>
            <div class="sy-auth-modal" id="sy-auth-modal" style="display: none;">
              <div class="sy-auth-heading">Nuevo código</div>
              <div class="sy-auth-next">Próximo código: <strong id="sy-auth-next">—</strong></div>
              <div class="shy-label">Equipos a retirar</div><div id="sy-auth-remove"></div>
              <div id="sy-auth-install-wrap">
                <div class="shy-label">Equipos a instalar</div><div id="sy-auth-install"></div>
              </div>
              <label class="shy-label" for="sy-auth-reason">Motivo</label>
              <select class="tpl-select" id="sy-auth-reason"></select>
              <div id="sy-auth-other-wrap" style="display:none;">
                <label class="shy-label" for="sy-auth-other">Otro motivo</label>
                <input id="sy-auth-other" class="sy-auth-input" type="text" placeholder="Escribir motivo" autocomplete="off" spellcheck="false">
              </div>
              <div class="sy-auth-actions">
                <button type="button" class="shy-btn shy-btn-cancel" id="sy-auth-cancel">Cancelar</button>
                <button type="button" class="shy-btn shy-btn-send" id="sy-auth-create">Generar</button>
              </div>
              
            </div>
            <button type="button" class="sy-auth-void" id="sy-auth-void">Anular último código</button>
            <div class="sy-auth-void-dialog" id="sy-auth-void-dialog" style="display: none;" role="group" aria-labelledby="sy-auth-void-title">
              <div class="sy-auth-void-title" id="sy-auth-void-title">Confirmar anulación</div>
              <div class="sy-auth-void-message">¿Deseas anular el código <strong id="sy-auth-void-code"></strong>?</div>
              <div class="sy-auth-actions">
                <button type="button" class="shy-btn shy-btn-cancel" id="sy-auth-void-cancel">Cancelar</button>
                <button type="button" class="shy-btn sy-auth-void-accept" id="sy-auth-void-accept">Anular código</button>
              </div>
            </div>
          </div>
          <div class="shy-label">Plantilla</div>
          <textarea class="shy-obs" id="shy-obs" rows="4" maxlength="1024" placeholder="Plantilla…"></textarea>
          <div class="shy-tpl-actions">
            <button class="shy-btn shy-btn-send" id="shy-send-tpl" title="Envía la plantilla al chat del técnico">📤 Enviar</button>
            <button class="shy-btn shy-btn-copy" id="shy-copy-tpl" title="Copia la plantilla al portapapeles">📋 Copiar</button>
          </div>
          <button type="button" class="shy-btn shy-btn-ask" id="shy-one-moment" title="Envía un momento al chat del técnico">un momento</button>
          <button class="shy-btn shy-btn-ask" id="shy-ask" title="Envía: ¿Tiene alguna consulta adicional? De no responder en 3 min... y empieza el conteo">💬 Consulta adicional · 3 min</button>
          <div class="shy-status" id="shy-status"></div>
          <div class="shy-actions" id="shy-actions">
            <button class="shy-btn shy-btn-close" id="shy-close">Cerrar ya</button>
            <button class="shy-btn shy-btn-cancel" id="shy-cancel">Cancelar auto</button>
          </div>
          <div class="shy-confirm" id="shy-confirm" style="display: none;">
            <span class="shy-confirm-text" id="shy-confirm-text">¿Cerrar ahora?</span>
            <button class="shy-btn shy-btn-yes" id="shy-confirm-yes">🌸 Sí</button>
            <button class="shy-btn shy-btn-no" id="shy-confirm-no">No</button>
          </div>
          <div class="shy-pending" id="shy-pending"></div>
        </div>
      </div>
    `;

    document.body.appendChild(container);
    initAdvisorEditor(container);
    shyInit();

    container.querySelector('#sy-toa-refresh')?.addEventListener('click', () => {
      const ticket = reduxSelectedTicketNum || getCurrentTicketNumber();
      const sot = ticket ? tplSotFor(String(ticket)) : '';
      if (sot) lcToaLookup(sot, true);
    });
    const collapseBtn = container.querySelector('#sy-btn-collapse');
    const miniCube = container.querySelector('#sy-mini-cube');
    const disableTabBtn = container.querySelector('#sy-btn-disable-tab');
    const dragHandle = container.querySelector('#sy-drag-handle');

    collapseBtn.addEventListener('click', () => {
      setMinimizedToCube(true);
    });

    disableTabBtn.addEventListener('click', () => {
      setTabDisabledState(true);
    });

    makeWidgetDraggable(container, dragHandle);
    makeWidgetDraggable(container, miniCube, () => {
      setMinimizedToCube(false);
    });

    // Un formulario más alto nunca empuja la cabecera fuera de la pantalla.
    // ResizeObserver observa solo el contenedor: no usa mutaciones del contenido.
    const keepWidgetVisible = () => clampWidgetToViewport(container);
    window.addEventListener('resize', keepWidgetVisible, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
      const widgetSizeObserver = new ResizeObserver(keepWidgetVisible);
      widgetSizeObserver.observe(container);
    }
    requestAnimationFrame(keepWidgetVisible);


    // Sincronizar de inmediato con page-bridge.js para recibir tickets ASIGNADO capturados al cargar (con nonce)
    window.postMessage({ source: 'SHYRLEY_CONTENT', action: 'BRIDGE_HELLO', _nonce: getBridgeNonce() }, '*');

    if (!isDisabledInThisTab) {
      startManualTicketMonitor();
      if (isScanningQueue) {
        startInstantInboxArrivalWatcher();
        runNextScannerStep();
      }
    }
  }

  function renderSubmotivoButtons() {
    const list = document.getElementById('sy-submotivos-list');
    if (!list) return;
    list.innerHTML = '';

    const previews = {
      reenvio: 'Sin captura TOA: "Enviar captura..." | Con captura: "Un momento"',
      activaciones: 'Sin captura TOA: "Enviar error..." | Con captura: "Un momento"',
      cintillos: 'Verifica foto Fat/Tap y núm. cintillos (pide lo que falte)',
      mesh: 'Con foto: "Un momento" | Sin foto: "Enviar imagen del repetidor"',
      manto: 'Con video/foto/texto: "Se revisa" | Vacío: "Enviar motivo..."',
      pext: 'Con fotos: "Se revisa" | Sin fotos: "Enviar evidencias porfavor"'
    };

    SERVICE_REASON_RULES.forEach((item) => {
      const btn = document.createElement('button');
      btn.className = 'sy-submotivo-btn';
      btn.dataset.id = item.id;
      btn.title = previews[item.id] || item.defaultQuestion;

      btn.innerHTML = `
        <div class="sy-btn-top">
          <b>${item.name}</b>
        </div>
      `;

      btn.addEventListener('click', () => {
        const detected = scanScreenForSubmotivo();
        safeSendTwoStepSmartReply(item, detected, false);
      });

      list.appendChild(btn);
    });
  }

  function showToast(message, type = "info") {
    let toast = document.getElementById('sy-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'sy-toast';
      document.body.appendChild(toast);
    }
    toast.className = `sy-toast sy-toast-${type} sy-toast-show`;
    toast.innerText = message;

    clearTimeout(toast.dismissTimeout);
    toast.dismissTimeout = setTimeout(() => {
      toast.classList.remove('sy-toast-show');
    }, 3000);
  }

  // Plantillas: una sola resolución de gestión para ambos modos.
  const lcModes = { mode:'simple', rendered:'', entries:[] };
  let lcOcrJob = null;
  const lcOcrTypes = ['Serie', 'MAC', 'UA', 'equipo'];
  const LC_OCR_MAX = 12 * 1024 * 1024;
  function lcCurrentTicket() { return String(reduxSelectedTicketNum || getCurrentTicketNumber() || ''); }
  function lcRefineTemplate(key, servicio, sub, context) {
    const unavailable=/^(?:fuera de toa|no disponible|sin datos|desconocido|n\/a|[-—]+)$/.test(servicio);
    if(key==='activacion'&&(!servicio||unavailable)) key=null;
    if(!key&&!unavailable){
      const kind=tplServiceKind(servicio);
      key=({entrega_mesh:'mesh',accesorio:'mesh',baja_accesorio:'desactivacion_mesh'})[kind]||kind||null;
      if(!key&&/\b(?:instalacion|activacion)\b/.test(servicio))key='activacion';
      if(!key&&/\breenvio\b/.test(servicio))key='reenvio';
    }
    if(!key&&/\bregistro(?: de)? equipo\b/.test(sub+' '+servicio))key='registro';
    if(key==='pext_ftth'||key==='pext_hfc'){
      const detail=String(context||'').match(/^\s*(?:Detalle|Tipo de derivaci[oó]n)[ \t]*:[ \t]*([^\r\n]+)/im);
      const choice=shyNorm(detail?.[1]||servicio);
      if(/sin servicio/.test(choice))return key+'_sin';
      if(key==='pext_ftth'&&/niveles fuera de rango/.test(choice))return 'pext_ftth_niveles';
      if(key==='pext_hfc'&&/intermitencia/.test(choice))return 'pext_hfc_inter';
      if(key==='pext_hfc'&&/catv|mala senal/.test(choice))return 'pext_hfc_catv';
    }
    return key;
  }
  function tplResolvedKey(f) {
    if(!f)return null;
    const detected=tplDetect(f.ticketnum);
    if(Object.hasOwn(TPL_DEFAULTS,detected||''))return detected;
    if(detected==='pext_ftth'||detected==='pext_hfc'||detected==='pext_?'){
      const list=tplPextOptions(detected)||[...TPL_PEXT.ftth,...TPL_PEXT.hfc];
      return list.find(x=>x.key===f.pextType)?.key||null;
    }
    return TPL_DEFS.find(x=>x.key===f.lcLocalTemplate&&(!detected||detected!=='cintillo_?'||x.key.startsWith('cintillo_')))?.key||null;
  }
  function lcCanEditFields(f) {
    return Boolean(f && !isDisabledInThisTab && f.motivo !== 'irrelevante' && !['closed','closing'].includes(f.state));
  }
  function lcShowStatus(id,message){
    const el=document.getElementById(id);if(el)el.textContent=message;
  }
  function lcStopOcr(job = lcOcrJob) {
    if (!job || job !== lcOcrJob) return;
    lcOcrJob = null;
    job.watch.abort();
    job.root.classList.remove('sy-ocr-selecting');
    job.highlight?.classList.remove('sy-ocr-photo-highlight');
    job.button?.setAttribute('aria-pressed', 'false');
    clearInterval(job.ticketWatch);
  }

  function lcOcrCurrent(job) {
    if (lcOcrJob !== job || job.ticket !== lcCurrentTicket() ||
        !job.input.isConnected || job.input.offsetParent === null || job.input.value !== job.startValue) return false;
    return lcCanEditFields(shyEnsureForm(job.ticket));
  }

  function lcOcrPhotoAt(event, root) {
    if (!root?.isConnected || !root.contains(event.target)) return null;
    const points = document.elementsFromPoint(event.clientX, event.clientY);
    for (const img of points) {
      if (img.tagName !== 'IMG' || !root.contains(img) || isElementInOurOverlay(img) ||
          img.closest('.MuiAvatar-root, [class*="avatar" i]')) continue;
      const rect = img.getBoundingClientRect();
      if (rect.width < 45 || rect.height < 45) continue;
      const src = img.currentSrc || img.src;
      if (!src) continue;
      try {
        if (!/avatar|emoji|logo|profile|favicon|\.svg(?:[?#]|$)/i.test(new URL(src, location.href).pathname.slice(0, 250))) return img;
      } catch { /* Ignorar recursos que no son fotos navegables. */ }
    }
    return null;
  }

  async function lcOcrPhotoBlob(img, signal) {
    const source = new URL(img.currentSrc || img.src, location.href);
    const allowed = /^(?:image\/(?:jpeg|png|webp|bmp|gif|avif)|application\/octet-stream)$/i;
    if (!['https:', 'blob:', 'data:'].includes(source.protocol) &&
        !(source.protocol === 'http:' && source.origin === location.origin && chrome.runtime.id === 'shyrley-sim-local')) return null;
    // Priorizar los bytes originales de la foto seleccionada cuando ya son accesibles desde el chat.
    if (source.protocol === 'blob:' || source.protocol === 'data:' || source.origin === location.origin) {
      try {
        const response = await fetch(source.href, { signal, credentials: 'same-origin' });
        const size = Number(response.headers.get('Content-Length'));
        if (response.ok && size <= LC_OCR_MAX) {
          const blob = await response.blob();
          if (blob.size && blob.size <= LC_OCR_MAX && allowed.test(blob.type)) return blob;
        }
      } catch { /* Si el origen deniega la lectura, probar el medio ya visible. */ }
    }
    if (signal.aborted) return null;
    try {
      if (img.complete && img.naturalWidth && img.naturalHeight) {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 3200 / Math.max(img.naturalWidth, img.naturalHeight));
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.96));
        if (blob?.size && blob.size <= LC_OCR_MAX) return blob;
      }
    } catch { /* Las imágenes sin CORS requieren la ruta de lectura autorizada. */ }
    if (signal.aborted) return null;
    if (source.protocol !== 'https:' || chrome.runtime.id === 'shyrley-sim-local') return null;
    try {
      const result = await chrome.runtime.sendMessage({ action: 'shyrleyReadOcrPhoto', url: source.href });
      if (signal.aborted || !result?.ok || !allowed.test(result.mime) || typeof result.base64 !== 'string' ||
          result.base64.length > Math.ceil(LC_OCR_MAX / 3) * 4) return null;
      const decoded = atob(result.base64);
      return new Blob([Uint8Array.from(decoded, c => c.charCodeAt(0))], { type: result.mime });
    } catch { return null; }
  }

  async function lcOcrEncode(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (!bytes.length || bytes.length > LC_OCR_MAX) return '';
    const parts = [];
    for (let i = 0; i < bytes.length; i += 8192) parts.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
    return btoa(parts.join(''));
  }

  function lcApplySilentOcr(job, result) {
    if (!lcOcrCurrent(job) || !result?.ok) return;
    const { kind, value } = result;
    if (!['Serie', 'MAC', 'UA'].includes(kind) || (job.kind !== 'equipo' && job.kind !== kind) ||
        (kind === 'UA' && job.kind !== 'UA') || typeof value !== 'string' || !/^[A-Z0-9:-]{7,24}$/.test(value)) return;
    const id = authIdentifier(value);
    const chosen = kind === 'MAC' ? formattedCableMac(id) : id;
    if (!chosen || (kind === 'UA' && !/^\d{7,18}$/.test(chosen))) return;
    job.input.value = chosen;
    job.input.dispatchEvent(new Event('input', { bubbles: true }));
    if (kind === 'Serie' && job.ua?.isConnected && !job.ua.hidden && !job.ua.value && /^\d{7,18}$/.test(result.ua || '')) {
      job.ua.value = String(result.ua);
      job.ua.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function lcOpenOcr(input, kind, ua, button) {
    const toggleOff = lcOcrJob?.button === button;
    lcStopOcr();
    const ticket = lcCurrentTicket();
    if (toggleOff || !ticket || !input?.isConnected || !lcOcrTypes.includes(kind)) return;
    if (chrome.runtime.id === 'shyrley-sim-local' && !['localhost','127.0.0.1','[::1]'].includes(location.hostname)) return;
    const root = findChatMessagesScrollContainer();
    if (!root) return;
    const job = { ticket, input, kind, ua, button, root, startValue: input.value,
      watch: new AbortController(), selecting: true };
    lcOcrJob = job;
    const { signal } = job.watch;
    root.classList.add('sy-ocr-selecting');
    button?.setAttribute('aria-pressed', 'true');
    job.ticketWatch = setInterval(() => { if (!lcOcrCurrent(job)) lcStopOcr(job); }, 350);
    document.addEventListener('pointermove', event => {
      if (!job.selecting) return;
      const photo = lcOcrPhotoAt(event, root);
      if (photo === job.highlight) return;
      job.highlight?.classList.remove('sy-ocr-photo-highlight');
      job.highlight = photo;
      photo?.classList.add('sy-ocr-photo-highlight');
    }, { capture: true, signal });
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopImmediatePropagation();
      lcStopOcr(job);
    }, { capture: true, signal });
    // Capturar el clic real antes de que el visor nativo de Laraigo lo reciba.
    window.addEventListener('click', async event => {
      if (!job.selecting || !event.isTrusted) return;
      const img = lcOcrPhotoAt(event, root);
      if (!img) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (!lcOcrCurrent(job)) { lcStopOcr(job); return; }
      job.selecting = false;
      root.classList.remove('sy-ocr-selecting');
      job.highlight?.classList.remove('sy-ocr-photo-highlight');
      try {
        const photo = await lcOcrPhotoBlob(img, signal);
        if (!photo || !lcOcrCurrent(job)) return;
        const base64 = await lcOcrEncode(photo);
        if (!base64 || !lcOcrCurrent(job)) return;
        const result = await chrome.runtime.sendMessage({
          action: 'shyrleyScanChatPhoto', mime: photo.type, base64, kind: job.kind
        });
        lcApplySilentOcr(job, result);
      } catch { /* Sin interferir con Laraigo ni escribir datos dudosos. */ }
      finally { lcStopOcr(job); }
    }, { capture: true, signal });
  }

  function lcPlanGroup(label) {
    const m = String(label || '').trim().toUpperCase().match(/^EQUIPOS\s+(?:A\s+)?(RETIRAR|INSTALAR)$/);
    return m ? m[1].toLowerCase() : '';
  }
  function lcPlanOmissions(f) {
    const selected = Array.isArray(f.lcPlanOmitted) ? f.lcPlanOmitted : [];
    return new Set(selected.filter(x=>x==='retirar'||x==='instalar'));
  }
  function lcPlanText(lines, entries, values, omit) {
    const out=lines.slice();
    const skip=new Set();
    entries.forEach((e,i)=>{
      if(e.optional && omit.has(e.optional)) {
        skip.add(e.index);
        if(e.index+1<lines.length && !lines[e.index+1].trim())skip.add(e.index+1);
      } else if(values[i]) out[e.index]=e.label+':'+(e.equipment?'\n':' ')+values[i];
    });
    return out.filter((line,i)=>!skip.has(i)&&line.trim()).join('\n');
  }
  function lcAssistModeRender(f) {
    const root=document.getElementById('sy-template-assist'); if(!root)return;
    const visible=lcCanEditFields(f);root.hidden=!visible;
    const host=document.getElementById('sy-template-fields');
    if(!visible){lcModes.rendered='';host.replaceChildren();return;}
    const auto=tplDetect(f.ticketnum);
    const wrap=document.getElementById('sy-template-fallback-wrap'), pick=document.getElementById('sy-template-fallback');
    const needs=!auto||auto==='cintillo_?';
    wrap.hidden=!needs;
    if(needs){const signature=auto||'any';if(pick.dataset.group!==signature){
      pick.dataset.group=signature;pick.replaceChildren(new Option('Selecciona una gestión…',''));
      for(const item of TPL_DEFS.filter(x=>auto!=='cintillo_?'||x.key.startsWith('cintillo_')))pick.add(new Option(item.label,item.key));
    } if(document.activeElement!==pick)pick.value=f.lcLocalTemplate||'';}
    if(!needs&&f.lcLocalTemplate){f.lcLocalTemplate=null;}
    const mode=document.getElementById('sy-template-mode');
    if(document.activeElement!==mode)mode.value=lcModes.mode;
    const key=tplResolvedKey(f);
    const fieldsOn=Boolean(key&&lcModes.mode==='fields');host.hidden=!fieldsOn;
    const signature=String(f.ticketnum)+'|'+key+'|'+lcModes.mode;
    if(lcModes.rendered===signature)return;
    lcModes.rendered=signature;host.replaceChildren();lcModes.entries=[];
    if(!fieldsOn)return;
    const optionalGroups=new Map(), omitted=key==='plan'?lcPlanOmissions(f):new Set();
    const restore=document.createElement('div');restore.className='sy-plan-restore';restore.hidden=true;
    const activeForm=()=>lcCurrentTicket()===String(f.ticketnum)&&lcModes.rendered===signature&&lcCanEditFields(f);
    function syncPlanGroups(){
      for(const [name,g] of optionalGroups){g.group.hidden=omitted.has(name);g.add.hidden=!g.group.hidden;}
      restore.hidden=![...optionalGroups.values()].some(g=>!g.add.hidden);
    }
    function togglePlanGroup(name,hide){
      if(!activeForm()||key!=='plan'||!optionalGroups.has(name)) return;
      if(hide)omitted.add(name);else omitted.delete(name);
      f.lcPlanOmitted=[...omitted];f.updated=Date.now();shySave();syncPlanGroups();
      lcRenderToaEquipment(lcToa.sot,lcToa.result,lcToa.busy);
      const g=optionalGroups.get(name);
      if(hide)g.add.focus();else g.group.querySelector('input')?.focus();
    }
    const base=tplBuild(key,f.ticketnum,tplGetName(),key.startsWith('pext_ftth_')||key==='mantto'?tplCollectText(f.ticketnum):'');
    const lines=base.split('\n'); const localDraft=f.lcFieldDrafts?.[key]||{};
    const catalog=lcModes.catalog;
    lines.forEach((line,index)=>{
      const parts=line.match(/^([^:]{2,45}):\s*(.*)$/);
      if(!parts||/^(?:N\. TICKET|TICKET|REALIZADO POR|ESTADO|CONFORMIDAD)$/i.test(parts[1]))return;
      const label=parts[1], equipment=/^EQUIPOS?\b/i.test(label);
      if(equipment&&catalog){
        const group=document.createElement('fieldset');group.className='sy-tpl-equipment-group';
        const legend=document.createElement('legend');legend.textContent=label;group.append(legend);
        const optional=key==='plan'?lcPlanGroup(label):'';
        if(optional){
          group.id='sy-plan-group-'+optional;
          const hide=document.createElement('button');hide.type='button';hide.className='sy-plan-hide';hide.textContent='Ocultar';
          hide.setAttribute('aria-label','Quitar equipos a '+optional);
          hide.onclick=()=>togglePlanGroup(optional,true);group.append(hide);
          const add=document.createElement('button');add.type='button';add.className='sy-plan-add';add.textContent='+ Equipos a '+optional;
          add.setAttribute('aria-controls',group.id);add.onclick=()=>togglePlanGroup(optional,false);
          restore.append(add);optionalGroups.set(optional,{group,add});
        }
        const box=document.createElement('div');box.id='sy-tpl-gear-'+index+(/retirar/i.test(label)?'-remove':'');
        box.dataset.addLabel=/retirar/i.test(label)?'+ Retiro':/instalar/i.test(label)?'+ Instalación':'+ Equipo';group.append(box);host.append(group);
        const list=authEquipmentList(box,catalog,true);list.reset();
        const rows=()=>[...box.querySelectorAll('.sy-auth-equipment-row')];
        const history=Array.isArray(localDraft[index])?localDraft[index]:[];
        for(let j=1;j<history.length;j++)box.querySelector('.sy-auth-equipment-add').click();
        history.forEach((v,i)=>{
          const row=rows()[i];if(!row)return;
          const [sn,ua,type,model]=row.children;
          sn.value=v[0];type.value=v[2];type.dispatchEvent(new Event('change'));ua.value=v[1];
          const repeat=type.value==='REPETIDOR';
          if(!repeat||!authRepeaterModel(sn.value,type.value)){
            const saved=repeat?authShortRepeaterName(v[3]):v[3];
            if(saved&&[...model.options].some(o=>o.value===saved))model.value=saved;
          }
        });
        const state=()=>rows().map(row=>[...row.children].slice(0,4).map(el=>el.value));
        const prepare=(types)=>{
          if(!activeForm()||group.hidden||lcToaRowsOccupied({state}))return;
          for(let j=1;j<types.length;j++)box.querySelector('.sy-auth-equipment-add').click();
          const r=rows();
          types.forEach((type,i)=>{
            const sel=r[i]?.children[2];
            if(sel&&type&&[...sel.options].some(o=>o.value===type)){sel.value=type;sel.dispatchEvent(new Event('change',{bubbles:true}));}
          });
          persist();
        };
        lcModes.entries.push({index,label,equipment:true,optional,state,group,prepare,get:()=>list.read(true),validate:()=>list.read()});
        return;
      }
      const row=document.createElement('div');row.className='sy-template-field';
      const title=document.createElement('label');const field=document.createElement('input');field.className='sy-auth-input';field.id='sy-fill-'+index;field.autocomplete='off';field.value=typeof localDraft[index]==='string'?localDraft[index]:parts[2];
      title.htmlFor=field.id;title.textContent=label;row.append(title,field);host.append(row);
      if(/SERIE|MAC|\bONT\b|\bUA\b/i.test(label)){
        const scan=document.createElement('button');scan.type='button';scan.className='sy-template-ocr';scan.textContent='🎯 Escanear';scan.setAttribute('aria-pressed','false');scan.title='Selecciona una foto del chat (Esc para cancelar)';
        scan.onclick=()=>lcOpenOcr(field,/mac/i.test(label)?'MAC':/\bua\b/i.test(label)?'UA':'Serie',null,scan);row.append(scan);
      }
      lcModes.entries.push({index,label,state:()=>field.value,get:()=>/\b(?:REPETIDOR|MESH)\b/i.test(label) ? lcRepeaterFieldText(field.value) : field.value.trim()});
    });
    const persist=()=>{
      if(lcCurrentTicket()!==String(f.ticketnum)||lcModes.rendered!==signature)return;
      f.lcFieldDrafts||={}; f.lcFieldDrafts[key]=Object.fromEntries(lcModes.entries.map(e=>[e.index,e.state()]));
    };
    const persistAndUpdate=()=>{persist();lcRenderToaEquipment(lcToa.sot,lcToa.result,lcToa.busy);};
    host.oninput=persistAndUpdate;host.onchange=persistAndUpdate;host.onclick=()=>queueMicrotask(persistAndUpdate);
    for(const ev of ['keydown','keyup','keypress'])host['on'+ev]=e=>e.stopPropagation();
    if(optionalGroups.size){host.append(restore);syncPlanGroups();}
    const apply=document.createElement('button');apply.type='button';apply.className='shy-btn sy-tpl-apply';apply.textContent='Aplicar';
    apply.onclick=()=>{
      if(lcCurrentTicket()!==String(f.ticketnum)||!lcCanEditFields(f)||tplResolvedKey(f)!==key)return;
      const values=[];
      for(const e of lcModes.entries){
        if(e.optional&&omitted.has(e.optional)){values.push('');continue;}
        const v=e.equipment&&e.state().some(r=>r.some(Boolean))?e.validate():e.get();
        if(e.equipment&&e.state().some(r=>r.some(Boolean))&&!v)return;
        values.push(v);
      }
      if(f.obsEdited&&String(f.obs||'').trim()&&!window.confirm('¿Reemplazar el texto editado por esta plantilla?'))return;
      const obs=document.getElementById('shy-obs');obs.value=lcPlanText(lines,lcModes.entries,values,omitted);obs.dispatchEvent(new Event('input',{bubbles:true}));
      showToast('Plantilla completada. No se ha enviado.', 'info');
    };host.append(apply);
  }
  function lcInitTools() {
    const id=(x)=>document.getElementById(x);
    const locate=()=>{const key=lcCurrentTicket();return key?shyEnsureForm(key):null;};
    id('sy-template-mode').onchange=e=>{lcModes.mode=e.target.value==='fields'?'fields':'simple';shyRender();};
    id('sy-toa-equipment-prepare').onclick=lcPrepareFromToa;
    id('sy-template-fallback').onchange=e=>{
      const f=locate();if(!lcCanEditFields(f))return;
      const auto=tplDetect(f.ticketnum);if(auto&&auto!=='cintillo_?')return;
      const old=f.lcLocalTemplate||'';
      if(f.obsEdited&&String(f.obs||'').trim()&&!window.confirm('¿Cambiar la gestión y reemplazar el texto editado?')){e.target.value=old;return;}
      if(e.target.value){f.obsEdited=false;f.obsAuto=true;}
      else if(f.obsAuto&&!f.obsEdited){f.obs='';f.obsDirty=true;shySaveDraft(f);}
      f.lcLocalTemplate=e.target.value||null;f.updated=Date.now();shySave();shyRender();
    };
    const panel=id('sy-sac-panel'), toggle=id('sy-sac-toggle'), serial=id('sy-sac-serial'), filter=id('sy-sac-filter'), submit=id('sy-sac-search');
    let rows=[], sequence=0, position=null, drag=null;
    const sacStatus=(message,state='idle')=>{panel.dataset.status=state;lcShowStatus('sy-sac-status',message);};
    const place=(x,y)=>{
      const maxX=Math.max(4,innerWidth-panel.offsetWidth-4),maxY=Math.max(4,innerHeight-panel.offsetHeight-4);
      position={x:Math.min(maxX,Math.max(4,x)),y:Math.min(maxY,Math.max(4,y))};
      panel.style.left=position.x+'px';panel.style.top=position.y+'px';
    };
    const reclamp=()=>{if(position&&panel.matches(':popover-open')&&!drag)place(position.x,position.y);};
    const handle=id('sy-sac-handle');
    handle.onpointerdown=e=>{
      if(e.button!==0||!e.isPrimary||e.target.closest('button')||!position)return;
      drag={id:e.pointerId,dx:e.clientX-position.x,dy:e.clientY-position.y};handle.setPointerCapture(e.pointerId);
    };
    handle.onpointermove=e=>{if(drag?.id===e.pointerId)place(e.clientX-drag.dx,e.clientY-drag.dy);};
    handle.onlostpointercapture=()=>{drag=null;reclamp();};
    handle.onpointercancel=()=>{drag=null;reclamp();};
    window.addEventListener('resize',reclamp,{passive:true});
    if(typeof ResizeObserver!=='undefined')new ResizeObserver(reclamp).observe(panel);
    const close=()=>{++sequence;drag=null;panel.hidePopover();toggle.setAttribute('aria-expanded','false');serial.value='';filter.value='';rows=[];paint();submit.disabled=false;sacStatus('Introduce una serie ONT.');toggle.focus();};
    const paint=()=>{
      const body=id('sy-sac-body'), q=shyNorm(filter.value);body.replaceChildren();
      for(const r of rows.filter(x=>shyNorm([x.date,x.action,x.status].join(' ')).includes(q))){
        const tr=body.insertRow();
        const action=tr.insertCell();
        const entry=document.createElement('span');
        entry.className='sy-sac-action';
        action.append(entry);
        const status=String(r.status||'').trim();
        const key=shyNorm(status);
        let color,label;
        if(/^(?:failed|failure|error|fallido|fallida|rechazado|rechazada)$/.test(key)){
          color='red';label='Fallido';
        }else if(/^(?:success|successful|exito|exitoso|exitosa|completado|completada|correcto|correcta)$/.test(key)){
          color='green';label='Exitoso';
        }
        if(color){
          const light=document.createElement('img');
          const path='assets/status-light-'+color+'16.png';
          light.src=getAssetUrl(path)||path;
          light.className='sy-sac-state-light';
          light.width=16;
          light.height=16;
          light.alt=label;
          entry.append(light);
        }else{
          const badge=document.createElement('span');
          badge.className='sy-sac-badge';
          badge.textContent=status||'—';
          entry.append(badge);
        }
        const name=document.createElement('span');
        name.className='sy-sac-action-text';
        name.textContent=r.action||'—';
        entry.append(name);
        tr.insertCell().textContent=r.date||'—';
      }
      id('sy-sac-table').hidden=!body.rows.length;
      id('sy-sac-filter-wrap').hidden=!rows.length;
      return body.rows.length;
    };
    toggle.onclick=()=>{
      if(panel.matches(':popover-open')){close();return;}
      if(isDisabledInThisTab)return;
      panel.showPopover();
      const a=(toggle.closest('.sy-tool-row') || toggle).getBoundingClientRect();
      place(position?.x??a.left-panel.offsetWidth-8,position?.y??a.top);
      toggle.setAttribute('aria-expanded','true');serial.focus();
    };
    id('sy-sac-close').onclick=close;panel.onkeydown=e=>{e.stopPropagation();if(e.key==='Escape'){e.preventDefault();close();}};
    filter.oninput=()=>{const n=paint();if(rows.length)sacStatus(n?n+' de '+rows.length+' registros':'Ningún registro coincide con el filtro.',n?'ready':'empty');};
    panel.onsubmit=async e=>{
      e.preventDefault();if(submit.disabled||isDisabledInThisTab)return;
      const value=authIdentifier(serial.value);
      rows=[];filter.value='';paint();
      if(!/^(?:[A-Z][A-Z0-9]{9,19}|(?:48575443|5A544547)[A-F0-9]{6,12})$/.test(value)||/^[A-F0-9]{12}$/.test(value)){sacStatus('Ingresa una serie ONT válida, no una MAC.','error');return;}
      serial.value=value;submit.disabled=true;const q=++sequence;sacStatus('Consultando historial…','loading');
      const response=await chrome.runtime.sendMessage({action:'shyrleySacLookup',serial:value}).catch(()=>null);
      if(q!==sequence)return;submit.disabled=false;
      if(!response?.ok){sacStatus(({no_tab:'Abre SAC e inicia sesión en otra pestaña de Edge.',auth:'La sesión de SAC no está activa.',unexpected:'No encontré una tabla de historial reconocible en SAC.'})[response?.status]||'No se pudo consultar SAC en esta sesión.','error');return;}
      rows=Array.isArray(response.rows)?response.rows:[];paint();sacStatus(rows.length?rows.length+' registros · hasta 25 resultados':'Sin registros para esa serie.',rows.length?'ready':'empty');
    };
  }

  function syncAdvisorEditor() {
    const name = document.getElementById('sy-asesor');
    const account = document.getElementById('sy-auth-advisor');
    if (name && advisorProfile) name.value = advisorProfile.name;
    if (account && advisorProfile) account.value = advisorProfile.account;
  }

  function initAdvisorEditor(container) {
    const form = container.querySelector('#sy-profile-form');
    const name = container.querySelector('#sy-asesor');
    const account = container.querySelector('#sy-auth-advisor');
    const save = container.querySelector('#sy-profile-save');
    const status = container.querySelector('#sy-profile-status');
    syncAdvisorEditor();
    for (const event of ['keydown', 'keyup', 'keypress']) {
      form.addEventListener(event, (e) => e.stopPropagation());
    }
    form.addEventListener('input', () => { status.hidden = true; });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      status.hidden = false;
      const profile = normalizeAdvisorProfile(name.value, account.value);
      if (!profile) {
        status.textContent = 'Ingresa tu nombre y una cuenta E válida.';
        return;
      }
      save.disabled = true;
      try {
        await chrome.storage.local.set({ [PROFILE_KEY]: profile });
        useAdvisorProfile(profile);
        status.textContent = 'Perfil guardado.';
      } catch {
        status.textContent = 'No se pudo guardar el perfil.';
      } finally {
        save.disabled = false;
      }
    });
  }

  function useAdvisorProfile(profile) {
    if (!profile) return;
    const first = !advisorProfile;
    if (!first && advisorProfile.name === profile.name && advisorProfile.account === profile.account) return;
    advisorProfile = profile;
    if (first) {
      isDisabledInThisTab = sessionStorage.getItem('shyrley_tab_disabled') === 'true';
      isScanningQueue = !isDisabledInThisTab;
      initUI();
      return;
    }
    syncAdvisorEditor();
    authMigrateLegacy();
    authUpdatePreview();
    authRefreshCounters();
    tplKickSoon();
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[PROFILE_KEY]) return;
    const saved = changes[PROFILE_KEY].newValue;
    useAdvisorProfile(normalizeAdvisorProfile(saved?.name, saved?.account));
  });

  (async () => {
    try {
      const data = await chrome.storage.local.get([PROFILE_KEY, DEFAULT_APPLIED_KEY]);
      if (advisorProfile) return;
      // Una sola vez: fija el nuevo usuario por defecto. Los cambios posteriores se respetan.
      if (!data[DEFAULT_APPLIED_KEY]) {
        await chrome.storage.local.set({ [PROFILE_KEY]: DEFAULT_ADVISOR_PROFILE, [DEFAULT_APPLIED_KEY]: true });
        if (!advisorProfile) useAdvisorProfile(DEFAULT_ADVISOR_PROFILE);
        return;
      }
      const saved = data[PROFILE_KEY];
      const storedProfile = normalizeAdvisorProfile(saved?.name, saved?.account);
      if (storedProfile) { useAdvisorProfile(storedProfile); return; }

      const legacy = normalizeAdvisorProfile(localStorage.getItem(TPL_NAME_KEY), localStorage.getItem(AUTH_ADVISOR_KEY));
      if (legacy) {
        await chrome.storage.local.set({ [PROFILE_KEY]: legacy });
        if (!advisorProfile) useAdvisorProfile(legacy);
        return;
      }
    } catch { /* Si el almacenamiento no está disponible, usar el perfil base. */ }
    if (!advisorProfile) useAdvisorProfile(DEFAULT_ADVISOR_PROFILE);
  })();

})();
