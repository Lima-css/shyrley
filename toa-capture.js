// LUCARIO V13 · Puente en la página de TOA.
// No guarda ni exporta cookies, tokens, cabeceras o búsquedas anteriores.
// Captura solamente el formato de una búsqueda REAL hecha por el usuario en TOA.
(() => {
  if (window.__syToaHookV42) return;
  window.__syToaHookV42 = true;
  let liveSearch = null;
  const knownActivityIds=new Set(), seenEquipment=new Map();
  const isSearch = (url, method) => /(?:\?|&)m=search(?:&|$)/i.test(String(url)) && /(?:\?|&)a=search(?:&|$)/i.test(String(url)) && String(method || 'GET').toUpperCase() === 'POST';
  const acceptTemplate = (url, method, body, headers) => {
    if (!isSearch(url, method) || typeof body !== 'string') return;
    try {
      const params = new URLSearchParams(body);
      if (!params.has('searchValue')) return;
      const target = new URL(String(url), location.href);
      if (target.origin !== location.origin) return;
      // La cabecera puede contener material de sesión. Se conserva solo en memoria de TOA.
      liveSearch = {url: target.href, params: [...params.entries()], headers: {...headers}, at: Date.now()};
      window.postMessage({source:'SY_TOA_BRIDGE',type:'ready'},location.origin);
    } catch (_) {}
  };
  const OriginalXHR = window.XMLHttpRequest;
  if (OriginalXHR && OriginalXHR.prototype) {
    const open = OriginalXHR.prototype.open, send = OriginalXHR.prototype.send, setHeader = OriginalXHR.prototype.setRequestHeader;
    OriginalXHR.prototype.open = function(method, url, ...rest) {
      this.__lcToaReq = {method, url, headers:{}};
      return open.call(this, method, url, ...rest);
    };
    OriginalXHR.prototype.setRequestHeader = function(name, value) {
      if (this.__lcToaReq && /^(x-ofs-csrf-secure|x-oa|x-platform|x-requested-with)$/i.test(name)) this.__lcToaReq.headers[name] = value;
      return setHeader.call(this, name, value);
    };
    OriginalXHR.prototype.send = function(body) {
      const req = this.__lcToaReq;
      try { this.addEventListener('load', () => { try {
        if(this.status<200||this.status>=300)return;
        const value=!this.responseType||this.responseType==='text'?this.responseText:this.responseType==='json'?JSON.stringify(this.response):'';
        if(value){keepBlob(value);if(req)rememberEquipmentResponse(req.url,req.method,body,value);}
      } catch (_) {} }); } catch (_) {}
      if (req) acceptTemplate(req.url, req.method, body instanceof URLSearchParams ? String(body) : body, req.headers);
      return send.call(this, body);
    };
  }
  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function(input, init) {
      try {
        const method = (init && init.method) || (input && input.method) || 'GET';
        const url = typeof input === 'string' ? input : input.url;
        const headers = {};
        new Headers((init && init.headers) || (input && input.headers) || {}).forEach((value,key) => {
          if (/^(x-ofs-csrf-secure|x-oa|x-platform|x-requested-with)$/i.test(key)) headers[key] = value;
        });
        if (typeof (init && init.body) === 'string' || (init && init.body) instanceof URLSearchParams) acceptTemplate(url, method, String(init.body), headers);
        else if (input instanceof Request && isSearch(url, method)) input.clone().text().then(text => acceptTemplate(url, method, text, headers)).catch(()=>{});
      } catch (_) {}
      const pending = originalFetch.apply(this, arguments);
      try { pending.then((r) => { try {
        if(!r.ok)return;
        r.clone().text().then(value=>{
          keepBlob(value);
          rememberEquipmentResponse(typeof input==='string'?input:input.url,init?.method||input?.method||'GET',init?.body,value);
        }).catch(()=>{});
      } catch (_) {} }).catch(()=>{}); } catch (_) {}
      return pending;
    };
  }

  // ---- V14: lectura del servicio / subtipo ---------------------------------
  // Solo se devuelve a Laraigo el texto final (servicio o tipo + subtipo);
  // el resto de la respuesta (dirección, cliente, etc.) nunca sale de TOA.
  const seenBlobs = [];            // respuestas JSON vistas en esta pestaña (memoria)
  const BLOB_HINT = /Servicios?[\s_]+(?:a|por)[\s_]+Instalar|Tipo\s+Servicio|SERVICIO\s*:|Sub\s*Tipo\s*de\s*Orden|\b(?:HFC|FTTH|DTH|LTE|COBRE)[A-Z]{1,4}\d{2,4}\s+-\s/i;
  const keepBlob = (text) => {
    try {
      if (typeof text !== 'string' || text.length > 3000000) return;
      const t = text.trim();
      if (t[0] !== '{' && t[0] !== '[') return;
      if (!BLOB_HINT.test(t)) return;
      seenBlobs.push({at: Date.now(), text: t});
      while (seenBlobs.length > 30) seenBlobs.shift();
    } catch (_) {}
  };
  // Objeto cuyo valor directo es la SOT o el id de la actividad
  const findOwner = (node, needles, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 8) return null;
    const kids = Array.isArray(node) ? node : Object.values(node);
    if (!Array.isArray(node) && kids.some((v) => (typeof v === 'string' || typeof v === 'number') && needles.some((n) => String(v).trim() === n))) return node;
    for (const k of kids.slice(0, 500)) { const r = findOwner(k, needles, depth + 1); if (r) return r; }
    return null;
  };
  const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  const stripAccents = (v) => String(v).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const flatten = (node, out = [], key = '', depth = 0) => {
    if (depth > 6 || node == null) return out;
    if (Array.isArray(node)) { node.slice(0, 200).forEach((n) => flatten(n, out, key, depth + 1)); return out; }
    if (typeof node === 'object') { Object.keys(node).slice(0, 300).forEach((k) => flatten(node[k], out, k, depth + 1)); return out; }
    if (typeof node === 'string' || typeof node === 'number') out.push([key, String(node)]);
    return out;
  };
  function extractDetails(row, extra) {
    const result = {};
    function field(label, value) {
      const k = stripAccents(label).toLowerCase().replace(/[^a-z]/g,'');
      const v = String(value ?? '').trim();
      if (!v) return;
      if (/^(?:xa)?(?:tipodeorden|tipoorden|ordertype)$/.test(k)) result.orderType ||= v;
      if (/^(?:xa)?(?:subtipodeorden|subtipoorden|ordersubtype)$/.test(k)) result.subType ||= v;
      if (/^(?:servicio|xaservicio|service)$/i.test(k) || /SERVICIO/i.test(label)) { const m=v.match(/SERVICIO\s*:\s*([^\r\n<|]+)/i); result.service ||= clean(m ? m[1] : v); }
    }
    function visit(node) {
      if (!node || typeof node !== 'object') return;
      const label = node.label ?? node.caption ?? node.name;
      const value = node.displayValue ?? node.value;
      if (typeof label === 'string' && typeof value === 'string') field(label,value);
      for (const [key,v] of Object.entries(node)) {
        if (typeof v === 'object') visit(v);
        if (typeof v !== 'string') continue;
        field(key,v);
        const service = v.match(/⚒\uFE0F?[^\S\r\n]*SERVICIO[^\S\r\n]*:[^\S\r\n]*([^\r\n<]+)/i);
        if (service) result.service ||= service[1].trim();
      }
    }
    [row,...extra].forEach(visit);
    return result;
  }

  // Inventario previsto por la actividad: nunca devolver cliente, PID, contrato o direcciones.
  const normEquipment = v => String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/\s+/g,' ').trim();
  function toaShowsInstallEquipment(value) {
    const label=String(value??'').split(/\r?\n/,1)[0].normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().trim();
    return /^(?:(?:FTTH|HFC|DTH|LTE|COBRE)\b[\s:–—/-]*)?(?:PV\b[\s:–—/-]*)?(?:INSTALACION(?:ES)?|MIGRACION(?:ES)?)\b/.test(label);
  }
  function equipmentClass(label) {
    const s=normEquipment(label);
    if(/\b(?:CLARO\s*VIDEO|L1\s*MAX|ESTANDAR\s*PRO|MENSUAL|PAQUETE\s*TV)\b|SUSCRIPCION/.test(s))return null;
    if(/\b(?:REPETIDOR(?:ES)?|MESH|EXTENSOR|PLUME|H3601P|K562E?(?:-10)?|WIFI\s*(?:PLUS|360)|SUPER\s*WIFI)\b/.test(s))return {group:'repetidores',type:'REPETIDOR'};
    if(/\b(?:DECODIFICADOR(?:ES)?|DECO(?:S)?|STB|ZXV10|B866\w*|SEI800AMX\w*|DCX\d+|DTA\s*\d+|KAON)\b/.test(s)){
      const type=/\bIPTV\b|B866|SEI800AMX/.test(s)?'DECO IPTV':/\bHFC\b|DCX|DTA/.test(s)?'DECO HFC':'';
      return {group:'decos',type};
    }
    if(/\b(?:ROUTER(?:S)?|ONT|EMTA|MODEM|HG8145\w*|HG8245\w*|F6[678]\w*|TG3442\w*|CGNV\w*|CGA\d+)\b/.test(s)){
      const type=/\b(?:ONT|GPON|FTTH|HG8145\w*|HG8245\w*|F6[678]\w*)\b/.test(s)?'ONT':/\b(?:EMTA|HFC|DOCSIS|TG3442\w*|CGNV\w*|CGA\d+)\b/.test(s)?'EMTA':'';
      return {group:'routers',type};
    }
    return null;
  }
  function equipmentTables(root, titled=false) {
    if(!root?.querySelectorAll)return null;
    const groups=[];
    for(const table of [...root.querySelectorAll('table')].slice(0,45)){
      const prev=table.previousElementSibling;
      const scopeHeading=normEquipment([table.caption?.textContent,table.getAttribute('aria-label'),prev?.textContent?.trim().slice(0,120)].filter(Boolean).join(' '));
      const caption=scopeHeading||normEquipment((table.innerText||table.textContent||'').trim().slice(0,120));
      const isInstallTitle=/\bSERVICIOS?\s+(?:A|POR)\s+INSTALAR\b/.test(caption);
      if(!titled&&!isInstallTitle)continue;
      if(!isInstallTitle&&/\b(?:RETIRAR|ACTIVOS?|INSTALADOS?|BAJA)\b/.test(caption))continue;
      const rows=[...table.rows]; let header=null,index=-1;
      for(let n=0;n<Math.min(8,rows.length);n++){
        const cells=[...rows[n].cells].map(x=>normEquipment(x.textContent));
        const typ=cells.findIndex(x=>/^TIPO\s*(?:DE\s*)?SERVICIO$/.test(x)), desc=cells.findIndex(x=>/^(?:SERVICIO|DESCRIPCION)$/.test(x));
        const qty=cells.findIndex(x=>/^CANT(?:IDAD|\.)?$/.test(x)), pid=cells.indexOf('PID');
        if(typ>=0&&desc>=0){header={typ,desc,qty,pid};index=n;break;}
      }
      if(!header)continue;
      const items=[];const pids=new Set();
      let flags={routers:0,decos:0,repetidores:0};
      for(const row of rows.slice(index+1,index+81)){
        const cell=[...row.cells];if(cell.length<=Math.max(header.typ,header.desc))continue;
        const kind=equipmentClass([cell[header.typ]?.textContent,cell[header.desc]?.textContent].join(' '));
        if(!kind)continue;
        const pid=normEquipment(cell[header.pid]?.textContent);
        if(pid&&pids.has(pid))continue;
        const q=normEquipment(cell[header.qty]?.textContent), qty=header.qty<0||!q?1:/^\d{1,2}$/.test(q)?Math.min(8,Number(q)):0;
        if(!qty)continue;
        if(pid)pids.add(pid);
        flags[kind.group]+=qty;
        items.push({...kind,qty});
      }
      groups.push({status:'available',counts:flags,items});
    }
    groups.sort((a,b)=>b.items.reduce((n,x)=>n+x.qty,0)-a.items.reduce((n,x)=>n+x.qty,0));
    return groups[0]||null;
  }
  function equipmentFromScopedData(input){
    let best=null,score=-1, visits=0;
    const consider=x=>{if(!x)return;const n=x.items.reduce((a,b)=>a+b.qty,0);if(n>score){best=x;score=n;}};
    const walk=(node,key='',depth=0)=>{
      if(node==null||depth>8||++visits>3000)return;
      const titled=/SERVICIOS?(?:A|POR)INSTALAR/.test(normEquipment(key).replace(/[^A-Z]/g,''));
      if(typeof node==='string'){
        if(node.length<=600000&&/<table\b/i.test(node)&&(titled||/SERVICIOS?\s+(?:A|POR)\s+INSTALAR/i.test(node.replace(/<[^>]+>/g,' ')))){
          const template=document.createElement('template');template.innerHTML=node;
          consider(equipmentTables(template.content,titled));
        }
        return;
      }
      if(typeof node!=='object')return;
      const caption=node.label??node.caption??node.name;
      if(typeof caption==='string'&&/SERVICIOS?\s+(?:A|POR)\s+INSTALAR/.test(normEquipment(caption))){
        const value=node.displayValue??node.value;
        if(typeof value==='string')walk(value,'Servicios a instalar',depth+1);
      }
      for(const [k,v] of Object.entries(node).slice(0,160))walk(v,key+' '+k,depth+1);
    };
    walk(input);return best;
  }
  function sameOpenSotEquipment(sot,aid){
    const matches=[];
    // Se exige lectura de una sección de detalle que nombra explícitamente esa SOT.
    for(const label of [...document.querySelectorAll('label,dt,[role="term"]')].slice(0,600)){
      if(!/^(?:NRO\.?\s*|N[°º]\s*)?SOT\s*:?$/.test(normEquipment(label.textContent)))continue;
      const nearby=(label.htmlFor&&document.getElementById(label.htmlFor))||label.nextElementSibling;
      if(String(nearby?.value??nearby?.textContent??'').trim()!==sot)continue;
      let scope=label.parentElement;
      for(let i=0;i<5&&scope&&scope!==document.body;i++,scope=scope.parentElement){
        const declared=scope.getAttribute('data-activity-id')||scope.getAttribute('data-aid');
        if(declared&&declared!==aid)break;
        if(scope.querySelectorAll('table').length>5)break;
        const found=equipmentTables(scope);
        if(found){matches.push({scope,found});break;}
      }
    }
    if(matches.length===1)return matches[0].found;
    return null;
  }

  function rememberEquipmentResponse(rawUrl,method,rawBody,value){
    if(!knownActivityIds.size||typeof value!=='string'||value.length>1500000||!/(?:servicios?[^A-Za-z]{1,10}(?:a|por)[^A-Za-z]{1,10}instalar|tipo\s*(?:de\s*)?servicio)/i.test(value))return;
    let url;try{url=new URL(rawUrl,location.href);}catch{return;}
    if(url.origin!==location.origin||isSearch(url.href,method))return;
    const query=url.searchParams, body=new URLSearchParams(typeof rawBody==='string'||rawBody instanceof URLSearchParams?String(rawBody):'');
    const ids=new Set();
    for(const params of [query,body]) for(const [key,v] of params){
      if(/^(?:aid|activity_?id)$/i.test(key)&&/^\d{3,15}$/.test(v))ids.add(v);
    }
    const pathId=url.pathname.match(/\/activities\/(\d{3,15})(?:\/|$)/i)?.[1];if(pathId)ids.add(pathId);
    if(ids.size!==1)return;const aid=[...ids][0];if(!knownActivityIds.has(aid))return;
    let parsed;try{parsed=JSON.parse(value);}catch{parsed=value;}
    const scoped=typeof parsed==='object'?findOwner(parsed,[aid])||parsed:parsed;
    const summary=equipmentFromScopedData(scoped);
    if(!summary)return;
    seenEquipment.set(aid,{at:Date.now(),summary});while(seenEquipment.size>20)seenEquipment.delete(seenEquipment.keys().next().value);
  }
  async function detailFromLink(row) {
    const id = String(row.aid);
    const links = [...document.querySelectorAll('a[href]')];
    const raw = row.detailUrl || row.activityUrl || links.find(a =>
      a.closest('[data-activity-id]')?.dataset.activityId === id ||
      a.closest('[data-aid]')?.dataset.aid === id && /detail|activity/i.test(a.href) ||
      /activity|detail/i.test(a.href) && new URL(a.href).searchParams.get('aid') === id)?.href;
    if (!raw) return null;
    try {
      const url = new URL(raw,location.href);
      if (url.origin !== location.origin || !/^https?:$/.test(url.protocol)) return null;
      const response = await originalFetch.call(window,url,{credentials:'same-origin',signal:AbortSignal.timeout(5000)});
      if (!response.ok) return null;
      if ((response.headers.get('content-type') || '').includes('json')) {
        const json = await response.json();
        const owner=findOwner(json,[id]);
        return {payload:owner||json,equipmentPayload:owner||null};
      }
      const doc = new DOMParser().parseFromString(await response.text(),'text/html');
      const fields = {};
      for (const label of doc.querySelectorAll('label,dt,th,td')) {
        const key = label.textContent.trim();
        if (!/^(?:Sub\s*)?Tipo de Orden\s*:?$|^⚒\uFE0F?\s*SERVICIO\s*:?$/i.test(key)) continue;
        const el = (label.htmlFor && doc.getElementById(label.htmlFor)) || label.nextElementSibling;
        if (el) fields[key] = el.selectedOptions?.[0]?.textContent ?? el.value ?? el.textContent;
      }
      const exactAid = url.searchParams.get('aid')===id || url.searchParams.get('activityId')===id || url.pathname.split('/').includes(id);
      return {payload:fields,equipmentSummary:exactAid?equipmentTables(doc):null};
    } catch { return null; }
  }
  async function summarize(data, sot, rawText) {
    if (!Array.isArray(data)) throw new Error('Respuesta de TOA con formato distinto al HAR');
    const unique = new Map();
    for (const group of data) {
      if (!group || !group.value || !Array.isArray(group.value.rows)) continue;
      for (const row of group.value.rows) {
        if (!row || !row.astatus || !row.aid) continue;
        const id = String(row.aid);
        if (!unique.has(id)) unique.set(id,row);
      }
    }
    const rows = [...unique.values()];
    if (!rows.length) return {status:'not_found',sot};
    const priority = {started:100,pending:70,suspended:50,completed:40,notdone:30,cancelled:10};
    rows.sort((a,b) => (priority[b.astatus]||20)-(priority[a.astatus]||20) || String(b.date||'').localeCompare(String(a.date||'')));
    const row = rows[0];
    const identifier = String(row.identifier||'').trim();
    const isFuera = /fuera\s+de\s+toa|off[ _-]?toa/i.test(identifier) || /fuera\s+de\s+toa|off[ _-]?toa/i.test(String(row.atype || '') + ' ' + String(row.aworktype || '') + ' ' + String(row.activityType || ''));
    // Respuestas capturadas en esta pestaña que mencionan esta SOT o actividad (p. ej. al abrirla en TOA)
    const aid = String(row.aid || '');
    // Solo se usa el objeto que pertenece a ESTA actividad (no otras actividades de la misma respuesta)
    const needles = [sot, aid].filter(Boolean);
    const extra = [];
    for (const b of seenBlobs.slice().reverse()) {
      if (!needles.some((n) => b.text.includes(n))) continue;
      let parsed; try { parsed = JSON.parse(b.text); } catch (_) { continue; }
      const owner = findOwner(parsed, needles);
      if (owner) extra.push(owner);
    }
    const detail = await detailFromLink(row);
    const det = extractDetails(detail?.payload || {}, [row,...extra]);
    // La búsqueda real de TOA incluye tipo y subtipo dentro de identifier.
    // Ej.: "FTTH Instalacion - FTTH01 - 1PLAY INTERNET - [dirección] - [agenda]".
    // Extraer únicamente los dos primeros segmentos, sin exponer la dirección.
    const identifierMatch = identifier.match(/^\s*((?:FTTH|HFC|DTH|LTE|COBRE)\s+[^-\r\n]+?)\s+-\s+((?:FTTH|HFC|DTH|LTE|COBRE)[A-Z]{0,5}\d{1,4})\s+-\s+(.+?)(?=\s+-\s+|$)/i);
    if (identifierMatch) {
      det.orderType ||= clean(identifierMatch[1]);
      det.subType ||= clean(identifierMatch[2] + ' - ' + identifierMatch[3]);
    }
    // Migración PV: el tipo contiene guiones internos (FTTH - PV MIGRACION HFC A FTTH).
    // Separar usando el código del subtipo, no el primer guion.
    if (!det.orderType) {
      const pv = identifier.match(/^\s*((?:FTTH|HFC|DTH|LTE|COBRE)\s*-\s*PV\s+[^\r\n]+?)\s+-\s+((?:FTTH|HFC|DTH|LTE|COBRE)[A-Z]{0,5}\d{1,4})\s+-\s+(.+?)(?=\s+-\s+|$)/i);
      if (pv) {
        det.orderType = clean(pv[1]);
        det.subType ||= clean(pv[2] + ' - ' + pv[3]);
      }
    }
    // Respaldo para otros tipos con guiones dentro del nombre.
    if (!det.orderType) {
      const coded = identifier.match(/^\s*((?:FTTH|HFC|DTH|LTE|COBRE)\b.+?)\s+-\s+((?:FTTH|HFC|DTH|LTE|COBRE)[A-Z]{0,5}\d{1,4})\s+-\s+(.+?)(?=\s+-\s+|$)/i);
      if (coded) {
        det.orderType = clean(coded[1]);
        det.subType ||= clean(coded[2] + ' - ' + coded[3]);
      }
    }
    // Fuera de TOA: el servicio puede estar en identifier o en el detalle.
    if (!det.service) {
      const svc = identifier.match(/(?:⚒️?\s*)?SERVICIO\s*:\s*([^\r\n|<]+)/i);
      if (svc) det.service = clean(svc[1]).split(/\s+-\s+(?=\d{6,}|(?:CALLE|AVENIDA|JR\.?|MZ\.?))/i)[0];
    }
    // Respaldo: identificar el tipo aun cuando TOA no envíe subtipo.
    if (!det.orderType) {
      const typeOnly = identifier.match(/^\s*((?:FTTH|HFC|DTH|LTE|COBRE)\s+(?:Instalaci[oó]n|Mantenimiento|Migraci[oó]n|Cambio de Plan|Cambio de Tecnología))\b/i);
      if (typeOnly) det.orderType = clean(typeOnly[1]);
    }
    const equipmentEligible=!isFuera&&toaShowsInstallEquipment(det.orderType||identifier);
    let equipment={status:equipmentEligible?'unavailable':'not_applicable'};
    if(equipmentEligible){
      if(aid){knownActivityIds.add(aid);while(knownActivityIds.size>40)knownActivityIds.delete(knownActivityIds.values().next().value);}
      // Cada fuente corresponde a esta fila o al detalle identificado de esta misma actividad.
      const byActivity=[];
      for(const b of seenBlobs.slice().reverse()){
        if(!aid||!b.text.includes(aid))continue;
        let parsed;try{parsed=JSON.parse(b.text);}catch{continue;}
        const scoped=findOwner(parsed,[aid]);
        if(scoped&&!Array.isArray(scoped)&&!Object.values(scoped).some(x=>Array.isArray(x)&&x.some(y=>y?.aid&&String(y.aid)!==aid)))byActivity.push(scoped);
        if(byActivity.length>=8)break;
      }
      const cached=seenEquipment.get(aid);
      equipment=equipmentFromScopedData([row,detail?.equipmentPayload,...byActivity])||detail?.equipmentSummary||sameOpenSotEquipment(sot,aid)||(cached&&Date.now()-cached.at<180000?cached.summary:null)||equipment;
    }
    const base = {status:'found',sot,activityStatus:String(row.astatus).slice(0,30),workTypeId:String(row.aworktype||''),activityDate:String(row.date||''),count:rows.length,equipmentEligible,equipment};
    try { console.info('[LUCARIO TOA] campos de la fila (solo nombres):', Object.keys(row).join(', ')); } catch (_) {}
    if (isFuera) return {...base, kind:'fuera', workType:det.service || 'Servicio no disponible'};
    const type = det.orderType;
    if (!type) return {...base, kind:'normal', workType:'Tipo de Orden no disponible'};
    const maintenance = /\b(?:mantenimiento|mantto|manto)\b/i.test(type);
    return {...base, kind:'normal', workType:maintenance ? type+'\n'+(det.subType || 'Sub Tipo de Orden no disponible') : type};
  }

  async function lookup(sot) {
    if (!liveSearch) return {status:'needs_calibration',message:'Busca cualquier SOT una vez en TOA para activar la consulta automática.'};
    const params = new URLSearchParams(liveSearch.params);
    params.set('searchValue',sot);
    // Reutiliza únicamente el formato capturado en la misma pestaña TOA, sin enviarlo a Laraigo.
    const headers = {...liveSearch.headers, 'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8'};
    const controller = new AbortController();
    const stop = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await originalFetch.call(window,liveSearch.url,{method:'POST',credentials:'same-origin',headers,body:params.toString(),signal:controller.signal,cache:'no-store'});
      if (response.status===401 || response.status===403) return {status:'auth',message:'Sesión o validación de TOA rechazada. Vuelve a buscar manualmente en TOA.'};
      if (!response.ok) return {status:'error',message:`TOA devolvió HTTP ${response.status}`};
      const text = await response.text();
      let data;
      try {data=JSON.parse(text);} catch (_) {return {status:'auth',message:'TOA no devolvió la búsqueda esperada. Revisa tu sesión e intenta otra búsqueda manual.'};}
      keepBlob(text);
      return summarize(data,sot,text);
    } catch(e) {return {status:'error',message:e.name==='AbortError'?'TOA no respondió en 12 segundos':'No se pudo consultar TOA'};}
    finally {clearTimeout(stop);}
  }
  window.addEventListener('message', async (event) => {
    if (event.source!==window || event.origin!==location.origin || !event.data || event.data.source!=='SY_TOA_CONTENT' || event.data.type!=='lookup') return;
    const sot=String(event.data.sot||'');
    const id=String(event.data.id||'');
    if (!/^\d{5,12}$/.test(sot) || !/^lc-\d+-[a-z0-9]+$/.test(id)) return;
    const result=await lookup(sot);
    window.postMessage({source:'SY_TOA_BRIDGE',type:'result',id,result},location.origin);
  });
})();
