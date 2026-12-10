'use strict';
const [token='',raw='']=location.hash.slice(1).split('|');
let kind='';try{kind=decodeURIComponent(raw);}catch{}
function localSend(m){
 if(!window.opener||!['localhost','127.0.0.1','[::1]'].includes(location.hostname))return Promise.resolve({ok:false});
 if(m.action==='shyrleyCancelEquipmentOcr'){
  window.opener.postMessage({source:'lc-demo-scan',action:'cancel',token},location.origin);return Promise.resolve({ok:true});
 }
 return new Promise(resolve=>{
  let timer;
  const finish=r=>{clearTimeout(timer);removeEventListener('message',onReply);resolve(r);};
  const onReply=e=>{if(e.source===window.opener&&e.origin===location.origin&&e.data?.source==='lc-demo-host'&&e.data?.token===token)finish(e.data.result);};
  addEventListener('message',onReply);
  timer=setTimeout(()=>finish({ok:false}),2000);
  window.opener.postMessage({source:'lc-demo-scan',action:'apply',token,kind:m.kind,value:m.value},location.origin);
 });
}
const byFlow=id=>document.getElementById(id);
const authIdentifier=x=>{const s=String(x||'').trim().toUpperCase();return /^(?:[A-F0-9]{2}[:-]){5}[A-F0-9]{2}$/.test(s)?s.replace(/[:-]/g,''):/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(s)?s:'';};
const formattedCableMac=x=>/^[A-F0-9]{12}$/.test(x)?x.match(/../g).join(':'):'';
function extractOcr(raw){
 const out=[];const add=(kind,value)=>{
  const clean=authIdentifier(value);
  if(clean&&!out.some(x=>x.value===clean)){
   let display=kind==='MAC'?formattedCableMac(clean):clean;
   if(display)out.push({kind,value:clean,display});
  }
 };
 for(const line of String(raw).toUpperCase().split(/\r?\n/)){
  for(const m of line.matchAll(/\b(?:GPON\s*SN|SERIAL(?:\s*(?:NUMBER|NO\.?))?|SERIE(?:\s+ONT)?|S\s*[/.-]?\s*N)\s*[:#=]?\s*([A-Z0-9][A-Z0-9-]{6,22})\b/g))add('Serie',m[1]);
  for(const m of line.matchAll(/\b(?:HWTC|ZTEG|ALCL|48575443|5A544547|ZTEATV|GZ)[A-Z0-9-]{6,18}\b/g))add('Serie',m[0]);
  for(const m of line.matchAll(/\b(?:[A-F0-9]{2}[:-]){5}[A-F0-9]{2}\b/g))add('MAC',m[0]);
  for(const m of line.matchAll(/\b(?:CM\s*MAC|C\s*MAC|MAC)\s*[:#=]?\s*([A-F0-9]{12})\b/g))add('MAC',m[1]);
  for(const m of line.matchAll(/\bU\.?A\.?\s*[:#=]?\s*(\d{7,18})\b/g))add('UA',m[1]);
 }
 return out;
}

const scanner=byFlow('scanner'), cv=byFlow('scan-screen'), ctx=cv.getContext('2d'), choose=byFlow('scan-candidates'), scanStatus=byFlow('scan-status');
let photo=null, crop=null, drag=null, target=null, uaTarget=null, expected='', workerPromise=null, matches=[], revision=0, busy=false;
function drawScan(){
 if(!photo)return;
 ctx.drawImage(photo,0,0,cv.width,cv.height);
 if(crop){ctx.fillStyle='#38bdf82e';ctx.fillRect(crop.x,crop.y,crop.w,crop.h);ctx.strokeStyle='#22d3ee';ctx.lineWidth=Math.max(2,cv.width/400);ctx.strokeRect(crop.x,crop.y,crop.w,crop.h);}
}
function clearCandidate(){
 matches=[];choose.hidden=true;choose.replaceChildren();byFlow('scan-apply').disabled=true;byFlow('scan-text').textContent='';
}
async function loadPhoto(file){
 if(!file||busy)return;
 const seq=++revision; clearCandidate();
 if(file.size>20*1024*1024){photo=null;cv.hidden=true;byFlow('scan-run').disabled=true;scanStatus.textContent='Usa una imagen de hasta 20 MB.';return;}
 try{
  let img=await createImageBitmap(file);
  if(revision!==seq||!scanner.open){img.close?.();return;}
  photo?.close?.();photo=img;crop=null;drag=null;
  const limit=Math.min(1,2400/Math.max(photo.width,photo.height));
  cv.width=Math.max(1,Math.round(photo.width*limit));cv.height=Math.max(1,Math.round(photo.height*limit));cv.hidden=false;drawScan();
  byFlow('scan-run').disabled=false;byFlow('scan-reset').disabled=true;scanStatus.textContent='Lista. Recorta la etiqueta o lee la foto completa.';
 }catch{photo?.close?.();photo=null;cv.hidden=true;byFlow('scan-run').disabled=true;scanStatus.textContent='No se pudo abrir la imagen.';}
}
function openScanner(input,kind,ua=null){
 if(busy)return;
 target=input;expected=kind;uaTarget=ua;revision++;photo?.close?.();photo=null;crop=null;drag=null;cv.hidden=true;clearCandidate();byFlow('scan-file').value='';byFlow('scan-run').disabled=true;byFlow('scan-reset').disabled=true;
 scanStatus.textContent='Elige una foto, pégala o usa la etiqueta ficticia.';scanner.showModal();
}
function coords(event){
 const rc=cv.getBoundingClientRect();
 return {x:Math.min(cv.width,Math.max(0,(event.clientX-rc.left)*cv.width/rc.width)),y:Math.min(cv.height,Math.max(0,(event.clientY-rc.top)*cv.height/rc.height))};
}
cv.onpointerdown=e=>{if(!photo||busy||e.button!==0)return;cv.setPointerCapture(e.pointerId);drag=coords(e);};
cv.onpointermove=e=>{if(!drag||!cv.hasPointerCapture(e.pointerId))return;const end=coords(e);crop={x:Math.min(drag.x,end.x),y:Math.min(drag.y,end.y),w:Math.abs(drag.x-end.x),h:Math.abs(drag.y-end.y)};drawScan();};
cv.onpointerup=()=>{if(!drag)return;drag=null;if(!crop||crop.w<12||crop.h<12)crop=null;clearCandidate();byFlow('scan-reset').disabled=!crop;drawScan();};
cv.onpointercancel=()=>{drag=null;crop=null;drawScan();};
byFlow('scan-reset').onclick=()=>{crop=null;clearCandidate();byFlow('scan-reset').disabled=true;drawScan();};
byFlow('scan-close').onclick=async()=>{await localSend({action:'shyrleyCancelEquipmentOcr',token}).catch(()=>{});window.close();};
byFlow('scan-file').onchange=e=>loadPhoto(e.target.files[0]);
scanner.addEventListener('paste',e=>{const f=[...e.clipboardData.items].find(x=>x.kind==='file'&&x.type.startsWith('image/'))?.getAsFile();if(f){e.preventDefault();loadPhoto(f);}});
byFlow('scan-example').onclick=async()=>{if(location.protocol==='file:'){scanStatus.textContent='Para escanear, abre el simulador por localhost. Mira LEEME.txt.';return;}try{let response=await fetch('etiqueta-demo.png');if(!response.ok)throw new Error('demo');await loadPhoto(await response.blob());}catch{scanStatus.textContent='No pude abrir la etiqueta ficticia.';}};
function getWorker(){
 if(!workerPromise)workerPromise=Tesseract.createWorker('eng',1,{
  workerPath:new URL('worker.min.js',location.href).href,corePath:new URL('tesseract-core-lstm.js',location.href).href,langPath:new URL('./',location.href).href,workerBlobURL:false,cacheMethod:'none',
  logger:m=>{if(scanner.open&&m.status==='recognizing text')scanStatus.textContent='Leyendo la etiqueta… '+Math.round(m.progress*100)+'%';}
 }).catch(e=>{workerPromise=null;throw e;});
 return workerPromise;
}
function buildCropCanvas(){
 const rect=crop||{x:0,y:0,w:cv.width,h:cv.height};
 const s=Math.min(2400/Math.max(rect.w,rect.h),Math.max(1,1200/Math.max(rect.w,rect.h)));
 const temp=document.createElement('canvas');temp.width=Math.max(1,Math.round(rect.w*s));temp.height=Math.max(1,Math.round(rect.h*s));
 const p=temp.getContext('2d',{willReadFrequently:true}), fx=photo.width/cv.width, fy=photo.height/cv.height;
 p.drawImage(photo,rect.x*fx,rect.y*fy,rect.w*fx,rect.h*fy,0,0,temp.width,temp.height);
 const d=p.getImageData(0,0,temp.width,temp.height);
 for(let i=0;i<d.data.length;i+=4){const v=Math.max(0,Math.min(255,(0.299*d.data[i]+0.587*d.data[i+1]+0.114*d.data[i+2]-128)*1.2+128));d.data[i]=d.data[i+1]=d.data[i+2]=v;}
 p.putImageData(d,0,0);return temp;
}
byFlow('scan-run').onclick=async()=>{
 if(!photo||busy)return;
 if(location.protocol==='file:'){scanStatus.textContent='Para escanear, abre el simulador por localhost. Mira LEEME.txt.';return;}
 const seq=revision;busy=true;clearCandidate();byFlow('scan-run').disabled=true;byFlow('scan-example').disabled=true;byFlow('scan-file').disabled=true;
 scanStatus.textContent='Iniciando OCR local…';
 try{
  const work=buildCropCanvas(),worker=await getWorker();
  await worker.setParameters({tessedit_pageseg_mode:'11'});
  const resp=await worker.recognize(work);
  if(seq!==revision||!scanner.open)return;
  byFlow('scan-text').textContent=resp.data.text;
  matches=extractOcr(resp.data.text).filter(x=>expected==='equipo'||x.kind===expected).filter(x=>x.kind!=='UA'||uaTarget||expected==='UA');
  choose.replaceChildren(...matches.map((x,i)=>new Option(x.kind+' · '+x.display,String(i))));choose.hidden=!matches.length;byFlow('scan-apply').disabled=!matches.length;
  scanStatus.textContent=matches.length?'Revisa y elige el dato antes de usarlo.':'No detecté un dato válido para este campo. Recorta la etiqueta e inténtalo otra vez.';
 }catch(e){if(seq===revision&&scanner.open)scanStatus.textContent='No pude leer con el OCR local: '+String(e?.message||e).slice(0,180);}
 finally{busy=false;byFlow('scan-run').disabled=!photo;byFlow('scan-example').disabled=false;byFlow('scan-file').disabled=false;}
};
byFlow('scan-apply').onclick=async()=>{
 const x=matches[+choose.value];if(!x)return;
 byFlow('scan-apply').disabled=true;
 const r=await localSend({action:'shyrleyApplyEquipmentOcr',token,value:x.display,kind:x.kind}).catch(()=>null);
 if(r?.ok){window.close();return;}
 scanStatus.textContent='No se aplicó: vuelve al mismo ticket y abre Escanear equipo de nuevo.';
};
scanner.addEventListener('cancel',e=>e.preventDefault());
if(window.opener&&/^[0-9a-f-]{36}$/.test(token)&&['Serie','MAC','UA','equipo'].includes(kind))openScanner(document.body,kind);
else document.body.textContent='Abre Escanear equipo desde un ticket de Shyrley.';
