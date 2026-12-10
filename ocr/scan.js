'use strict';
// Motor local. No botones, pestañas, archivos guardados, ni llamadas externas.
function shyrleyLabelResult(raw, expected) {
 const sets={cable:new Set(),mac:new Set(),serial:new Set(),knownSerial:new Set(),ua:new Set()};
 const text=String(raw).toUpperCase();
 const macPattern='([0-9A-F]{2}(?:[:. -]?[0-9A-F]{2}){5}|[0-9A-F]{4}(?:\\.[0-9A-F]{4}){2})(?![0-9A-Z])';
 const cable=new RegExp('(?:^|\\b)(?:C\\s*M\\s*MAC|C[ ._-]+MAC|CABLE MODEM MAC|DOCSIS MAC|HFC MAC)\\s*[:#= -]*'+macPattern);
 const generic=new RegExp('^\\s*MAC(?:\\s+ADDRESS)?\\s*[:#= -]*'+macPattern);
 const addMac=(set,m)=>{if(m)set.add(m[1].replace(/[^0-9A-F]/g,''));};
 for(const line of text.split(/\r?\n/)){
  addMac(sets.cable,line.match(cable));
  addMac(sets.mac,line.match(generic));
  const sn=line.match(/\b(?:GPON\s*(?:S\/?N|SERIAL(?:\s*(?:NUMBER|NO\.?))?)|SERIAL(?:\s*(?:NUMBER|NO\.?))?|SERIE(?:\s+ONT)?|S\s*[/.-]?\s*N)\s*[:#= -]*([A-Z0-9][A-Z0-9-]{6,22})\b/);
  if(sn&&/\d/.test(sn[1]))sets.serial.add(sn[1]);
  for(const match of line.matchAll(/\b(?:HWTC|ZTEG|ALCL|48575443|5A544547|ZTEATV|GZ)[A-Z0-9-]{6,18}\b/g))sets.knownSerial.add(match[0]);
  const ua=line.match(/\bU\.?A\.?\s*[:#= -]*(\d{7,18})\b/);
  if(ua)sets.ua.add(ua[1]);
 }
 const one=set=>set.size===1?[...set][0]:'';
 const pickSerial=()=>one(sets.knownSerial)||(!sets.knownSerial.size?one(sets.serial):'');
 const pickMac=()=>one(sets.cable)||(!sets.cable.size?one(sets.mac):'');
 const make=(kind,value)=>value?{ok:true,kind,value,...(kind==='Serie'&&/^M[A-Z0-9-]+$/.test(value)&&one(sets.ua)?{ua:one(sets.ua)}:{})}:null;
 if(expected==='MAC')return make('MAC',pickMac());
 if(expected==='Serie')return make('Serie',pickSerial());
 if(expected==='UA')return make('UA',one(sets.ua));
 if(expected!=='equipo')return null;
 if(sets.cable.size)return make('MAC',one(sets.cable));
 if(sets.knownSerial.size||sets.serial.size)return make('Serie',pickSerial());
 return make('MAC',one(sets.mac));
}
let workerPromise=null, processing=false, idleTimer;
function getWorker() {
 if(!workerPromise)workerPromise=Tesseract.createWorker('eng',1,{
  workerPath:new URL('worker.min.js',location.href).href,corePath:new URL('tesseract-core-lstm.js',location.href).href,
  langPath:new URL('./',location.href).href,workerBlobURL:false,cacheMethod:'none'
 }).catch(error=>{workerPromise=null;throw error;});
 return workerPromise;
}
async function scanMessage({kind,mime,base64}) {
 if(processing||!['Serie','MAC','UA','equipo'].includes(kind)||typeof base64!=='string'||base64.length>16*1024*1024)return {ok:false};
 processing=true;
 clearTimeout(idleTimer);
 let image;
 try {
  const data=atob(base64);
  if(!data.length||data.length>12*1024*1024)return {ok:false};
  const blob=new Blob([Uint8Array.from(data,c=>c.charCodeAt(0))],{type:mime});
  image=await createImageBitmap(blob);
  const scale=Math.min(2400/Math.max(image.width,image.height),Math.max(1,1400/Math.max(image.width,image.height)));
  const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
  const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  const worker=await getWorker();await worker.setParameters({tessedit_pageseg_mode:'11'});
  const result=await worker.recognize(canvas);
  return shyrleyLabelResult(result.data.text,kind)||{ok:false};
 }catch{return {ok:false};}
 finally{
  image?.close?.();
  processing=false;
  idleTimer=setTimeout(()=>{
   const worker=workerPromise;workerPromise=null;
   worker?.then(w=>w.terminate()).catch(()=>{});
  },45000);
 }
}
const runtime=globalThis.chrome?.runtime;
if(runtime?.id){
 runtime.onMessage.addListener((message,sender,respond)=>{
  if(message?.action!=='shyrleyLocalOcrEngine'||sender.id!==runtime.id||sender.tab)return false;
  scanMessage(message).then(respond);return true;
 });
}else if(['localhost','127.0.0.1','[::1]'].includes(location.hostname)){
 // El simulador usa el mismo motor y un documento oculto del mismo origen.
 addEventListener('message',event=>{
  if(event.origin!==location.origin||event.source!==window.parent||window.parent===window||
     event.data?.action!=='shyrleyLocalOcrEngine'||event.ports.length!==1)return;
  const port=event.ports[0];
  scanMessage(event.data).then(result=>{port.postMessage(result);port.close();});
 });
}
