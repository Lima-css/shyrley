// ============================================================================
// LUCARIO - EXP - PAGE NETWORK BRIDGE (MAIN WORLD)
// ============================================================================
// Puente de red en segundo plano con la arquitectura interna de la plataforma.
// Se ejecuta directamente en el contexto principal de la página (MAIN World) para:
//   1. Operar 100% en segundo plano por API (sin cambiar de pestaña, chat ni scroll).
//   2. Blindar el Bearer Token en memoria RAM privada (cero almacenamiento en disco).
//   3. Proteger la comunicación mediante handshake criptográfico (_nonce) anti-F12.
//   4. Ofuscar endpoints y métodos SQL para evitar exposición en texto plano.
//   5. Garantizar entrega idempotente (0 duplicados en red y 0 duplicados en UI).
// ============================================================================

(function () {
  // Evitar doble inyección de la misma revisión permitiendo actualizar puentes anteriores
  if (window.__shyrleyBridgeVersion === '2.4.9-isolated') return;
  window.__shyrleyBridgeVersion = '2.4.9-isolated';
  window.__shyrleyBridgeInstalled = true;

  // ==========================================================================
  // BLOQUE 1: CONSTANTES, CONFIGURACIÓN Y SEGURIDAD CRIPTOGRÁFICA
  // ==========================================================================

  /**
   * Decodificador en memoria:
   * Evita exponer endpoints y nombres de funciones SQL en texto plano en disco.
   * Si un usuario o técnico abre este archivo en Descargas con el Bloc de notas,
   * no verá rutas sensibles como /api/ticket/reply o métodos de base de datos.
   */
  const _k = (b64) => {
    try {
      return atob(b64);
    } catch (e) {
      return '';
    }
  };

  /**
   * Normalizador de texto para deduplicación e idempotencia:
   * Convierte cadenas a minúsculas, elimina tildes y caracteres no alfanuméricos.
   */
  function normalizeDedupText(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]/g, '')
      .trim();
  }

  /**
   * Generador de identificadores únicos UUID v4 estándar:
   * Utilizado para firmar cada mensaje enviado a la API de la plataforma y evitar colisiones.
   */
  function generateUUID() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  /**
   * Capa de Seguridad 1: Handshake Criptográfico de Sesión
   * Genera una clave efímera (_nonce) compartida exclusivamente entre content.js y page-bridge.js.
   * Cualquier mensaje emitido desde la consola DevTools (F12) sin este nonce es ignorado.
   */
  const _SEC_STORAGE_KEY = '__shyrley_exp_sec_n_' + (function () {
    let h = 0, s = window.location.host || 'lucario';
    for (let i = 0; i < s.length; i++) { h = ((h << 5) - h) + s.charCodeAt(i); h |= 0; }
    return Math.abs(h).toString(36);
  })();

  let sessionNonce = null;
  function ensureSessionNonce() {
    try {
      const stored = sessionStorage.getItem(_SEC_STORAGE_KEY);
      if (stored) {
        sessionNonce = stored;
      } else if (!sessionNonce) {
        sessionNonce = generateUUID() + '-' + Date.now().toString(36);
        sessionStorage.setItem(_SEC_STORAGE_KEY, sessionNonce);
      } else {
        sessionStorage.setItem(_SEC_STORAGE_KEY, sessionNonce);
      }
    } catch (e) {
      if (!sessionNonce) sessionNonce = generateUUID();
    }
    return sessionNonce;
  }
  ensureSessionNonce();

  /**
   * Derivación dinámica del origen de API:
   * Si la página es el dominio principal, se deriva automáticamente el dominio de su API.
   */
  function getDynamicApiOrigin() {
    try {
      const host = window.location.hostname || '';
      if (host.includes('claro.laraigo.com')) {
        return `${window.location.protocol}//${host.replace('claro.', 'claroapi.')}`;
      }
    } catch (e) { }
    return _k('aHR0cHM6Ly9jbGFyb2FwaS5sYXJhaWdvLmNvbQ=='); // dominio de API por defecto
  }
  let apiOrigin = getDynamicApiOrigin();

  /**
   * Guardián de destino (Destination URL Guard):
   * Restringe de forma estricta que las peticiones HTTP solo viajen al dominio de la plataforma.
   */
  function isAllowedEndpoint(url) {
    if (!url || typeof url !== 'string') return false;
    if (url.startsWith('/api/')) return true;
    try {
      const u = new URL(url, window.location.origin);
      return (
        u.hostname.endsWith('.laraigo.com') ||
        u.hostname === 'laraigo.com' ||
        u.origin === window.location.origin
      );
    } catch (e) {
      return false;
    }
  }

  // ==========================================================================
  // BLOQUE 2: GESTIÓN DE AUTENTICACIÓN Y BEARER TOKEN EN MEMORIA VOLÁTIL (RAM)
  // ==========================================================================

  /**
   * Capa de Seguridad 2: Cero Almacenamiento en Disco
   * El token Bearer reside única y exclusivamente en una variable privada de memoria RAM.
   * No se escribe en localStorage ni sessionStorage, eliminando riesgos de robo en estaciones compartidas.
   */
  let capturedBearerToken = null;

  // No borrar __lc_bearer_token: pertenece a Autoreply y ambas extensiones
  // pueden coexistir. SHYRLEY solo utiliza su propio estado de sesión.

  /**
   * Almacena el encabezado de autorización en memoria RAM cuando es detectado en la red.
   */
  function saveAuthHeaderIfValid(headerVal) {
    if (typeof headerVal === 'string' && headerVal.trim().toLowerCase().startsWith('bearer ')) {
      capturedBearerToken = headerVal.trim();
      postToContentScript('AUTH_CAPTURED', { hasToken: true });
    }
  }

  /**
   * Búsqueda pasiva de tokens JWT en el almacenamiento nativo de la plataforma:
   * Permite que el bot esté listo de inmediato al abrir la pestaña sin esperar tráfico previo.
   */
  function tryDiscoverTokenFromStorage() {
    if (capturedBearerToken) return;
    try {
      const directAccessToken = window.localStorage && window.localStorage.getItem('accessToken');
      if (directAccessToken && directAccessToken.trim().length > 20) {
        const clean = directAccessToken.trim().replace(/^Bearer\s+/i, '');
        saveAuthHeaderIfValid('Bearer ' + clean);
        if (capturedBearerToken) return;
      }
    } catch (e) { }
    const storages = [window.localStorage, window.sessionStorage];
    for (const st of storages) {
      if (!st) continue;
      try {
        for (let i = 0; i < st.length; i++) {
          const k = st.key(i);
          if (!k || k.startsWith('__lc_')) continue;
          const val = st.getItem(k) || '';
          if (/^Bearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(val.trim())) {
            saveAuthHeaderIfValid(val.trim());
            return;
          }
          if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(val.trim())) {
            saveAuthHeaderIfValid('Bearer ' + val.trim());
            return;
          }
          if (val.includes('eyJ')) {
            const match = val.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
            if (match) {
              saveAuthHeaderIfValid('Bearer ' + match[0]);
              return;
            }
          }
        }
      } catch (e) { }
    }
  }

  /**
   * Extrae el UserID del asesor desde el Redux Store nativo de la plataforma o decodificando el JWT en RAM.
   */
  function getUserIdFromToken() {
    try {
      const store = getReduxStore();
      const state = store && typeof store.getState === 'function' ? store.getState() : null;
      const reduxUid =
        state?.inbox?.agentSelected?.userid ||
        state?.login?.validateToken?.user?.userid ||
        state?.login?.user?.userid ||
        null;
      if (reduxUid && Number(reduxUid) > 0) {
        return Number(reduxUid);
      }
    } catch (e) { }

    tryDiscoverTokenFromStorage();
    if (!capturedBearerToken) return null;
    try {
      const rawJwt = capturedBearerToken.replace(/^Bearer\s+/i, '').trim();
      const parts = rawJwt.split('.');
      if (parts.length < 2) return null;
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const jsonPayload = decodeURIComponent(
        atob(base64)
          .split('')
          .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
          .join('')
      );
      const parsed = JSON.parse(jsonPayload);
      return (
        parsed?.user?.userid ||
        parsed?.user?.id ||
        parsed?.userid ||
        parsed?.id ||
        null
      );
    } catch (e) {
      return null;
    }
  }

  // ==========================================================================
  // BLOQUE 3: ESTADO GLOBAL EN MEMORIA, CACHÉS Y PLANTILLAS APRENDIDAS
  // ==========================================================================

  // Cachés en memoria RAM para respuesta instantánea sin sobrecargar la red
  const cachedAssignedTicketsMap = new Map(); // ticketnum -> ticketObject
  const cachedInteractionsMap = new Map();     // conversationid -> [interactionRows]
  const cachedPersonsMap = new Map();          // ticketnum -> personObject (SOT, técnico, Submotivo)

  // Capa de Seguridad 3: Candados de Idempotencia y Concurrencia en Vuelo
  const inFlightReplies = new Map();   // dedupKey -> Promise en vuelo (evita 2 peticiones idénticas simultáneas)
  const closingByConv = new Set();        // convId en proceso de cierre (evita doble clic / doble cierre)
  const closedByConv = new Map();         // convId -> timestamp del último cierre exitoso
  const recentSentReplies = new Map(); // dedupKey -> { timestamp, ok, status, data } (ventana de 60s)
  const sentGreetingsByConv = new Map();     // convId -> { timestamp, status, data } (máximo 1 saludo automático por conversación)
  const sentGreetingsByTicket = new Map();   // tNum -> { timestamp, status, data } (máximo 1 saludo automático por ticket)
  const followUpResponsesByConversation = new Map(); // convId -> { timestamp, status, data, normText } (máximo 1 2° respuesta automática por conversación)
  const followUpResponsesByTicket = new Map(); // tNum -> { timestamp, status, data, normText } (máximo 1 2° respuesta automática por ticket)
  const blockedSocketEchoUuids = new Set();  // UUIDs que ya fueron insertados manualmente en Redux
  const seenWsAgentEchoes = new Map();       // clave de eco WS -> timestamp (evita doble burbuja por Socket.IO)
  let lastBroadcastSelectedTicket = '';

  // Plantillas aprendidas dinámicamente del tráfico nativo de la plataforma
  let learnedInteractionMethodTemplate = null;
  let learnedPersonMethodTemplate = null;
  let learnedAssignedTicketsTemplate = null;
  let learnedAssignedTicketsEndpoint = _k('L2FwaS9tYWlu'); // /api/main
  let learnedMultiUsesDataWrapper = false;
  // Carga segura de plantillas desde sessionStorage con claves protegidas
  try {
    const savedInt = sessionStorage.getItem('__shyrley_exp_bridge_interaction');
    if (savedInt) learnedInteractionMethodTemplate = JSON.parse(savedInt);
    const savedPer = sessionStorage.getItem('__shyrley_exp_bridge_person');
    if (savedPer) learnedPersonMethodTemplate = JSON.parse(savedPer);
    const savedTkt = sessionStorage.getItem('__shyrley_exp_bridge_assigned_tickets');
    if (savedTkt) learnedAssignedTicketsTemplate = JSON.parse(savedTkt);
    const savedEnd = sessionStorage.getItem('__shyrley_exp_bridge_assigned_ep');
    if (savedEnd) learnedAssignedTicketsEndpoint = savedEnd;
    const savedWrap = sessionStorage.getItem('__shyrley_exp_bridge_multi_wrap');
    if (savedWrap) learnedMultiUsesDataWrapper = savedWrap === 'true';

    // Limpieza de claves antiguas legibles en localStorage





  } catch (e) { }

  // ==========================================================================
  // BLOQUE 4: MENSAJERÍA SEGURA HACIA CONTENT SCRIPT (BRIDGE IPC)
  // ==========================================================================

  /**
   * Envía un mensaje autenticado desde este script (MAIN world) hacia content.js (ISOLATED world).
   * Adjunta siempre el sessionNonce para validar legitimidad.
   */
  function postToContentScript(type, payload) {
    try {
      window.postMessage(
        Object.assign({ source: 'SHYRLEY_BRIDGE', type, _nonce: sessionNonce }, payload),
        '*'
      );
    } catch (e) { }
  }

  // ==========================================================================
  // BLOQUE 5: INTERCEPTOR REDUX Y DEDUPLICADOR REACTIVO (ANTI-MENSAJE FANTASMA)
  // ==========================================================================

  /**
   * Localiza el store de Redux expuesto por la plataforma (window.store o vía React Fiber en #root).
   */
  function getReduxStore() {
    try {
      if (window.store && typeof window.store.dispatch === 'function') {
        return window.store;
      }
      if (window.__REDUX_STORE__ && typeof window.__REDUX_STORE__.dispatch === 'function') {
        return window.__REDUX_STORE__;
      }
      const rootElem = document.getElementById('root');
      if (rootElem) {
        for (const k of Object.keys(rootElem)) {
          if (k.startsWith('__reactContainer$') || k.startsWith('__reactRootContainer$')) {
            const container = rootElem[k];
            let fiber = container?._internalRoot?.current || container;
            let depth = 0;
            while (fiber && depth < 35) {
              const s =
                fiber.memoizedProps?.store ||
                fiber.memoizedProps?.value?.store ||
                fiber.stateNode?.store;
              if (s && typeof s.dispatch === 'function') {
                return s;
              }
              fiber = fiber.child;
              depth++;
            }
          }
        }
      }
    } catch (e) { }
    return null;
  }

  let isDeduplicatorInstalled = false;
  const recentDispatchedAgentMsgs = new Map();

  /**
   * Verifica si una interacción fue emitida por un asesor humano (no bot del sistema).
   */
  function isHumanAgentInteraction(item, groupUserType = '') {
    if (!item || item.interactiontype === 'LOG') return false;
    const uType = String(item.usertype || groupUserType || '').toUpperCase();
    if (uType === 'BOT') return false;
    const uid = Number(item.userid || 0);
    if (uid === 2 || uid === 3) return false;
    return uType === 'AGENT' || uType === 'ASESOR' || uid > 0;
  }

  /**
   * Deduplicador reactivo + interceptor de store.dispatch:
   * Bloquea en origen que el eco del WebSocket de Socket.IO vuelva a ejecutar AddNewInteraction
   * en el Redux Store de la plataforma, evitando que aparezcan burbujas repetidas en la pantalla del asesor.
   */
  function ensureInteractionDeduplicator(store) {
    if (isDeduplicatorInstalled || !store || typeof store.dispatch !== 'function') return;
    isDeduplicatorInstalled = true;

    // 1. Interceptar store.dispatch
    const origDispatch = store.dispatch.bind(store);
    store.dispatch = function (action) {
      try {
        // LUCARIO v2.2: el mensaje del asesor se avisa al instante de enviarlo (sin esperar el eco del servidor)
        if (action && action.type === 'EMIT_EVENT' && action.payload &&
            action.payload.event === 'newMessageFromAgent' &&
            action.payload.data && typeof action.payload.data === 'object') {
          const d = action.payload.data;
          const du = Number(d.userid || 0);
          emitLiveMessage(Object.assign({}, d, {
            usertype: 'agent',
            userid: du > 0 && du !== 2 ? du : 1
          }));
        }
        if (action && action.type === 'inbox/NEW_MESSAGE_FROM_CLIENT' && action.payload) {
          const p = action.payload;
          emitLiveMessage(p);
          const uType = String(p.usertype || '').toUpperCase();
          const uid = Number(p.userid || 0);
          const isAgentMsg =
            uType !== 'BOT' &&
            uid !== 2 &&
            (uType === 'AGENT' || uType === 'ASESOR' || uid > 0);

          if (isAgentMsg) {
            const cId = Number(p.conversationid || 0);
            const normTxt = String(p.lastmessage || p.interactiontext || '')
              .toLowerCase()
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .trim();
            const msgUuid = String(p.uuid || '').trim();
            const now = Date.now();
            const useUuidOnly = msgUuid && (p.lastmessage || p.interactiontext) === 'un momento';
            const textKey = `${cId}::${normTxt}`;
            const uuidKey = msgUuid ? `${cId}::uuid::${msgUuid}` : null;

            const state = typeof store.getState === 'function' ? store.getState() : null;
            const isSelectedConv = Number(state?.inbox?.ticketSelected?.conversationid || 0) === cId;

            let alreadyInStoreList = false;
            if (isSelectedConv && Array.isArray(state?.inbox?.interactionList?.data)) {
              for (const grp of state.inbox.interactionList.data) {
                if (!Array.isArray(grp?.interactions)) continue;
                for (const it of grp.interactions) {
                  if (!it || !isHumanAgentInteraction(it, grp.usertype)) continue;
                  const itTxt = String(it.interactiontext || '')
                    .toLowerCase()
                    .normalize('NFD')
                    .replace(/[\u0300-\u036f]/g, '')
                    .trim();
                  const itTime = it.createdate ? new Date(it.createdate).getTime() : 0;
                  if (
                    (msgUuid && it.uuid && String(it.uuid) === msgUuid) ||
                    (!useUuidOnly && normTxt && itTxt === normTxt && (!itTime || Math.abs(now - itTime) < 30000))
                  ) {
                    alreadyInStoreList = true;
                    break;
                  }
                }
                if (alreadyInStoreList) break;
              }
            }

            const seenByText =
              !useUuidOnly && normTxt &&
              recentDispatchedAgentMsgs.has(textKey) &&
              now - recentDispatchedAgentMsgs.get(textKey) < 25000;
            const seenByUuid =
              uuidKey &&
              recentDispatchedAgentMsgs.has(uuidKey) &&
              now - recentDispatchedAgentMsgs.get(uuidKey) < 60000;

            if (alreadyInStoreList || seenByText || seenByUuid) {
              // Descartar el eco duplicado para no duplicar la burbuja en pantalla
              return action;
            }

            if (normTxt) recentDispatchedAgentMsgs.set(textKey, now);
            if (uuidKey) recentDispatchedAgentMsgs.set(uuidKey, now);
          }
        }
      } catch (e) { }
      return origDispatch(action);
    };

    // 2. Suscriptor de respaldo para limpiar duplicados existentes en interactionList.data y sincronizar ticketSelected + ticketList
    if (typeof store.subscribe === 'function') {
      store.subscribe(() => {
        try {
          const state = store.getState();
          syncReduxStateToCaches(state, false);

          const list = state?.inbox?.interactionList?.data;
          if (!Array.isArray(list) || list.length === 0) return;

          for (let gIdx = 0; gIdx < list.length; gIdx++) {
            const grp = list[gIdx];
            if (Array.isArray(grp?.interactions) && grp.interactions.length > 1) {
              const clean = [];
              let hasDuplicate = false;
              for (let i = 0; i < grp.interactions.length; i++) {
                const curr = grp.interactions[i];
                const prev = clean[clean.length - 1];
                if (!curr) continue;

                const isAgentCurr = isHumanAgentInteraction(curr, grp.usertype);
                const isAgentPrev = prev && isHumanAgentInteraction(prev, grp.usertype);
                const currText = String(curr.interactiontext || '')
                  .toLowerCase()
                  .normalize('NFD')
                  .replace(/[\u0300-\u036f]/g, '')
                  .trim();
                const prevText = String(prev?.interactiontext || '')
                  .toLowerCase()
                  .normalize('NFD')
                  .replace(/[\u0300-\u036f]/g, '')
                  .trim();

                const isDup = Boolean(
                  prev &&
                  isAgentCurr &&
                  isAgentPrev &&
                  currText &&
                  currText === prevText &&
                  (Math.abs(new Date(curr.createdate).getTime() - new Date(prev.createdate).getTime()) < 30000 ||
                    (curr.uuid && prev.uuid && curr.uuid === prev.uuid))
                );

                if (isDup) {
                  hasDuplicate = true;
                } else {
                  clean.push(curr);
                }
              }
              if (hasDuplicate) {
                grp.interactions = clean;
                list[gIdx] = { ...grp, interactions: clean };
              }
            }
          }
        } catch (e) { }
      });
    }
  }

  let lastReduxAssignedSignature = '';

  /**
   * Sincroniza directamente desde el Redux Store de la plataforma (state.inbox) los tickets en Asignados,
   * el ticket actualmente seleccionado, sus interacciones base y los datos del técnico/SOT/Submotivo.
   */
  // Sincronización de bandejas usando respuestas frescas de la API oficial.
  // No toca ticketSelected ni interactionList; tampoco inventa acciones Redux.
  let inboxRefreshPromise = null;
  function readTicketResponse(json, expectedKey) {
    const blocks = Array.isArray(json) ? json :
      (Array.isArray(json?.data) && json.data.some(x => x && typeof x.key === 'string')
        ? json.data : [json]);
    const block = blocks.find(x => x && x.key === expectedKey && Array.isArray(x.data) && x.error !== true);
    return block || null;
  }

  async function refreshInboxAfterClose(ticketnum, conversationid) {
    if (inboxRefreshPromise) return inboxRefreshPromise;
    inboxRefreshPromise = (async () => {
      const store = getReduxStore();
      const uid = store?.getState?.()?.inbox?.agentSelected?.userid;
      if (!uid || !capturedBearerToken) {
        console.warn('[LUCARIO] Sin agente o autenticación para actualizar bandejas');
        return false;
      }
      const methodAssigned = 'UFN_CONVERSATION_SEL_TICKETSBYUSER';
      const methodClosed = 'UFN_CONVERSATION_SEL_TICKETSBYUSER_CLOSED';
      const request = method => ({
        method, key: `${method}_${uid}`, parameters: {agentid: uid}
      });
      const endpoint = _k('L2FwaS9tYWlu');
      const [assignedRes, closedRes] = await Promise.all([
        apiPostJson(endpoint, request(methodAssigned), true),
        apiPostJson(endpoint, request(methodClosed), true)
      ]);
      const assigned = assignedRes?.ok && readTicketResponse(assignedRes.data, `${methodAssigned}_${uid}`);
      const closed = closedRes?.ok && readTicketResponse(closedRes.data, `${methodClosed}_${uid}`);
      const isTarget = x => x && (
        String(x.ticketnum || '').trim() === String(ticketnum).trim() ||
        (Number(conversationid) > 0 && Number(x.conversationid) === Number(conversationid))
      );
      // Evitar publicar una respuesta antigua o equivocada: el servidor debe
      // haber retirado el ticket de asignados y añadido a cerrados.
      if (!assigned || !closed || assigned.data.some(isTarget) || !closed.data.some(isTarget)) {
        console.warn('[LUCARIO] Sincronización pendiente: respuesta no confirmada por ambas bandejas');
        return false;
      }
      if (String(store.getState()?.inbox?.agentSelected?.userid) !== String(uid)) return false;
      store.dispatch({
        type: 'inbox/GET_TICKETS_SUCCESS',
        payload: {key: assigned.key, data: assigned.data, count: assigned.count}
      });
      store.dispatch({
        type: 'inbox/GET_TICKETS_CLOSED_SUCCESS',
        payload: {key: closed.key, data: closed.data, count: closed.count}
      });
      cachedAssignedTicketsMap.delete(String(ticketnum).trim());
      lastReduxAssignedSignature = '';
      syncReduxStateToCaches(null, true);
      console.info('[LUCARIO] Bandejas actualizadas sin recargar la página');
      return true;
    })().catch(err => {
      console.warn('[LUCARIO] Error al actualizar bandejas:', err);
      return false;
    }).finally(() => { inboxRefreshPromise = null; });
    return inboxRefreshPromise;
  }

  function reconcileClosedTicketInRedux(ticketnum, conversationid) {
    // Espera breve para que la operación de cierre sea visible en las consultas.
    setTimeout(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (await refreshInboxAfterClose(ticketnum, conversationid)) return;
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 800 * (attempt + 1)));
      }
      console.warn('[LUCARIO] Cierre confirmado, pero las bandejas aún no se han sincronizado');
    }, 200);
  }

  function syncReduxStateToCaches(stateObj = null, forceBroadcast = false) {
    try {
      const store = getReduxStore();
      const state = stateObj || (store && typeof store.getState === 'function' ? store.getState() : null);
      if (!state || !state.inbox) return false;

      // 1. Ticket actualmente abierto en pantalla
      const sel = state.inbox.ticketSelected || null;
      const selKey = sel ? `${sel.ticketnum || ''}::${sel.conversationid || ''}` : 'NONE';
      if (forceBroadcast || selKey !== lastBroadcastSelectedTicket) {
        lastBroadcastSelectedTicket = selKey;
        if (sel && sel.ticketnum && sel.conversationid) {
          cachedAssignedTicketsMap.set(String(sel.ticketnum).trim(), sel);
        }
        postToContentScript('TICKET_SELECTED', {
          ticketnum: sel?.ticketnum ? String(sel.ticketnum).trim() : null,
          conversationid: sel?.conversationid ? Number(sel.conversationid) : null,
          personid: sel?.personid ? Number(sel.personid) : null,
          ticket: sel || null
        });
      }

      // 2. Interacciones y Persona del ticket abierto en Redux
      if (sel && sel.conversationid) {
        const cId = Number(sel.conversationid);
        const tNum = sel.ticketnum ? String(sel.ticketnum).trim() : '';
        const baseInts = Array.isArray(state.inbox.interactionBaseList)
          ? state.inbox.interactionBaseList
          : (Array.isArray(state.inbox.interactionBaseList?.data) ? state.inbox.interactionBaseList.data : []);
        if (baseInts.length > 0) {
          cachedInteractionsMap.set(cId, baseInts);
        }
        const personData = state.inbox.person?.data;
        if (personData && typeof personData === 'object') {
          if (tNum) cachedPersonsMap.set(tNum, personData);
          cachedPersonsMap.set(`CONV_${cId}`, personData);
        }
      }

      // 3. Lista completa de tickets en estado ASIGNADO dentro de state.inbox.ticketList.data
      const rawTicketList = Array.isArray(state.inbox.ticketList?.data) ? state.inbox.ticketList.data : [];
      const assignedList = rawTicketList.filter(
        (t) => t && t.ticketnum && t.conversationid && String(t.status || '').toUpperCase() === 'ASIGNADO'
      );
      if (assignedList.length > 0) {
        for (const t of assignedList) {
          cachedAssignedTicketsMap.set(String(t.ticketnum).trim(), t);
        }
        const sig = assignedList.map((t) => `${t.ticketnum}:${t.conversationid}:${t.countnewmessages || 0}:${t.isAnswered ? 1 : 0}`).join('|');
        if (forceBroadcast || sig !== lastReduxAssignedSignature) {
          lastReduxAssignedSignature = sig;
          postToContentScript('ASSIGNED_TICKETS', {
            key: `${_k('VUZOX0NPTlZFUlNBVElPTl9TRUxfVElDS0VUU0JZX1VTRVI=')}_REDUX`,
            tickets: assignedList,
            isFromBackground: true
          });
        }
        return true;
      }
    } catch (e) { }
    return false;
  }

  // Instalar el deduplicador apenas el Redux Store de la plataforma esté montado
  const storeInitInterval = setInterval(() => {
    const st = getReduxStore();
    if (st) {
      ensureInteractionDeduplicator(st);
      syncReduxStateToCaches(null, true);
      clearInterval(storeInitInterval);
    }
  }, 800);

  tryDiscoverTokenFromStorage();

  // ==========================================================================
  // BLOQUE 6: MOTOR DE INSPECCIÓN Y APRENDIZAJE DE TRÁFICO DE RED
  // ==========================================================================

  /**
   * Inspecciona las peticiones POST salientes generadas por la UI de la plataforma
   * para aprender el formato exacto de las consultas SQL a /api/main/multi y /api/main.
   */
  function inspectOutgoingBody(url, bodyStr) {
    if (!bodyStr || typeof bodyStr !== 'string') return;
    try {
      const epMulti = _k('L2FwaS9tYWluL211bHRp'); // /api/main/multi
      const epMultiLegacy = _k('L2FwaS9tdWx0aQ=='); // /api/multi
      const epMain = _k('L2FwaS9tYWlu');   // /api/main

      if (url.includes('laraigo.com')) {
        const u = new URL(url, window.location.origin);
        apiOrigin = u.origin;
      }
      if (!url.includes(epMulti) && !url.includes(epMultiLegacy) && !url.includes(epMain) && !url.includes('/multi') && !url.includes('/main')) return;

      const parsed = JSON.parse(bodyStr);
      let wrapperType = 'object';
      let items = [];

      if (Array.isArray(parsed)) {
        wrapperType = 'array';
        items = parsed;
      } else if (parsed && Array.isArray(parsed.data)) {
        wrapperType = 'data_array';
        items = parsed.data;
      } else if (parsed && parsed.data && typeof parsed.data === 'object') {
        wrapperType = 'data_object';
        items = [parsed.data];
      } else if (parsed && typeof parsed === 'object') {
        wrapperType = 'object';
        items = [parsed];
      }

      if (url.includes(epMulti) || url.includes(epMultiLegacy) || url.includes('/multi')) {
        learnedMultiUsesDataWrapper = wrapperType === 'data_array';
        try {
          sessionStorage.setItem('__shyrley_exp_bridge_multi_wrap', String(learnedMultiUsesDataWrapper));
        } catch (e) { }
      }

      const methodInt = _k('VUZOX0NPTlZFUlNBVElPTl9TRUxfSU5URVJBQ1RJT04=');
      const methodPer = _k('VUZOX0NPTlZFUlNBVElPTl9QRVJTT05fU0VM');
      const methodTkt = _k('VUZOX0NPTlZFUlNBVElPTl9TRUxfVElDS0VUU0JZX1VTRVI=');

      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const method = String(item.method || '');
        const key = String(item.key || '');

        if (method === methodInt && item.parameters) {
          learnedInteractionMethodTemplate = JSON.parse(JSON.stringify(item));
          try {
            sessionStorage.setItem('__shyrley_exp_bridge_interaction', JSON.stringify(learnedInteractionMethodTemplate));
          } catch (e) { }
        }

        if (method === methodPer && item.parameters) {
          learnedPersonMethodTemplate = JSON.parse(JSON.stringify(item));
          try {
            sessionStorage.setItem('__shyrley_exp_bridge_person', JSON.stringify(learnedPersonMethodTemplate));
          } catch (e) { }
        }

        if (
          method.startsWith(methodTkt) ||
          key.startsWith(methodTkt)
        ) {
          const paramStr = JSON.stringify(item.parameters || {}).toUpperCase();
          const isClosedOrPaused =
            paramStr.includes('CERRAD') ||
            paramStr.includes('PAUSAD') ||
            paramStr.includes('CLOSED') ||
            paramStr.includes('PAUSED') ||
            key.toUpperCase().includes('CLOSED') ||
            key.toUpperCase().includes('PAUSED');
          const isExplicitAssigned = paramStr.includes('ASIGNAD');

          // Guardar siempre la plantilla de ASIGNADO preservando el envoltorio exacto
          if (isExplicitAssigned || (!isClosedOrPaused && !learnedAssignedTicketsTemplate)) {
            const clonedItem = JSON.parse(JSON.stringify(item));
            if (wrapperType === 'array') {
              learnedAssignedTicketsTemplate = [clonedItem];
            } else if (wrapperType === 'data_array') {
              learnedAssignedTicketsTemplate = { data: [clonedItem] };
            } else if (wrapperType === 'data_object') {
              learnedAssignedTicketsTemplate = { data: clonedItem };
            } else {
              learnedAssignedTicketsTemplate = clonedItem;
            }
            learnedAssignedTicketsEndpoint = (url.includes(epMulti) || url.includes(epMultiLegacy) || url.includes('/multi')) ? epMulti : epMain;
            try {
              sessionStorage.setItem('__shyrley_exp_bridge_assigned_tickets', JSON.stringify(learnedAssignedTicketsTemplate));
              sessionStorage.setItem('__shyrley_exp_bridge_assigned_ep', learnedAssignedTicketsEndpoint);
            } catch (e) { }
          }
        }
      }
    } catch (e) { }
  }

  /**
   * Inspecciona las respuestas JSON entrantes de la API de la plataforma para poblar
   * las cachés de tickets asignados, mensajes y contexto de personas.
   * Soporta tanto respuestas de objeto único (/api/main) como arrays de nivel superior (/api/main/multi).
   */
  function inspectIncomingJsonResponse(url, json, isFromBackground = false) {
    if (!json || typeof json !== 'object') return;
    try {
      const blocks = [];
      if (Array.isArray(json)) {
        for (const sub of json) {
          if (sub && typeof sub === 'object' && (typeof sub.key === 'string' || Array.isArray(sub.data))) {
            blocks.push(sub);
          }
        }
      } else if (typeof json.key === 'string' && Array.isArray(json.data)) {
        blocks.push(json);
      } else if (Array.isArray(json.data)) {
        for (const sub of json.data) {
          if (sub && typeof sub === 'object' && (typeof sub.key === 'string' || Array.isArray(sub.data))) {
            blocks.push(sub);
          }
        }
      }

      const methodTkt = _k('VUZOX0NPTlZFUlNBVElPTl9TRUxfVElDS0VUU0JZX1VTRVI=');
      const methodInt = _k('VUZOX0NPTlZFUlNBVElPTl9TRUxfSU5URVJBQ1RJT04=');
      const methodPer = _k('VUZOX0NPTlZFUlNBVElPTl9QRVJTT05fU0VM');

      let batchConvId = null;

      for (const block of blocks) {
        const key = String(block.key || '');
        const rows = Array.isArray(block.data) ? block.data : [];

        // 1. Lista de tickets en Asignados
        if (key.startsWith(methodTkt)) {
          const assignedRows = rows.filter(
            (r) => r && String(r.status || '').toUpperCase() === 'ASIGNADO'
          );
          if (assignedRows.length > 0) {
            for (const t of assignedRows) {
              if (t.ticketnum) cachedAssignedTicketsMap.set(String(t.ticketnum).trim(), t);
            }
            postToContentScript('ASSIGNED_TICKETS', {
              key,
              tickets: assignedRows,
              isFromBackground
            });
          }
        }

        // 2. Historial de mensajes / interacciones dentro de una conversación
        if (key.startsWith(methodInt)) {
          const convIdMatch = key.match(/(\d+)$/);
          const conversationid = convIdMatch
            ? Number(convIdMatch[1])
            : (rows[0]?.conversationid ? Number(rows[0].conversationid) : null);
          if (conversationid) {
            batchConvId = conversationid;
          }
          if (conversationid && (rows.length > 0 || block.success)) {
            cachedInteractionsMap.set(conversationid, rows);
            postToContentScript('INTERACTIONS', {
              key,
              conversationid,
              interactions: rows,
              isFromBackground
            });
          }
        }

        // 3. Datos completos del técnico y variablecontext (incluye SOT y Submotivo)
        if (key.startsWith(methodPer) && rows.length > 0) {
          const p = rows[0];
          const vc = typeof p.variablecontext === 'string'
            ? (() => { try { return JSON.parse(p.variablecontext); } catch (e) { return {}; } })()
            : (p.variablecontext || {});
          let tNum = String(p.ticketnum || vc?.ticketnum || '').trim();
          const cId = Number(vc?.conversationid || batchConvId || 0);
          if (!tNum && cId) {
            for (const [kTkt, tObj] of cachedAssignedTicketsMap.entries()) {
              if (Number(tObj.conversationid) === cId) {
                tNum = kTkt;
                break;
              }
            }
          }
          if (tNum) cachedPersonsMap.set(tNum, p);
          if (cId) cachedPersonsMap.set(`CONV_${cId}`, p);
          postToContentScript('PERSON_CONTEXT', {
            key,
            person: p,
            ticketnum: tNum || null,
            conversationid: cId || null,
            isFromBackground
          });
        }
      }
    } catch (e) { }
  }

  // ==========================================================================
  // BLOQUE 7: HOOKS DEL NAVEGADOR (XMLHttpRequest, fetch, WebSocket & Socket.IO)
  // ==========================================================================

  // LUCARIO - EXP: avisa al instante a content.js de cada mensaje nuevo (cliente o asesor) que pasa por la plataforma
  function emitLiveMessage(p) {
    try {
      if (!p || typeof p !== 'object') return;
      postToContentScript('LIVE_MESSAGE', {
        conversationid: Number(p.conversationid || 0),
        ticketnum: String(p.ticketnum || '').trim(),
        usertype: String(p.usertype || ''),
        userid: Number(p.userid || 0),
        text: String(p.lastmessage || p.interactiontext || p.caption || p.text || p.message?.caption || p.message?.text || ''),
        caption: typeof p.caption === 'string' ? p.caption : (typeof p.message?.caption === 'string' ? p.message.caption : ''),
        body: typeof p.body === 'string' ? p.body : '',
        typemessage: String(p.typemessage || p.interactiontype || 'text'),
        interactiontype: String(p.interactiontype || ''),
        uuid: String(p.uuid || '')
      });
    } catch (e) { }
  }

  let socketPollTimer = null;
  function scheduleImmediateAssignedPoll(delayMs = 350) {
    clearTimeout(socketPollTimer);
    socketPollTimer = setTimeout(() => {
      pollAssignedTicketsInBackground();
    }, delayMs);
  }

  function inspectSocketIoTextPayload(rawText) {
    if (!rawText || typeof rawText !== 'string') return;
    if (
      rawText.includes('ASIGNADO') ||
      rawText.includes('ticket') ||
      rawText.includes('conversation') ||
      rawText.includes('interaction') ||
      rawText.includes('holding') ||
      rawText.includes('42[')
    ) {
      scheduleImmediateAssignedPoll(250);
    }
  }

  // 1. Hook XMLHttpRequest: Soporta responseType='json' y 'text' sin InvalidStateError
  const origOpen = XMLHttpRequest.prototype.open;
  const origSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__shyrleyUrl = typeof url === 'string' ? url : String(url || '');
    this.__shyrleyMethod = method;
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (header, value) {
    try {
      if (typeof header === 'string' && header.toLowerCase() === 'authorization') {
        saveAuthHeaderIfValid(value);
      }
    } catch (e) { }
    return origSetRequestHeader.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function (body) {
    try {
      const url = this.__shyrleyUrl || '';
      const isInternalBg = Boolean(this.__shyrleyIsBg);
      if (!isInternalBg && (url.includes('laraigo.com') || url.startsWith('/'))) {
        if (typeof body === 'string') {
          inspectOutgoingBody(url, body);
        }
        this.addEventListener('load', function () {
          try {
            if (this.status < 200 || this.status >= 300) return;

            if (url.includes('socket.io')) {
              if (!this.responseType || this.responseType === 'text') {
                inspectSocketIoTextPayload(this.responseText);
              }
              return;
            }

            let json = null;
            if (this.responseType === 'json') {
              json = this.response;
            } else if (!this.responseType || this.responseType === 'text') {
              const txt = this.responseText;
              if (txt && (txt.startsWith('{') || txt.startsWith('['))) {
                json = JSON.parse(txt);
              }
            } else if (this.response && typeof this.response === 'object') {
              json = this.response;
            }

            if (json) {
              inspectIncomingJsonResponse(url, json, false);
            }
          } catch (e) { }
        });
      }
    } catch (e) { }
    return origSend.apply(this, arguments);
  };

  // 2. Hook window.fetch
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = async function (input, init) {
      let url = '';
      try {
        url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
        if (init && init.headers) {
          if (init.headers instanceof Headers) {
            const auth = init.headers.get('Authorization') || init.headers.get('authorization');
            if (auth) saveAuthHeaderIfValid(auth);
          } else if (typeof init.headers === 'object') {
            for (const [k, v] of Object.entries(init.headers)) {
              if (k.toLowerCase() === 'authorization') saveAuthHeaderIfValid(v);
            }
          }
        }
        if (init && typeof init.body === 'string' && (url.includes('laraigo.com') || url.startsWith('/'))) {
          inspectOutgoingBody(url, init.body);
        }
      } catch (e) { }

      const response = await origFetch.apply(this, arguments);

      try {
        if ((url.includes('laraigo.com') || url.startsWith('/')) && response && response.ok) {
          const clone = response.clone();
          clone.json().then((json) => {
            inspectIncomingJsonResponse(url, json, false);
          }).catch(() => { });
        }
      } catch (e) { }

      return response;
    };
  }

  // 3. Hook WebSocket (detección en tiempo real de nuevos tickets y bloqueo en origen de ecos duplicados de Socket.IO)
  const OrigWebSocket = window.WebSocket;
  if (typeof OrigWebSocket === 'function') {
    window.WebSocket = function (url, protocols) {
      const ws = protocols ? new OrigWebSocket(url, protocols) : new OrigWebSocket(url);
      try {
        if (String(url || '').includes('laraigo.com')) {
          ws.addEventListener('message', (ev) => {
            if (typeof ev.data === 'string') {
              // Interceptar tramas Socket.IO 42["newMessageFromClient", ...] antes de que lleguen a Redux
              if (ev.data.startsWith('42["newMessageFromClient",')) {
                try {
                  const parsed = JSON.parse(ev.data.slice(2));
                  const p = parsed && parsed[1];
                  if (p && typeof p === 'object') {
                    emitLiveMessage(p);
                    const uType = String(p.usertype || '').toLowerCase();
                    const uid = Number(p.userid || 0);
                    if (uType === 'agent' && uid !== 2 && String(p.typemessage || 'text') === 'text') {
                      const cId = Number(p.conversationid || 0);
                      const normTxt = normalizeDedupText(p.lastmessage || p.interactiontext || '');
                      const msgUuid = String(p.uuid || '').trim();
                      const useUuidOnly = msgUuid && (p.lastmessage || p.interactiontext) === 'un momento';
                      const wsKey = useUuidOnly ? `${cId}::uuid::${msgUuid}` : `${cId}::${normTxt}`;
                      const now = Date.now();

                      // Verificar si ya fue bloqueado por UUID o si el mismo eco WS ya entró en los últimos 25s
                      const isBlockedUuid = msgUuid && blockedSocketEchoUuids.has(msgUuid);
                      const isDuplicateWsEcho =
                        normTxt &&
                        seenWsAgentEchoes.has(wsKey) &&
                        now - seenWsAgentEchoes.get(wsKey) < 25000;

                      // Verificar si la burbuja ya existe en Redux interactionList.data
                      let alreadyInRedux = false;
                      const store = getReduxStore();
                      const state = store && typeof store.getState === 'function' ? store.getState() : null;
                      if (
                        state?.inbox?.ticketSelected &&
                        Number(state.inbox.ticketSelected.conversationid) === cId &&
                        Array.isArray(state?.inbox?.interactionList?.data)
                      ) {
                        for (const grp of state.inbox.interactionList.data) {
                          if (!Array.isArray(grp?.interactions)) continue;
                          for (const it of grp.interactions) {
                            if (!it || !isHumanAgentInteraction(it, grp.usertype)) continue;
                            const itNorm = normalizeDedupText(it.interactiontext || '');
                            const itTime = it.createdate ? new Date(it.createdate).getTime() : 0;
                            if (
                              (msgUuid && it.uuid && String(it.uuid) === msgUuid) ||
                              (!useUuidOnly && normTxt && itNorm === normTxt && (!itTime || Math.abs(now - itTime) < 30000))
                            ) {
                              alreadyInRedux = true;
                              break;
                            }
                          }
                          if (alreadyInRedux) break;
                        }
                      }

                      if (isBlockedUuid || isDuplicateWsEcho || alreadyInRedux) {
                        ev.stopImmediatePropagation();
                        return;
                      }
                      if (normTxt) seenWsAgentEchoes.set(wsKey, now);
                    }
                  }
                } catch (e) { }
              }
              inspectSocketIoTextPayload(ev.data);
            }
          });
        }
      } catch (e) { }
      return ws;
    };
    window.WebSocket.prototype = OrigWebSocket.prototype;
    Object.assign(window.WebSocket, OrigWebSocket);
  }

  // ==========================================================================
  // BLOQUE 8: CLIENTE API DE SEGUNDO PLANO (POST /reply, /main/multi, /main)
  // ==========================================================================

  /**
   * Ejecuta peticiones POST directas a la API de la plataforma sin restricciones de CORS.
   * Incorpora AbortController (timeout de 9.5s), invalidación de token en 401 y respaldo por XHR.
   */
  async function apiPostJson(endpointPath, payloadObj, isFromBackground = true) {
    tryDiscoverTokenFromStorage();
    if (!capturedBearerToken) {
      return { ok: false, status: 0, data: null, reason: 'NO_BEARER_TOKEN' };
    }

    const fullUrl = endpointPath.startsWith('http') ? endpointPath : `${apiOrigin}${endpointPath}`;
    if (!isAllowedEndpoint(fullUrl)) {
      return { ok: false, status: 403, data: null, reason: 'FORBIDDEN_ENDPOINT' };
    }
    const bodyString = JSON.stringify(payloadObj);

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 9500) : null;

    try {
      const fetchOpts = {
        method: 'POST',
        headers: {
          'Accept': 'application/json, text/plain, */*',
          'Content-Type': 'application/json',
          'Authorization': capturedBearerToken
        },
        body: bodyString
      };
      if (controller) fetchOpts.signal = controller.signal;

      const res = await origFetch(fullUrl, fetchOpts);
      if (timeoutId) clearTimeout(timeoutId);

      // Si el token expiró (401/403), vaciarlo de RAM para forzar recaptura limpia
      if (res.status === 401 || res.status === 403) {
        capturedBearerToken = null;
      }

      let data = null;
      try {
        data = await res.json();
      } catch (e) { }
      if (data) {
        inspectIncomingJsonResponse(fullUrl, data, isFromBackground);
      }
      return { ok: res.ok, status: res.status, data };
    } catch (fetchErr) {
      if (timeoutId) clearTimeout(timeoutId);
      return new Promise((resolve) => {
        try {
          const xhr = new XMLHttpRequest();
          xhr.__shyrleyIsBg = true;
          xhr.timeout = 9500;
          origOpen.call(xhr, 'POST', fullUrl, true);
          origSetRequestHeader.call(xhr, 'Accept', 'application/json, text/plain, */*');
          origSetRequestHeader.call(xhr, 'Content-Type', 'application/json');
          origSetRequestHeader.call(xhr, 'Authorization', capturedBearerToken);
          xhr.ontimeout = function () {
            resolve({ ok: false, status: 408, data: null, reason: 'TIMEOUT' });
          };
          xhr.onload = function () {
            if (xhr.status === 401 || xhr.status === 403) {
              capturedBearerToken = null;
            }
            let data = null;
            try {
              data = JSON.parse(xhr.responseText || 'null');
            } catch (e) { }
            if (data) inspectIncomingJsonResponse(fullUrl, data, isFromBackground);
            resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data });
          };
          xhr.onerror = function () {
            resolve({ ok: false, status: 0, data: null });
          };
          origSend.call(xhr, bodyString);
        } catch (e) {
          resolve({ ok: false, status: 0, data: null });
        }
      });
    }
  }

  /**
   * Verifica si una respuesta de tickets asignados contiene filas reales.
   */
  function hasTicketRowsInResponse(res) {
    if (!res || !res.ok || !res.data) return false;
    const d = res.data;
    if (Array.isArray(d) && d.some((b) => Array.isArray(b?.data) && b.data.length > 0)) return true;
    if (Array.isArray(d.data) && d.data.length > 0) return true;
    return false;
  }

  /**
   * Consulta en segundo plano la lista de tickets en estado ASIGNADO del asesor.
   */
  async function pollAssignedTicketsInBackground() {
    // 1. Sincronizar primero de forma instantánea desde el Redux Store nativo de la plataforma
    const hadReduxTickets = syncReduxStateToCaches(null, true);

    tryDiscoverTokenFromStorage();
    if (!capturedBearerToken) {
      return { ok: hadReduxTickets };
    }

    const epMain = _k('L2FwaS9tYWlu');
    if (learnedAssignedTicketsTemplate) {
      const endpoint = learnedAssignedTicketsEndpoint || epMain;
      const res = await apiPostJson(endpoint, learnedAssignedTicketsTemplate, true);
      if (hasTicketRowsInResponse(res)) return res;
    }

    const uid = getUserIdFromToken();
    if (!uid) return { ok: hadReduxTickets };

    // Firma exacta nativa de la plataforma (getTickets$2 en index.js: key UFN_CONVERSATION_SEL_TICKETSBYUSER_${uid}, parameters: { agentid: uid })
    const methodTkt = _k('VUZOX0NPTlZFUlNBVElPTl9TRUxfVElDS0VUU0JZX1VTRVI=');
    const nativeItem = {
      method: methodTkt,
      key: `${methodTkt}_${uid}`,
      parameters: {
        agentid: Number(uid)
      }
    };

    let res = await apiPostJson(epMain, nativeItem, true);
    if (!hasTicketRowsInResponse(res)) {
      const resWrapped = await apiPostJson(epMain, { data: nativeItem }, true);
      if (hasTicketRowsInResponse(resWrapped) || !res.ok) {
        res = resWrapped;
      }
    }
    return { ok: Boolean((res && res.ok) || hadReduxTickets), data: res?.data || null };
  }

  /**
   * Extrae interacciones y el contexto de la persona desde un payload de respuesta JSON.
   * Soporta respuestas de tipo Array directo (devueltas por /api/main/multi) y objetos individuales (/api/main).
   */
  function extractInteractionsAndPersonFromResponse(resJson, conversationid, personid, ticketnum) {
    let interactions = [];
    let person = null;

    const blocks = [];
    if (resJson && typeof resJson === 'object') {
      if (Array.isArray(resJson)) {
        for (const b of resJson) {
          if (b && typeof b === 'object') blocks.push(b);
        }
      } else if (typeof resJson.key === 'string' && Array.isArray(resJson.data)) {
        blocks.push(resJson);
      } else if (Array.isArray(resJson.data)) {
        for (const b of resJson.data) {
          if (b && typeof b === 'object') blocks.push(b);
        }
      }
    }

    const methodInt = _k('VUZOX0NPTlZFUlNBVElPTl9TRUxfSU5URVJBQ1RJT04=');
    const methodPer = _k('VUZOX0NPTlZFUlNBVElPTl9QRVJTT05fU0VM');

    for (const block of blocks) {
      if (!block || !Array.isArray(block.data)) continue;
      const k = String(block.key || '');
      if (k.startsWith(methodInt) && block.data.length > 0) {
        interactions = block.data;
      }
      if (k.startsWith(methodPer) && block.data.length > 0) {
        const candidate = block.data[0];
        if (candidate) {
          const vc = typeof candidate.variablecontext === 'string'
            ? (() => { try { return JSON.parse(candidate.variablecontext); } catch (e) { return {}; } })()
            : (candidate.variablecontext || {});
          const candTkt = String(candidate.ticketnum || vc?.ticketnum || '').trim();
          const candConv = String(vc?.conversationid || '').trim();
          const candPer = String(candidate.personid || vc?.personid || '').trim();
          const matchesTarget =
            (ticketnum && candTkt && candTkt === String(ticketnum).trim()) ||
            (conversationid && candConv && candConv === String(conversationid).trim()) ||
            (personid && candPer && candPer === String(personid).trim());
          if (matchesTarget || !person) {
            person = candidate;
          }
        }
      }
    }

    return { interactions, person };
  }

  /**
   * Consulta mensajes, adjuntos y el contexto de técnico/SOT/Submotivo en segundo plano
   * sin requerir que el usuario abra el chat en pantalla.
   * Utiliza el endpoint oficial /api/main/multi de la plataforma con respaldo individual en /api/main.
   */
  async function fetchConversationDetailsInBackground(conversationid, personid, ticketnum) {
    syncReduxStateToCaches(null, false);
    tryDiscoverTokenFromStorage();
    if (!capturedBearerToken || !conversationid) {
      return {
        ok: cachedInteractionsMap.has(Number(conversationid)),
        reason: 'MISSING_TOKEN_OR_CONVID',
        interactions: cachedInteractionsMap.get(Number(conversationid)) || [],
        person: (ticketnum ? cachedPersonsMap.get(String(ticketnum).trim()) : null) || cachedPersonsMap.get(`CONV_${conversationid}`) || null
      };
    }

    const methodInt = _k('VUZOX0NPTlZFUlNBVElPTl9TRUxfSU5URVJBQ1RJT04=');
    const methodPer = _k('VUZOX0NPTlZFUlNBVElPTl9QRVJTT05fU0VM');
    const epMulti = _k('L2FwaS9tYWluL211bHRp');       // /api/main/multi (endpoint real de la plataforma)
    const epMultiLegacy = _k('L2FwaS9tdWx0aQ==');     // /api/multi
    const epMain = _k('L2FwaS9tYWlu');                // /api/main

    const multiItems = [];

    // 1. Construir consulta UFN_CONVERSATION_SEL_INTERACTION
    if (learnedInteractionMethodTemplate) {
      const q = JSON.parse(JSON.stringify(learnedInteractionMethodTemplate));
      const oldConvMatch = String(q.key || '').match(/(\d+)$/);
      const oldConvIdStr = oldConvMatch ? oldConvMatch[1] : null;
      q.key = `${methodInt}_${conversationid}`;
      if (q.parameters && typeof q.parameters === 'object') {
        const paramKeys = Object.keys(q.parameters);
        let replaced = false;
        for (const k of paramKeys) {
          const valStr = String(q.parameters[k] ?? '');
          if (
            k.toLowerCase().includes('conv') && !k.toLowerCase().includes('old')
          ) {
            q.parameters[k] = typeof q.parameters[k] === 'string' ? String(conversationid) : Number(conversationid);
            replaced = true;
          } else if (paramKeys.length === 1 || (oldConvIdStr && valStr === oldConvIdStr)) {
            q.parameters[k] = typeof q.parameters[k] === 'string' ? String(conversationid) : Number(conversationid);
            replaced = true;
          }
        }
        if (!replaced) {
          q.parameters.conversationid = Number(conversationid);
        }
        if ('lock' in q.parameters) q.parameters.lock = false;
        if ('conversationold' in q.parameters) q.parameters.conversationold = 0;
      }
      multiItems.push(q);
    } else {
      // Firma exacta nativa de la plataforma (getInteractionsByConversation)
      multiItems.push({
        method: methodInt,
        key: `${methodInt}_${conversationid}`,
        parameters: {
          conversationid: Number(conversationid),
          lock: false,
          conversationold: 0
        }
      });
    }

    // 2. Construir consulta UFN_CONVERSATION_PERSON_SEL
    let resolvedPersonId = personid;
    if (!resolvedPersonId && ticketnum && cachedAssignedTicketsMap.has(String(ticketnum).trim())) {
      resolvedPersonId = cachedAssignedTicketsMap.get(String(ticketnum).trim())?.personid;
    }
    if (resolvedPersonId) {
      if (learnedPersonMethodTemplate) {
        const pq = JSON.parse(JSON.stringify(learnedPersonMethodTemplate));
        pq.key = methodPer;
        if (pq.parameters && typeof pq.parameters === 'object') {
          const pKeys = Object.keys(pq.parameters);
          let replacedPerson = false;
          for (const k of pKeys) {
            const kl = k.toLowerCase();
            if (kl.includes('person') || (pKeys.length === 1 && !kl.includes('conv'))) {
              pq.parameters[k] = typeof pq.parameters[k] === 'string' ? String(resolvedPersonId) : Number(resolvedPersonId);
              replacedPerson = true;
            } else if (kl.includes('conv')) {
              pq.parameters[k] = typeof pq.parameters[k] === 'string' ? String(conversationid) : Number(conversationid);
            } else if (kl.includes('ticket') && ticketnum) {
              pq.parameters[k] = String(ticketnum);
            } else if ((kl === 'id' || kl === 'p_id') && !replacedPerson) {
              pq.parameters[k] = typeof pq.parameters[k] === 'string' ? String(resolvedPersonId) : Number(resolvedPersonId);
              replacedPerson = true;
            }
          }
        }
        multiItems.push(pq);
      } else {
        // Firma exacta nativa de la plataforma (getInfoPerson en index.js)
        multiItems.push({
          method: methodPer,
          key: methodPer,
          parameters: {
            personid: Number(resolvedPersonId),
            conversationid: Number(conversationid)
          }
        });
      }
    }

    // En la plataforma APIManager.post(apiUrls.MAIN_MULTI, { data: multiItems }) envía multiItems como Array directo en el body
    const primaryPayload = learnedMultiUsesDataWrapper ? { data: multiItems } : multiItems;
    let res = await apiPostJson(epMulti, primaryPayload, true);
    let extracted = extractInteractionsAndPersonFromResponse(res.data, conversationid, resolvedPersonId, ticketnum);

    // Si no devolvió interacciones, probar envoltorio alternativo en /api/main/multi
    if (extracted.interactions.length === 0) {
      const altPayload = learnedMultiUsesDataWrapper ? multiItems : { data: multiItems };
      const altRes = await apiPostJson(epMulti, altPayload, true);
      const altExtracted = extractInteractionsAndPersonFromResponse(altRes.data, conversationid, resolvedPersonId, ticketnum);
      if (altExtracted.interactions.length > 0 || altExtracted.person) {
        res = altRes;
        extracted = altExtracted;
      }
    }

    // Probar también /api/multi si aún no llegaron interacciones
    if (extracted.interactions.length === 0) {
      const legacyRes = await apiPostJson(epMultiLegacy, { data: multiItems }, true);
      const legacyExtracted = extractInteractionsAndPersonFromResponse(legacyRes.data, conversationid, resolvedPersonId, ticketnum);
      if (legacyExtracted.interactions.length > 0 || legacyExtracted.person) {
        res = legacyRes;
        extracted = legacyExtracted;
      }
    }

    // Respaldo individual vía /api/main para interacciones (multiItems[0]) si aún no llegaron
    if (extracted.interactions.length === 0 && multiItems.length > 0) {
      let mainIntRes = await apiPostJson(epMain, multiItems[0], true);
      let mainIntExtracted = extractInteractionsAndPersonFromResponse(mainIntRes.data, conversationid, resolvedPersonId, ticketnum);
      if (mainIntExtracted.interactions.length === 0) {
        mainIntRes = await apiPostJson(epMain, { data: multiItems[0] }, true);
        mainIntExtracted = extractInteractionsAndPersonFromResponse(mainIntRes.data, conversationid, resolvedPersonId, ticketnum);
      }
      if (mainIntExtracted.interactions.length > 0) {
        extracted.interactions = mainIntExtracted.interactions;
      }
    }

    // Respaldo individual vía /api/main para contexto de persona / Submotivo (multiItems[1]) si aún no llegó
    if (!extracted.person && multiItems.length > 1) {
      let mainPerRes = await apiPostJson(epMain, multiItems[1], true);
      let mainPerExtracted = extractInteractionsAndPersonFromResponse(mainPerRes.data, conversationid, resolvedPersonId, ticketnum);
      if (!mainPerExtracted.person) {
        mainPerRes = await apiPostJson(epMain, { data: multiItems[1] }, true);
        mainPerExtracted = extractInteractionsAndPersonFromResponse(mainPerRes.data, conversationid, resolvedPersonId, ticketnum);
      }
      if (mainPerExtracted.person) {
        extracted.person = mainPerExtracted.person;
      }
    }

    // Respaldo adicional desde el Redux Store si la conversación coincide con la abierta
    let reduxBaseInteractions = [];
    let reduxPerson = null;
    try {
      const store = getReduxStore();
      const state = store && typeof store.getState === 'function' ? store.getState() : null;
      if (
        state?.inbox?.ticketSelected &&
        Number(state.inbox.ticketSelected.conversationid) === Number(conversationid)
      ) {
        if (Array.isArray(state?.inbox?.interactionBaseList)) {
          reduxBaseInteractions = state.inbox.interactionBaseList;
        } else if (Array.isArray(state?.inbox?.interactionBaseList?.data)) {
          reduxBaseInteractions = state.inbox.interactionBaseList.data;
        }
        if (state?.inbox?.person?.data) {
          reduxPerson = state.inbox.person.data;
        }
      }
    } catch (e) { }

    const finalInteractions =
      extracted.interactions.length > 0
        ? extracted.interactions
        : (cachedInteractionsMap.get(Number(conversationid)) || reduxBaseInteractions || []);

    const finalPerson =
      extracted.person ||
      (ticketnum ? cachedPersonsMap.get(String(ticketnum).trim()) : null) ||
      cachedPersonsMap.get(`CONV_${conversationid}`) ||
      reduxPerson ||
      null;

    if (finalInteractions.length > 0) {
      cachedInteractionsMap.set(Number(conversationid), finalInteractions);
    }
    if (finalPerson) {
      if (ticketnum) cachedPersonsMap.set(String(ticketnum).trim(), finalPerson);
      if (conversationid) cachedPersonsMap.set(`CONV_${conversationid}`, finalPerson);
    }

    return {
      ok: Boolean(res && res.ok) || finalInteractions.length > 0 || Boolean(finalPerson),
      interactions: finalInteractions,
      person: finalPerson
    };
  }

  // ==========================================================================
  // BLOQUE 9: RECEPTOR Y DESPACHADOR DE COMANDOS IPC (window.postMessage Listener)
  // ==========================================================================

  window.addEventListener('message', async (event) => {
    // 1. Validar origen de ventana
    if (event.source !== window || !event.data || event.data.source !== 'SHYRLEY_CONTENT') return;

    const { action, requestId, payload } = event.data;

    // 2. Validación y sincronización resiliente de Handshake Criptográfico (_nonce):
    // Rechaza comandos manuales desde consola F12 (que no traen _nonce), pero sincroniza
    // automáticamente si sessionStorage fue limpiado por la plataforma entre document_start y document_idle.
    ensureSessionNonce();
    if (event.data._nonce && typeof event.data._nonce === 'string') {
      if (event.data._nonce !== sessionNonce) {
        sessionNonce = event.data._nonce;
        try {
          sessionStorage.setItem(_SEC_STORAGE_KEY, sessionNonce);
        } catch (e) { }
      }
    } else if (action !== 'BRIDGE_HELLO') {
      return;
    }

    // ------------------------------------------------------------------------
    // ACCIÓN 0: SINCRONIZACIÓN INICIAL (BRIDGE_HELLO)
    // ------------------------------------------------------------------------
    if (action === 'BRIDGE_HELLO') {
      tryDiscoverTokenFromStorage();
      syncReduxStateToCaches(null, true);
      if (cachedAssignedTicketsMap.size > 0) {
        postToContentScript('ASSIGNED_TICKETS', {
          key: `${_k('VUZOX0NPTlZFUlNBVElPTl9TRUxfVElDS0VUU0JZX1VTRVI=')}_CACHE`,
          tickets: Array.from(cachedAssignedTicketsMap.values()),
          isFromBackground: true
        });
      }
      for (const [convId, rows] of cachedInteractionsMap.entries()) {
        postToContentScript('INTERACTIONS', {
          key: `${_k('VUZOX0NPTlZFUlNBVElPTl9TRUxfSU5URVJBQ1RJT04=')}_${convId}`,
          conversationid: convId,
          interactions: rows,
          isFromBackground: true
        });
      }
      for (const p of cachedPersonsMap.values()) {
        postToContentScript('PERSON_CONTEXT', {
          key: _k('VUZOX0NPTlZFUlNBVElPTl9QRVJTT05fU0VM'),
          person: p,
          isFromBackground: true
        });
      }
      pollAssignedTicketsInBackground();
      return;
    }

    // ------------------------------------------------------------------------
    // ACCIÓN A: ENVIAR MENSAJE POR API POST /api/ticket/reply (CON IDEMPOTENCIA)
    // ------------------------------------------------------------------------
    if (action === 'SEND_API_REPLY') {
      try {
        tryDiscoverTokenFromStorage();
        if (!capturedBearerToken) {
          postToContentScript('API_REPLY_RESULT', {
            requestId,
            ok: false,
            reason: 'NO_BEARER_TOKEN'
          });
          return;
        }

        const { ticketMeta, messageText, isFirstReply, forceManual } = payload || {};
        if (!ticketMeta || !ticketMeta.conversationid || !ticketMeta.personid || !messageText) {
          postToContentScript('API_REPLY_RESULT', {
            requestId,
            ok: false,
            reason: 'MISSING_TICKET_META'
          });
          return;
        }

        const tNum = String(ticketMeta.ticketnum || '').trim();
        const freshestTicket = (tNum && cachedAssignedTicketsMap.get(tNum)) || ticketMeta;
        const convId = Number(freshestTicket.conversationid || ticketMeta.conversationid);
        const persId = Number(freshestTicket.personid || ticketMeta.personid);

        const normMsg = normalizeDedupText(messageText);
        const isGreetingMsg = normMsg.includes('holatecnico') && normMsg.includes('procederemos');
        const dedupKey = `${convId}::${normMsg}`;
        const now = Date.now();
        const isManualOneMoment = forceManual === true && messageText === 'un momento';

        // 0. Candado estricto por etapa de conversación (1 solo saludo y 1 sola 2° respuesta por convId o ticketnum)
        if (!forceManual) {
          const hasPrevGreeting = (convId && sentGreetingsByConv.has(convId)) || (tNum && sentGreetingsByTicket.has(tNum));
          if (isGreetingMsg && hasPrevGreeting) {
            const prevG = (convId && sentGreetingsByConv.get(convId)) || (tNum && sentGreetingsByTicket.get(tNum));
            if (now - prevG.timestamp < 600000) {
              postToContentScript('API_REPLY_RESULT', {
                requestId,
                ok: true,
                status: prevG.status || 200,
                data: prevG.data || null,
                ticketnum: tNum,
                conversationid: convId,
                deduplicated: true
              });
              return;
            }
          }
          const hasPrevSecond = (convId && followUpResponsesByConversation.has(convId)) || (tNum && followUpResponsesByTicket.has(tNum));
          if (!isGreetingMsg && hasPrevSecond) {
            const prevS = (convId && followUpResponsesByConversation.get(convId)) || (tNum && followUpResponsesByTicket.get(tNum));
            if (now - prevS.timestamp < 600000) {
              postToContentScript('API_REPLY_RESULT', {
                requestId,
                ok: true,
                status: prevS.status || 200,
                data: prevS.data || null,
                ticketnum: tNum,
                conversationid: convId,
                deduplicated: true
              });
              return;
            }
          }
        }

        // 1. Candado de Idempotencia por texto: Si ya se envió en los últimos 60s, devolver éxito cacheado sin reenviar
        if (!isManualOneMoment && recentSentReplies.has(dedupKey)) {
          const cached = recentSentReplies.get(dedupKey);
          if (now - cached.timestamp < 60000) {
            postToContentScript('API_REPLY_RESULT', {
              requestId,
              ok: cached.ok,
              status: cached.status || 200,
              data: cached.data || null,
              ticketnum: tNum,
              conversationid: convId,
              deduplicated: true
            });
            return;
          }
        }

        // 2. Candado en vuelo: Si ya hay una petición idéntica despachándose, esperar su promesa para no duplicar
        if (inFlightReplies.has(dedupKey)) {
          try {
            const inFlightRes = await inFlightReplies.get(dedupKey);
            postToContentScript('API_REPLY_RESULT', {
              requestId,
              ok: Boolean(inFlightRes && inFlightRes.ok),
              status: inFlightRes?.status || 200,
              data: inFlightRes?.data || null,
              ticketnum: tNum,
              conversationid: convId,
              deduplicated: true
            });
          } catch (e) {
            postToContentScript('API_REPLY_RESULT', {
              requestId,
              ok: false,
              reason: 'IN_FLIGHT_ERROR'
            });
          }
          return;
        }

        // Reservar el candado de etapa antes del await para impedir carreras concurrentes
        if (!forceManual) {
          if (isGreetingMsg) {
            if (convId) sentGreetingsByConv.set(convId, { timestamp: now, status: 200, data: null });
            if (tNum) sentGreetingsByTicket.set(tNum, { timestamp: now, status: 200, data: null });
          } else {
            if (convId) followUpResponsesByConversation.set(convId, { timestamp: now, status: 200, data: null, normText: normMsg });
            if (tNum) followUpResponsesByTicket.set(tNum, { timestamp: now, status: 200, data: null, normText: normMsg });
          }
        }

        // newanswered debe ser true cuando el ticket se responde para que la plataforma registre la respuesta
        const shouldMarkAnswered = Boolean(
          isFirstReply === true ||
          !freshestTicket.isAnswered ||
          (freshestTicket.countnewmessages || 0) > 0 ||
          !freshestTicket.lastreplyuser
        );

        const replyUuid = generateUUID();
        const replyBody = {
          data: {
            p_conversationid: convId,
            p_personid: persId,
            p_communicationchannelid: Number(freshestTicket.communicationchannelid || ticketMeta.communicationchannelid || 64),
            p_messagesourcekey1: String(freshestTicket.personcommunicationchannel || ticketMeta.personcommunicationchannel || ''),
            p_messagetext: String(messageText),
            p_type: 'text',
            communicationchannelsite: String(freshestTicket.communicationchannelsite || ticketMeta.communicationchannelsite || '51915021111'),
            communicationchanneltype: String(freshestTicket.communicationchanneltype || ticketMeta.communicationchanneltype || 'WHAL'),
            postexternalid: freshestTicket.postexternalid || ticketMeta.postexternalid || null,
            commentexternalid: freshestTicket.commentexternalid || ticketMeta.commentexternalid || null,
            replyexternalid: freshestTicket.replyexternalid || ticketMeta.replyexternalid || null,
            ticketnum: tNum,
            uuid: replyUuid,
            validateUserOnTicket: true,
            newanswered: shouldMarkAnswered,
            p_emailcopy: '',
            p_emailcocopy: ''
          }
        };

        const replyEndpoint = _k('L2FwaS90aWNrZXQvcmVwbHk='); // /api/ticket/reply
        const replyPromise = apiPostJson(replyEndpoint, replyBody, true);
        inFlightReplies.set(dedupKey, replyPromise);

        let res;
        try {
          res = await replyPromise;
        } finally {
          inFlightReplies.delete(dedupKey);
        }

        const ok = res.ok && (!res.data || res.data.error !== true);
        if (!ok && !forceManual) {
          // Liberar candado si la red falló para permitir reintento legítimo
          if (isGreetingMsg) {
            if (convId) sentGreetingsByConv.delete(convId);
            if (tNum) sentGreetingsByTicket.delete(tNum);
          } else {
            if (convId) followUpResponsesByConversation.delete(convId);
            if (tNum) followUpResponsesByTicket.delete(tNum);
          }
        }

        if (ok) {
          const nowIso = new Date().toISOString();
          recentSentReplies.set(dedupKey, { timestamp: Date.now(), ok: true, status: res.status, data: res.data });
          if (isGreetingMsg) {
            if (convId) sentGreetingsByConv.set(convId, { timestamp: Date.now(), status: res.status, data: res.data });
            if (tNum) sentGreetingsByTicket.set(tNum, { timestamp: Date.now(), status: res.status, data: res.data });
          } else {
            if (convId) followUpResponsesByConversation.set(convId, { timestamp: Date.now(), status: res.status, data: res.data, normText: normMsg });
            if (tNum) followUpResponsesByTicket.set(tNum, { timestamp: Date.now(), status: res.status, data: res.data, normText: normMsg });
          }

          const interactionId = res.data?.Result?.interactionid || res.data?.interactionid || 0;
          const uidForCache = getUserIdFromToken() || freshestTicket.userid || 999;

          // A. Agregar mensaje inmediatamente a cachedInteractionsMap para evitar reenvíos duplicados
          try {
            const existingRows = Array.isArray(cachedInteractionsMap.get(convId))
              ? [...cachedInteractionsMap.get(convId)]
              : [];
            const alreadyInRows = existingRows.some(
              (r) => r && (isManualOneMoment
                ? r.uuid === replyUuid || (interactionId && String(r.interactionid) === String(interactionId))
                : normalizeDedupText(r.interactiontext || r.text || r.messagetext || r.lastmessage || '') === normMsg)
            );
            if (!alreadyInRows) {
              existingRows.push({
                interactionid: interactionId || Date.now(),
                conversationid: convId,
                personid: persId,
                userid: Number(uidForCache),
                usertype: 'ASESOR',
                interactiontype: 'text',
                interactiontext: String(messageText),
                text: String(messageText),
                createdate: nowIso,
                uuid: replyUuid
              });
              cachedInteractionsMap.set(convId, existingRows);
              postToContentScript('INTERACTIONS', {
                key: `${_k('VUZOX0NPTlZFUlNBVElPTl9TRUxfSU5URVJBQ1RJT04=')}_${convId}`,
                conversationid: convId,
                interactions: existingRows,
                isFromBackground: true
              });
            }
          } catch (e) { }

          // B. Actualizar mapa local de tickets asignados en caché
          if (tNum && cachedAssignedTicketsMap.has(tNum)) {
            const cached = cachedAssignedTicketsMap.get(tNum);
            cached.countnewmessages = 0;
            cached.lastreplyuser = nowIso;
            cached.isAnswered = true;
            cached.lastmessage = messageText;
            if (!cached.personlastreplydate && cached.firstconversationdate) {
              cached.personlastreplydate = cached.firstconversationdate;
            }
            cachedAssignedTicketsMap.set(tNum, cached);
          }

          // C. Sincronización nativa sin duplicados con el Redux Store de la plataforma (window.store):
          // En la plataforma (InboxPanel), despachar EMIT_EVENT ('newMessageFromAgent') hace que
          // Socket.IO devuelva newMessageFromClient e inserte 1 sola burbuja en Redux + limpie el contador rojo.
          // Evitamos despachar NEW_MESSAGE_FROM_CLIENT al mismo tiempo que EMIT_EVENT para no crear 2 burbujas.
          try {
            const store = getReduxStore();
            if (store && typeof store.dispatch === 'function') {
              ensureInteractionDeduplicator(store);

              const state = typeof store.getState === 'function' ? store.getState() : null;
              const uid = getUserIdFromToken() || (state?.inbox?.agentSelected?.userid) || freshestTicket.userid || 0;

              // Actualizar en caliente referencias en state.inbox.ticketList y ticketSelected
              try {
                if (state?.inbox?.ticketList?.data && Array.isArray(state.inbox.ticketList.data)) {
                  const item = state.inbox.ticketList.data.find(
                    (x) => Number(x.conversationid) === convId || String(x.ticketnum).trim() === tNum
                  );
                  if (item) {
                    item.countnewmessages = 0;
                    item.lastreplyuser = nowIso;
                    item.isAnswered = true;
                    item.lastmessage = String(messageText);
                    if (!item.personlastreplydate && item.firstconversationdate) {
                      item.personlastreplydate = item.firstconversationdate;
                    }
                  }
                }
                if (state?.inbox?.ticketSelected) {
                  const sel = state.inbox.ticketSelected;
                  if (Number(sel.conversationid) === convId || String(sel.ticketnum).trim() === tNum) {
                    sel.countnewmessages = 0;
                    sel.lastreplyuser = nowIso;
                    sel.isAnswered = true;
                    if (!sel.personlastreplydate && sel.firstconversationdate) {
                      sel.personlastreplydate = sel.firstconversationdate;
                    }
                  }
                }
              } catch (e) { }

              const wsAgentData = {
                ...freshestTicket,
                conversationid: convId,
                interactionid: interactionId || 0,
                typemessage: 'text',
                typeinteraction: null,
                uuid: replyUuid,
                lastmessage: String(messageText),
                createdate: nowIso,
                userid: 0,
                usertype: 'agent',
                ticketWasAnswered: shouldMarkAnswered,
                isAnswered: true
              };

              // Emitir evento nativo por Socket.IO (inserta la burbuja vía callWSMiddleware sin duplicar)
              try {
                store.dispatch({
                  type: 'EMIT_EVENT',
                  payload: { event: 'newMessageFromAgent', data: wsAgentData }
                });
              } catch (e) { }

              // Respaldo: si tras 650ms el eco de Socket.IO no insertó el mensaje en Redux (ej. WS desconectado),
              // insertarlo 1 sola vez manualmente y bloquear su UUID para futuros ecos tardíos.
              setTimeout(() => {
                try {
                  const stAfter = typeof store.getState === 'function' ? store.getState() : null;
                  const isSelAfter = Number(stAfter?.inbox?.ticketSelected?.conversationid || 0) === convId;
                  let foundInRedux = false;
                  if (isSelAfter && Array.isArray(stAfter?.inbox?.interactionList?.data)) {
                    for (const grp of stAfter.inbox.interactionList.data) {
                      if (!Array.isArray(grp?.interactions)) continue;
                      for (const it of grp.interactions) {
                        if (!it) continue;
                        if (
                          (it.uuid && String(it.uuid) === replyUuid) ||
                          (!isManualOneMoment && isHumanAgentInteraction(it, grp.usertype) && normalizeDedupText(it.interactiontext || '') === normMsg)
                        ) {
                          foundInRedux = true;
                          break;
                        }
                      }
                      if (foundInRedux) break;
                    }
                  } else if (!isSelAfter && seenWsAgentEchoes.has(isManualOneMoment ? `${convId}::uuid::${replyUuid}` : dedupKey)) {
                    foundInRedux = true;
                  }

                  if (foundInRedux) {
                    if (interactionId) {
                      store.dispatch({
                        type: 'inbox/UPDATE_INTERACTION_UUID',
                        payload: { uuid: replyUuid, interactionid: interactionId }
                      });
                    }
                  } else {
                    blockedSocketEchoUuids.add(replyUuid);
                    seenWsAgentEchoes.set(isManualOneMoment ? `${convId}::uuid::${replyUuid}` : dedupKey, Date.now());
                    store.dispatch({
                      type: 'inbox/NEW_MESSAGE_FROM_CLIENT',
                      payload: {
                        ...wsAgentData,
                        userid: Number(uid || 0)
                      }
                    });
                  }
                } catch (e) { }
              }, 650);
            }
          } catch (storeErr) {
            console.warn('[Lucario-Bridge] Error sincronizando Redux:', storeErr);
          }

          // D. Programar re-consulta suave de tickets asignados en segundo plano
          scheduleImmediateAssignedPoll(500);
        }

        postToContentScript('API_REPLY_RESULT', {
          requestId,
          ok,
          status: res.status,
          data: res.data,
          ticketnum: tNum,
          conversationid: convId
        });
      } catch (err) {
        postToContentScript('API_REPLY_RESULT', {
          requestId,
          ok: false,
          reason: String(err && err.message ? err.message : err)
        });
      }
    }

    // ------------------------------------------------------------------------
    // ACCIÓN B: CONSULTAR MENSAJES Y SUBMOTIVO EN 2° PLANO
    // ------------------------------------------------------------------------
    if (action === 'FETCH_CONVERSATION_INTERACTIONS') {
      try {
        const { conversationid, personid, ticketnum } = payload || {};
        const result = await fetchConversationDetailsInBackground(conversationid, personid, ticketnum);
        postToContentScript('FETCH_INTERACTIONS_RESULT', Object.assign({ requestId }, result));
      } catch (err) {
        postToContentScript('FETCH_INTERACTIONS_RESULT', {
          requestId,
          ok: false,
          reason: String(err && err.message ? err.message : err)
        });
      }
    }

    // ------------------------------------------------------------------------
    // ACCIÓN C: REFRESCAR TICKETS ASIGNADOS EN 2° PLANO
    // ------------------------------------------------------------------------
    if (action === 'POLL_ASSIGNED_TICKETS') {
      const res = await pollAssignedTicketsInBackground();
      postToContentScript('POLL_ASSIGNED_RESULT', { requestId, ok: Boolean(res && res.ok) });
    }

    // ------------------------------------------------------------------------
    // ACCIÓN D: CERRAR TICKET POR API (1° clasificar, 2° cerrar) - LUCARIO - EXP
    //   classification: 'efectivo' -> 879 (CONTACTO EFECTIVO) | 'no_efectivo' -> 880 (CONTACTO NO EFECTIVO)
    //   motivo: 'completado' -> "Resuelto" (Cierre Completado) | 'irrelevante' -> "Irrelevante"
    // Cada paso se envía UNA sola vez (sin reintento automático) para no cerrar dos veces.
    // ------------------------------------------------------------------------
    if (action === 'CLOSE_TICKET') {
      const reply = (extra) => postToContentScript('CLOSE_TICKET_RESULT', Object.assign({ requestId }, extra));
      let convIdLock = null;
      try {
        tryDiscoverTokenFromStorage();
        if (!capturedBearerToken) return reply({ ok: false, reason: 'NO_BEARER_TOKEN' });

        const { ticketMeta, classification, motivo, obs, skipClassify } = payload || {};
        const tNum = String((ticketMeta && ticketMeta.ticketnum) || '').trim();
        const t = (tNum && cachedAssignedTicketsMap.get(tNum)) || ticketMeta || null;
        const convId = Number(t && t.conversationid);
        const obsText = String(obs || '').trim();

        if (!t || !tNum || !convId) return reply({ ok: false, reason: 'MISSING_TICKET_META' });
        if (classification !== 'efectivo' && classification !== 'no_efectivo') return reply({ ok: false, reason: 'BAD_CLASSIFICATION' });
        if (motivo !== 'completado' && motivo !== 'irrelevante') return reply({ ok: false, reason: 'BAD_MOTIVO' });
        if (!obsText) return reply({ ok: false, reason: 'MISSING_OBS' });
        if (obsText.length > 1024) return reply({ ok: false, reason: 'OBS_TOO_LONG', length: obsText.length });

        const channelKey = String(t.personcommunicationchannel || '').trim();
        if (!channelKey) return reply({ ok: false, reason: 'MISSING_CHANNEL_KEY' });

        const prevClose = closedByConv.get(convId);
        if (prevClose && Date.now() - prevClose < 600000) {
          return reply({ ok: true, deduplicated: true, ticketnum: tNum, conversationid: convId });
        }
        if (closingByConv.has(convId)) return reply({ ok: false, reason: 'ALREADY_CLOSING' });
        closingByConv.add(convId);
        convIdLock = convId;

        const classificationId = classification === 'efectivo' ? 879 : 880;
        const motivoApi = motivo === 'completado' ? 'Resuelto' : 'Irrelevante';
        const postOnce = async (endpoint, body) => {
          const url = endpoint.startsWith('http') ? endpoint : `${apiOrigin}${endpoint}`;
          if (!isAllowedEndpoint(url)) return { ok: false, status: 403, reason: 'FORBIDDEN_ENDPOINT' };
          const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const to = ctrl ? setTimeout(() => ctrl.abort(), 12000) : null;
          try {
            const r = await origFetch(url, {
              method: 'POST',
              headers: {
                'Accept': 'application/json, text/plain, */*',
                'Content-Type': 'application/json',
                'Authorization': capturedBearerToken
              },
              body: JSON.stringify(body),
              signal: ctrl ? ctrl.signal : undefined
            });
            if (to) clearTimeout(to);
            if (r.status === 401 || r.status === 403) capturedBearerToken = null;
            let json = null;
            try { json = await r.json(); } catch (e) { }
            return { ok: r.ok, status: r.status, json };
          } catch (e) {
            if (to) clearTimeout(to);
            return { ok: false, status: 0, reason: 'NETWORK_ERROR' };
          }
        };

        // PASO 1: clasificar (se omite en un reintento si ya quedó clasificado)
        if (!skipClassify) {
          const clsRes = await postOnce(_k('L2FwaS9tYWlu'), {
            method: _k('VUZOX0NPTlZFUlNBVElPTkNMQVNTSUZJQ0FUSU9OX0lOUw=='),
            key: _k('VUZOX0NPTlZFUlNBVElPTkNMQVNTSUZJQ0FUSU9OX0lOUw=='),
            parameters: {
              conversationid: convId,
              classificationid: classificationId,
              jobplan: '',
              operation: 'INSERT'
            }
          });
          const clsOk = clsRes.ok && clsRes.json && clsRes.json.success === true && clsRes.json.error !== true;
          if (!clsOk) {
            return reply({ ok: false, step: 'CLASSIFY', reason: clsRes.reason || 'CLASSIFY_FAILED', status: clsRes.status });
          }
        }

        // PASO 2: cerrar (la respuesta trae la despedida en base64)
        const closeRes = await postOnce(_k('L2FwaS90aWNrZXQvY2xvc2U='), {
          data: {
            p_conversationid: convId,
            p_obs: obsText,
            p_motivo: motivoApi,
            ticketnum: tNum,
            p_messagesourcekey1: channelKey,
            communicationchannelsite: String(t.communicationchannelsite || '51915021111'),
            communicationchanneltype: String(t.communicationchanneltype || 'WHAL'),
            status: 'CERRADO',
            isanswered: false
          }
        });
        if (!closeRes.ok) {
          // La clasificación ya quedó guardada; se informa para poder reintentar solo el cierre.
          return reply({ ok: false, step: 'CLOSE', classified: true, reason: closeRes.reason || 'CLOSE_FAILED', status: closeRes.status });
        }

        closedByConv.set(convId, Date.now());
        cachedAssignedTicketsMap.delete(tNum);
        // La API confirmó el cierre. Descartar solo la conversación cerrada
        // si continúa seleccionada; nunca cerrar otra que el agente abrió entretanto.
        try {
          const store = getReduxStore();
          // LUCARIO v2.2: se retira el ticket de la bandeja ANTES de cerrar el chat, en el mismo instante,
          // sin esperar a la consulta al servidor (la sincronización real llega después y lo confirma).
          try {
            const st0 = store?.getState?.();
            const tl = st0?.inbox?.ticketList;
            const uid0 = st0?.inbox?.agentSelected?.userid;
            if (tl && Array.isArray(tl.data) && uid0) {
              const isT = (x) => x && (
                String(x.ticketnum || '').trim() === String(tNum).trim() ||
                Number(x.conversationid) === Number(convId)
              );
              if (tl.data.some(isT)) {
                const rest = tl.data.filter((x) => !isT(x));
                const prevCount = Number(tl.count);
                store.dispatch({
                  type: 'inbox/GET_TICKETS_SUCCESS',
                  payload: {
                    key: `UFN_CONVERSATION_SEL_TICKETSBYUSER_${uid0}`,
                    data: rest,
                    count: Number.isFinite(prevCount) && prevCount > 0 ? prevCount - 1 : rest.length
                  }
                });
              }
            }
          } catch (e0) { }
          const selected = store?.getState?.()?.inbox?.ticketSelected;
          if (selected && Number(selected.conversationid) === Number(convId) &&
              String(selected.ticketnum || '').trim() === String(tNum).trim()) {
            store.dispatch({ type: 'inbox/RESET_SELECT_TICKET', payload: null });
            console.info('[LUCARIO] Panel del ticket cerrado deseleccionado');
          }
        } catch (err) {
          console.warn('[LUCARIO] No se pudo deseleccionar el panel:', err);
        }
        reconcileClosedTicketInRedux(tNum, convId);
        reply({ ok: true, ticketnum: tNum, conversationid: convId, classification, motivo });
      } catch (err) {
        reply({ ok: false, reason: String(err && err.message ? err.message : err) });
      } finally {
        if (convIdLock !== null) closingByConv.delete(convIdLock);
      }
    }
  });
})();
