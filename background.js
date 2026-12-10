importScripts("sac-bridge.js", "profile.js");
// Background Service Worker:
// 1. Descarga de imágenes sin bloqueo CORS para análisis en Canvas
// 2. Notificaciones nativas de Windows (1 sola vez por Ticket) con enfoque de ventana al hacer clic

const notifiedTicketsMemory = new Set();
const notificationTabMap = new Map();

// Cargar registro de tickets ya notificados para no repetir alertas
chrome.storage.local.get(["shyrley_notified_tickets"], (res) => {
  if (res.shyrley_notified_tickets && typeof res.shyrley_notified_tickets === "object") {
    const now = Date.now();
    for (const [tkt, ts] of Object.entries(res.shyrley_notified_tickets)) {
      if (now - ts < 24 * 60 * 60 * 1000) {
        notifiedTicketsMemory.add(tkt);
      }
    }
  }
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'shyrleyOpenAdvisorSetup') {
    let trusted = false;
    try { trusted = /\.laraigo\.com$/i.test(new URL(sender.tab.url).hostname); } catch {}
    if (trusted) openAdvisorSetup();
    sendResponse({ ok: trusted });
    return false;
  }
  // Consulta SOT: solamente Laraigo puede solicitarla y solo una pestaña TOA autorizada responde.
  if (request.action === 'shyrleyToaLookup') {
    const sot = String(request.sot || '');
    if (!sender.tab || !/\.laraigo\.com$/i.test(new URL(sender.tab.url).hostname) || !/^\d{5,12}$/.test(sot)) {
      sendResponse({ok:false,status:'invalid'}); return false;
    }
    chrome.tabs.query({url:'https://amx-peru.fs.ocs.oraclecloud.com/*'}, (tabs) => {
      if (chrome.runtime.lastError || !tabs || !tabs.length) {
        sendResponse({ok:false,status:'no_tab'}); return;
      }
      const tab = tabs.find(t => t.active) || tabs[0];
      chrome.tabs.sendMessage(tab.id,{action:'shyrleyToaLookup',sot},(reply) => {
        if (chrome.runtime.lastError) { sendResponse({ok:false,status:'reload_toa'}); return; }
        sendResponse(reply || {ok:false,status:'no_response'});
      });
    });
    return true;
  }

  // 1. Fetch de imagen en Base64 para evitar bloqueo CORS en Canvas
  if (request.action === "fetchImageAsDataUrl" && request.url) {
    fetch(request.url, { credentials: "include" })
      .then(response => response.blob())
      .then(blob => {
        const reader = new FileReader();
        reader.onloadend = () => {
          sendResponse({ ok: true, dataUrl: reader.result });
        };
        reader.onerror = () => {
          sendResponse({ ok: false });
        };
        reader.readAsDataURL(blob);
      })
      .catch(() => {
        sendResponse({ ok: false });
      });
    return true;
  }

  // 1.b Aviso genérico de SHYRLEY (cierres automáticos, vencidos, errores)
  if (request.action === "shyNotify") {
    const nid = "shy_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
    if (sender && sender.tab) {
      notificationTabMap.set(nid, { tabId: sender.tab.id, windowId: sender.tab.windowId });
    }
    chrome.notifications.create(nid, {
      type: "basic",
      iconUrl: "icon128.png",
      title: String(request.title || "🐺 SHYRLEY").slice(0, 80),
      message: String(request.body || "").slice(0, 180),
      priority: 2
    });
    sendResponse({ ok: true });
    return false;
  }

  // 2. Notificación Nativa de Windows (con filtro de 1 sola vez por Ticket)
  if (request.action === "notifyNewTicket" && request.ticketKey) {
    const ticketKey = String(request.ticketKey).trim();
    if (!ticketKey || notifiedTicketsMemory.has(ticketKey)) {
      sendResponse({ ok: false, duplicate: true });
      return false;
    }

    notifiedTicketsMemory.add(ticketKey);

    chrome.storage.local.get(["shyrley_notified_tickets"], (res) => {
      const reg = res.shyrley_notified_tickets || {};
      reg[ticketKey] = Date.now();
      chrome.storage.local.set({ shyrley_notified_tickets: reg });
    });

    const notificationId = "shyrley_ticket_" + ticketKey + "_" + Date.now();
    if (sender && sender.tab) {
      notificationTabMap.set(notificationId, {
        tabId: sender.tab.id,
        windowId: sender.tab.windowId
      });
    }

    const titleText = request.ticketNum
      ? `🐺 Nuevo ticket #${request.ticketNum}`
      : `🐺 Nuevo ticket`;

    const bodyText = request.techName
      ? `${request.techName}`
      : `En Asignados 💙`;

    chrome.notifications.create(
      notificationId,
      {
        type: "basic",
        iconUrl: "icon128.png",
        title: titleText,
        message: bodyText,
        priority: 2
      },
      () => {
        sendResponse({ ok: true });
      }
    );

    return true;
  }
});

// Al hacer clic en la notificación de Windows, llevar al frente la ventana/pestaña de la plataforma
chrome.notifications.onClicked.addListener((notificationId) => {
  const target = notificationTabMap.get(notificationId);
  if (target) {
    if (target.windowId) {
      chrome.windows.update(target.windowId, { focused: true }, () => {
        void chrome.runtime.lastError;
      });
    }
    if (target.tabId) {
      chrome.tabs.update(target.tabId, { active: true }, () => {
        void chrome.runtime.lastError;
      });
    }
    notificationTabMap.delete(notificationId);
  }
  chrome.notifications.clear(notificationId);
});

// Inyección automática en pestañas de la plataforma que ya estaban abiertas al instalar/recargar la extensión
function injectIntoExistingTabs() {
  if (!chrome.tabs || !chrome.scripting) return;
  chrome.tabs.query({ url: "*://*.laraigo.com/*" }, (tabs) => {
    if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
    for (const tab of tabs) {
      if (!tab || !tab.id) continue;
      chrome.scripting.insertCSS(
        { target: { tabId: tab.id }, files: ["styles.css"] },
        () => { void chrome.runtime.lastError; }
      );
      chrome.scripting.executeScript(
        { target: { tabId: tab.id }, files: ["page-bridge.js"], world: "MAIN" },
        () => {
          void chrome.runtime.lastError;
          chrome.scripting.executeScript(
            { target: { tabId: tab.id }, files: ["profile.js", "content.js"] },
            () => { void chrome.runtime.lastError; }
          );
        }
      );
    }
  });
}

function openAdvisorSetup() {
  const url = chrome.runtime.getURL('setup.html');
  chrome.tabs.query({}).then((tabs) => {
    const existing = tabs.find((tab) => tab.url === url);
    if (!existing) return chrome.tabs.create({ url });
    return chrome.tabs.update(existing.id, { active: true });
  }).catch(() => {});
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  injectIntoExistingTabs();
  if (reason !== 'install') return;
  const { key, normalize } = ShyrleyAdvisorProfile;
  chrome.storage.local.get(key).then((data) => {
    if (!normalize(data[key]?.name, data[key]?.account)) openAdvisorSetup();
  }).catch(() => openAdvisorSetup());
});

chrome.runtime.onStartup.addListener(() => {
  injectIntoExistingTabs();
});
