'use strict';
// Isolated, on-demand, read-only integrations. No data persisted from SAC/OCR.
const SAC_SITE_KEY='shyrley_sac_site_origin';
const lcWeb = (u) => {try{return new URL(u);}catch{return null;}};
const lcLaraigo = sender => {
 const u=lcWeb(sender.tab?.url);
 return sender.frameId===0 && u && u.protocol==='https:' && /(^|\.)laraigo\.com$/i.test(u.hostname);
};
const lcSacPage = (u,origin) => {const v=lcWeb(u);return v && v.origin===origin && /^\/sac(?:\/|$)/i.test(v.pathname);};
const lcOnt = s => /^(?:[A-Z][A-Z0-9]{9,19}|(?:48575443|5A544547)[A-F0-9]{6,12})$/.test(s)&&!/^[A-F0-9]{12}$/.test(s);
let shyrleyOcrOpening = null;
const SHYRLEY_OCR_PAGE = 'ocr/scan.html';
async function shyrleyEnsureOcrDocument() {
 const url=chrome.runtime.getURL(SHYRLEY_OCR_PAGE);
 if(!shyrleyOcrOpening) {
  shyrleyOcrOpening=(async()=>{
   const contexts=typeof chrome.runtime.getContexts==='function'
    ?await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT'],documentUrls:[url]})
    :(await clients.matchAll()).filter(client=>client.url===url);
   if(!contexts.length)await chrome.offscreen.createDocument({
    url:SHYRLEY_OCR_PAGE,reasons:['WORKERS'],justification:'Reconocer localmente una foto del ticket sin abrir una pestaña.'
   });
  })().finally(()=>{shyrleyOcrOpening=null;});
 }
 await shyrleyOcrOpening;
}
async function lcRunAction(req,sender){
 if(req.action==='shyrleySacSetup'){
  if(!lcLaraigo(sender))return {ok:false,status:'invalid'};
  const site=lcWeb(String(req.origin||''));
  if(!site||!['http:','https:'].includes(site.protocol)||site.username||site.password)return {ok:false,status:'invalid'};
  await chrome.storage.local.set({[SAC_SITE_KEY]:site.origin});return {ok:true,origin:site.origin};
 }
 if(req.action==='shyrleySacLookup'){
  const serial=String(req.serial||'').toUpperCase();
  if(!lcLaraigo(sender)||!lcOnt(serial))return {ok:false,status:'invalid'};
  const cfg=await chrome.storage.local.get(SAC_SITE_KEY), origin=cfg[SAC_SITE_KEY];
  if(!origin)return {ok:false,status:'not_configured'};
  const tabs=(await chrome.tabs.query({})).filter(t=>lcSacPage(t.url,origin)&&t.incognito===sender.tab.incognito);
  const tab=tabs.find(t=>!/\/login/i.test(t.url))||tabs[0];
  if(!tab)return {ok:false,status:'no_tab'};
  const [result]=await chrome.scripting.executeScript({target:{tabId:tab.id},args:[serial,[origin]],func:async (serial,allowed)=>{
   if(!allowed.includes(location.origin)||!/^\/sac(?:\/|$)/i.test(location.pathname))return {ok:false,status:'no_tab'};
   const u=new URL('/sac/HistorySearch.action',location.origin);
   u.search=new URLSearchParams({searchSubmit:'true',advancedSearch:'false',lastSearchWasAdvanced:'',criteria:serial,pageSize:'25',offset:'1'});
   for(const key of ['accountNumber','deviceIdentifier','serviceIdentifier','action','actionDetails','description','username','errorCode','status','startTime','endTime'])u.searchParams.set('refinedSearchCriteria.'+key,'');
   u.searchParams.set('refinedSearchCriteria.refinedSearch','false');
   const res=await fetch(u,{method:'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)}).catch(()=>null);
   if(!res)return {ok:false,status:'no_response'};
   if([401,403].includes(res.status))return {ok:false,status:'auth'};
   if(!res.ok)return {ok:false,status:'http'};
   const markup=await res.text();
   if(markup.length>2000000)return {ok:false,status:'unexpected'};
   const doc=new DOMParser().parseFromString(markup,'text/html');
   if(/\/login/i.test(res.url)||doc.querySelector('input[type=password]'))return {ok:false,status:'auth'};
   const simplify=x=>String(x||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
   const val=el=>{let copy=el.cloneNode(true);copy.querySelectorAll('script,style,template,[hidden]').forEach(n=>n.remove());return copy.textContent.trim().replace(/\s+/g,' ').slice(0,140);};
   for(const t of doc.querySelectorAll('table')){
    const head=t.tHead?.rows[0]||[...t.rows].find(row=>row.querySelector('th'));if(!head)continue;
    const names=[...head.cells].map(val).map(simplify);
    const ai=names.findIndex(x=>/^(accion|action)/.test(x)), si=names.findIndex(x=>/^(estado|status)/.test(x)), di=names.findIndex(x=>/fecha|hora|time|date|modifica|modified/.test(x));
    if(ai<0||si<0)continue;
    const rows=[...t.rows].filter(row=>row!==head&&row.cells.length>Math.max(ai,si,di)&&!row.querySelector('th')).slice(0,25).map(row=>({action:val(row.cells[ai]),status:val(row.cells[si]),date:di<0?'':val(row.cells[di])})).filter(r=>r.action||r.status);
    return {ok:true,rows};
   }
   if(/no (?:se encontraron|hay) (?:registros|resultados)|no records found|0 registros/.test(simplify(doc.body?.textContent)))return {ok:true,rows:[]};
   return {ok:false,status:'unexpected'};
  }});
  return result?.result||{ok:false,status:'no_response'};
 }
 if(req.action==='shyrleyScanChatPhoto'){
  if(!lcLaraigo(sender)||!['Serie','MAC','UA','equipo'].includes(req.kind)||
     !['image/jpeg','image/png','image/webp','image/gif','image/bmp','image/avif','application/octet-stream'].includes(req.mime)||
     typeof req.base64!=='string'||!req.base64.length||req.base64.length>16*1024*1024||req.base64.length%4!==0||
     !chrome.offscreen?.createDocument)return {ok:false};
  await shyrleyEnsureOcrDocument();
  return (await chrome.runtime.sendMessage({
   action:'shyrleyLocalOcrEngine',mime:req.mime,base64:req.base64,kind:req.kind
  }))||{ok:false};
 }
 if(req.action==='shyrleyReadOcrPhoto'){
  if(!lcLaraigo(sender)||typeof req.url!=='string'||req.url.length>4096)return {ok:false};
  const url=lcWeb(req.url), origin=lcWeb(sender.tab.url).origin;
  if(!url||url.protocol!=='https:'||url.username||url.password)return {ok:false};
  const limit=12*1024*1024;
  const response=await fetch(url,{credentials:url.origin===origin?'include':'omit',redirect:'error',
    referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.timeout(10000)});
  const mime=String(response.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase();
  if(!response.ok||!response.body||!['image/jpeg','image/png','image/webp','image/gif','image/bmp','image/avif','application/octet-stream'].includes(mime)
     ||Number(response.headers.get('Content-Length'))>limit)return {ok:false};
  const reader=response.body.getReader(),chunks=[];
  let total=0;
  try{
   for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    total+=value.byteLength;
    if(total>limit){await reader.cancel();return {ok:false};}
    chunks.push(value);
   }
  }finally{reader.releaseLock();}
  if(!total)return {ok:false};
  const binary=[];
  for(const chunk of chunks)for(let n=0;n<chunk.length;n+=8192)binary.push(String.fromCharCode(...chunk.subarray(n,n+8192)));
  return {ok:true,mime,base64:btoa(binary.join(''))};
 }
 return {ok:false,status:'invalid'};
}
chrome.runtime.onMessage.addListener((req,sender,respond)=>{
 if(!['shyrleySacLookup','shyrleyReadOcrPhoto','shyrleyScanChatPhoto','shyrleySacSetup'].includes(req?.action))return false;
 if(sender.id!==chrome.runtime.id)return false;
 lcRunAction(req,sender).then(respond).catch(()=>respond({ok:false,status:'no_response'}));
 return true;
});
