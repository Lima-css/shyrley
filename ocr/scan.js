'use strict';
// Solo datos de la etiqueta, de forma local. No usar QR, claves Wi-Fi ni servicios externos.
const SERIAL_FORMATS=[
 /^(?:48575443|5A544547|414C434C)[0-9A-F]{8}$/,
 /^(?:HWTC|ZTEG|ALCL)[0-9A-F]{8}$/,
 /^GZ\d{14}$/,
 /^ZTEATV\d{11}$/,
 /^ZTEY[A-Z0-9]{4}\d{7,8}$/
];
const knownSerial=s=>SERIAL_FORMATS.some(re=>re.test(s));
const macCode=s=>{const v=s.trim();const m=v.match(/^(?:[0-9A-F]{12}|[0-9A-F]{2}(?:[:. -][0-9A-F]{2}){5}|[0-9A-F]{4}(?:\.[0-9A-F]{4}){2})(?=$|[^0-9A-Z:-])/);return m?m[0].replace(/[^0-9A-F]/g,''):'';};
const one=set=>set.size===1?[...set][0]:'';
function scanCandidates(){
 return {bars:new Set(),regions:[],serial:new Map(),cable:new Map(),mac:new Map(),ua:new Map()};
}
function addRead(map,v,weight,pass){
 if(!v)return;
 const x=map.get(v)||{weight,passes:new Set()};
 x.weight=Math.max(x.weight,weight);x.passes.add(pass);map.set(v,x);
}
const serialBase='(?:[A-Z0-9][A-Z0-9-]{6,22})';
const labels={
 specific:/^\s*(?:(?:[DSG]\s*)?[-./]\s*S\s*[/.-]?\s*N|(?:GPON|STB|ONT)\s*(?:S\s*[/.-]?\s*N|SERIAL(?:\s+(?:NUMBER|NO\.?))?)|N[UÚ]MERO\s+DE\s+SER[IL]E|SERIE(?:\s+ONT)?)\b/,
 normal:/^\s*(?:S\s*[/.-]?\s*N|SERIAL(?:\s+(?:NUMBER|NO\.?))?)\b/,
 cable:/\b(?:C\s*M\s*MAC|C[ ._-]+MAC|CABLE\s+MODEM\s+MAC|DOCSIS\s+MAC|HFC\s+MAC)(?:\s*\(\s*NODE\s*ID\s*\))?\s*[:#= -]*/,
 skip:/\b(?:PACKING|PROD(?:UCT)?\s*[I1]D|EAN|FCC|PASSWORD|WIFI\s+KEY|WLAN\s+KEY|SSID)\b/
};
function addOcrText(pool,raw,pass) {
 const lines=String(raw||'').normalize('NFKC').toUpperCase().split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
 for(const [i,line] of lines.entries()){
  const m=line.match(labels.cable);
  if(m)addRead(pool.cable,macCode(line.slice(m.index+m[0].length)),3,pass);
  const plain=line.match(/^MAC(?:\s+ADDRESS)?\s*[:#= -]+(.*)$/);
  if(plain)addRead(pool.mac,macCode(plain[1]),1,pass);
  const ua=line.match(/^U\s*\.?\s*A\.?\s*[:#= -]+(\d{7,18})(?!\w)/);
  if(ua)addRead(pool.ua,ua[1],2,pass);
  if(labels.skip.test(line))continue;
  const label=line.match(labels.specific)||line.match(labels.normal);
  const text=label ? line.slice(label[0].length).replace(/^\s*[:#= -]+\s*/,'') : line;
  const value=text.match(new RegExp('^('+serialBase+')(?![A-Z0-9-])'))?.[1]||'';
  // Los formatos conocidos tienen longitud exacta; no insertar un prefijo incompleto.
  const allowGeneric=value&&/\d/.test(value)&&!macCode(value)&&!/^(?:HWTC|ZTEG|ALCL|ZTEATV|ZTEY|GZ|48575443|5A544547)/.test(value);
  if(label&&allowGeneric&&!(labels.skip.test(lines[i-1]||'')&&!labels.specific.test(line)))addRead(pool.serial,value,2,pass);
  const known=knownSerial(value)?value
    :text.match(/^(ZTEY[A-Z0-9][ \t]*[A-Z0-9][ \t]*[A-Z0-9][ \t]*[A-Z0-9][ \t]*\d{7,8})(?![A-Z0-9])/)?.[1]?.replace(/[ \t]/g,'')
      ||text.match(/^(GZ\d{3,7}[ \t]+\d{7,11})(?!\d)/)?.[1]?.replace(/[ \t]/g,'')||'';
  if(knownSerial(known))addRead(pool.serial,known,label?3:2,pass);
 }
}
function chooseLabel(pool,expected,strong=false) {
 const verified=new Set([...pool.bars].filter(knownSerial));
 if(verified.size>1)return null;
 const pick=(map,min=1)=>one(new Set([...map].filter(([value,x])=>x.weight>=min&&(!strong||x.passes.size>1||pool.bars.has(value))).map(([v])=>v)));
 const serial=one(verified)||pick(pool.serial);
 const barcodeMacs=[...pool.bars].filter(v=>/^[A-F0-9]{12}$/.test(v));
 const cable=pick(pool.cable);
 const mac=pool.cable.size?cable:barcodeMacs.length>1?'':pick(pool.mac);
 const ua=pick(pool.ua);
 const result=(kind,value)=>value?{ok:true,kind,value,...(kind==='Serie'&&/^M[A-Z0-9-]+$/.test(value)&&ua?{ua}:{})}:null;
 if(expected==='UA')return result('UA',ua);
 if(expected==='Serie')return result('Serie',serial);
 if(expected==='MAC')return result('MAC',mac);
 if(expected!=='equipo')return null;
 if(pool.cable.size)return result('MAC',cable);
 // Una etiqueta de módem con varios MAC no debe devolver otro identificador en su lugar.
 if(barcodeMacs.length>1)return null;
 return result('Serie',serial)||result('MAC',mac);
}
const runtime=globalThis.chrome?.runtime;
const here=file=>new URL(file,location.href).href;
let workerPromise=null,processing=false,idleTimer,barReady=false;
function getWorker(){
 if(!workerPromise)workerPromise=Tesseract.createWorker('eng',1,{
  workerPath:here('worker.min.js'),corePath:here('tesseract-core-lstm.js'),
  langPath:here('./'),workerBlobURL:false,cacheMethod:'none'
 }).catch(error=>{workerPromise=null;throw error;});
 return workerPromise;
}
async function readLabelBars(input,pool,rememberRegions=false){
 if(!globalThis.ZXingWASM)return;
 try {
  if(!barReady){
   ZXingWASM.prepareZXingModule({overrides:{locateFile:path=>here(path)}});
   barReady=true;
  }
  for(const r of await ZXingWASM.readBarcodes(input,{formats:['Code128','Code39','Code93','ITF'],tryHarder:true,tryRotate:true,tryDownscale:true,maxNumberOfSymbols:16})){
   const v=r.text.trim().toUpperCase();
   if(/^[A-Z0-9-]{7,23}$/.test(v)){
    pool.bars.add(v);
    if(rememberRegions&&/^[A-F0-9]{12}$/.test(v)&&r.orientation===0&&r.position){
     pool.regions.push({value:v,pos:r.position});
    }
   }
  }
 } catch { /* Sin lector de barras se sigue usando el OCR local. */ }
}
function regionCanvas(image,x,y,w,h,target){
 const canvas=document.createElement('canvas');
 const scale=Math.min(3,target/w);
 canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);
 if(!canvas.width||!canvas.height)return null;
 const ctx=canvas.getContext('2d');
 ctx.filter='grayscale(1) contrast(1.5)';
 ctx.drawImage(image,x,y,w,h,0,0,canvas.width,canvas.height);
 return canvas;
}
async function readCableRegions(worker,image,pool){
 if(!pool.regions.length || pool.regions.length>8)return;
 for(const {value,pos:{topLeft:l,topRight:r}} of pool.regions){
  const w=r.x-l.x;
  const x=Math.max(0,l.x-Math.round(w*.08));
  const y=Math.max(0,Math.min(l.y,r.y)-Math.round(w*.16));
  const h=Math.max(l.y,r.y)-y+Math.round(w*.025);
  if(w<32||h<10||x>=image.width||y>=image.height)continue;
  const canvas=regionCanvas(image,x,y,Math.min(image.width-x,Math.round(1.16*w)),Math.min(image.height-y,h),1300);
  if(!canvas)continue;
  await worker.setParameters({tessedit_pageseg_mode:'7'});
  const result=await worker.recognize(canvas);
  const txt=result.data.text.normalize('NFKC').toUpperCase().trim();
  const match=txt.match(labels.cable);
  if(!match)continue;
  const printed=macCode(txt.slice(match.index+match[0].length));
  if(printed&&printed!==value)continue;
  // La etiqueta CM sobre su propio código comprueba el tipo de MAC.
  if(printed===value||/\bNODE\s*ID\b/.test(match[0])&&result.data.confidence>=65)addRead(pool.cable,value,3,'barcode-label');
 }
}
function labelCanvas(image,rotation,contrast,sharpen=false){
 const max=Math.max(image.width,image.height);
 const scale=Math.min(2600/max,Math.max(1,1600/max));
 const w=Math.round(image.width*scale),h=Math.round(image.height*scale);
 const canvas=document.createElement('canvas');
 const rad=rotation*Math.PI/180;
 const ax=Math.abs(Math.cos(rad)),ay=Math.abs(Math.sin(rad));
 canvas.width=Math.round(w*ax+h*ay);canvas.height=Math.round(w*ay+h*ax);
 const ctx=canvas.getContext('2d',{willReadFrequently:true});
 ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
 ctx.translate(canvas.width/2,canvas.height/2);ctx.rotate(rotation*Math.PI/180);
 ctx.drawImage(image,-w/2,-h/2,w,h);
 if(contrast){
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height), a=pixels.data, hist=new Uint32Array(256);
  for(let i=0;i<a.length;i+=4){
   const gray=(a[i]*77+a[i+1]*150+a[i+2]*29)>>8;
   hist[gray]++;a[i]=a[i+1]=a[i+2]=gray;
  }
  const cut=Math.floor(canvas.width*canvas.height*.009);
  let lo=0,hi=255,acc=0;
  while(lo<254&&(acc+=hist[lo])<cut)lo++;
  acc=0;while(hi>1&&(acc+=hist[hi])<cut)hi--;
  if(hi-lo>30){
   const scale=255/(hi-lo);
   for(let i=0;i<a.length;i+=4)a[i+1]=a[i+2]=a[i]=Math.min(255,Math.max(0,(a[i]-lo)*scale));
  }
  if(sharpen){
   const stride=canvas.width, gray=new Uint8Array(canvas.width*canvas.height);
   for(let i=0,j=0;i<a.length;i+=4,j++)gray[j]=a[i];
   for(let y=1;y<canvas.height-1;y++) for(let x=1;x<stride-1;x++){
    const i=y*stride+x, v=gray[i], blurred=(gray[i-1]+gray[i+1]+gray[i-stride]+gray[i+stride])/4;
    const sharp=Math.min(255,Math.max(0,v+(v-blurred)*1.15));
    a[4*i]=a[4*i+1]=a[4*i+2]=sharp;
   }
  }
  ctx.putImageData(pixels,0,0);
 }
 return canvas;
}
async function scanMessage({kind,mime,base64}){
 if(processing||!['Serie','MAC','UA','equipo'].includes(kind)||typeof base64!=='string'||base64.length>16*1024*1024)return {ok:false};
 processing=true;clearTimeout(idleTimer);
 let image;
 try {
  const data=atob(base64);
  if(!data.length||data.length>12*1024*1024)return {ok:false};
  const blob=new Blob([Uint8Array.from(data,c=>c.charCodeAt(0))],{type:mime});
  image=await createImageBitmap(blob);
  const deadline=performance.now()+26000;
  const pool=scanCandidates();
  // Formatos conocidos y comprobados por el lector. Un código sin etiqueta nunca decide entre MAC.
  await readLabelBars(blob,pool,true);
  if(kind==='Serie'||kind==='equipo'){
   let v=chooseLabel(pool,kind,true);
   if(v?.kind==='Serie'&&knownSerial(v.value))return v;
   for(const angle of [4,-4]){
    const tilted=labelCanvas(image,angle,true,true);
    await readLabelBars(tilted.getContext('2d').getImageData(0,0,tilted.width,tilted.height),pool);
    v=chooseLabel(pool,kind,true);
    if(v?.kind==='Serie'&&knownSerial(v.value))return v;
   }
  }
  const worker=await getWorker();
  if(kind==='MAC'||kind==='equipo'){
   await readCableRegions(worker,image,pool);
   const cable=chooseLabel(pool,kind,true);
   if(cable?.kind==='MAC')return cable;
  }
  const crop=(x,y,w,h)=>regionCanvas(image,Math.round(image.width*x),Math.round(image.height*y),Math.round(image.width*w),Math.round(image.height*h),1900);
  const views=[
   [()=>labelCanvas(image,0,false),'11'],
   [()=>crop(.15,.25,.7,.5),'6'], [()=>crop(.10,.38,.80,.27),'6'], [()=>crop(.12,.36,.51,.37),'6'],
   [()=>labelCanvas(image,0,true),'6'], [()=>labelCanvas(image,0,true),'11'],
   [()=>labelCanvas(image,90,true),'11'], [()=>labelCanvas(image,-90,true),'11'],
   [()=>labelCanvas(image,90,true),'6'], [()=>labelCanvas(image,-90,true),'6'],[()=>labelCanvas(image,180,true),'11']
  ];
  for(const [i,[render,psm]] of views.entries()){
   if(i&&performance.now()>deadline)break;
   const canvas=render();
   if(!canvas)continue;
   await worker.setParameters({tessedit_pageseg_mode:psm});
   const result=await worker.recognize(canvas);
   addOcrText(pool,result.data.text,i);
   const certain=chooseLabel(pool,kind,true);
   if(certain){
    // El MAC solo se confirma con su etiqueta, y se coteja con el código si está disponible.
    if(certain.kind!=='MAC'||pool.cable.has(certain.value)||pool.mac.get(certain.value)?.passes.size>1)return certain;
   }
  }
  // Sin código o dos pasadas concordantes, no rellenar con lecturas truncadas o dudosas.
  return chooseLabel(pool,kind,true)||{ok:false};
 }catch{return {ok:false};}
 finally {
  image?.close?.();
  processing=false;
  idleTimer=setTimeout(()=>{
   const worker=workerPromise;workerPromise=null;
   worker?.then(w=>w.terminate()).catch(()=>{});
  },45000);
 }
}
if(runtime?.id){
 runtime.onMessage.addListener((message,sender,respond)=>{
  if(message?.action!=='shyrleyLocalOcrEngine'||sender.id!==runtime.id||sender.tab)return false;
  scanMessage(message).then(respond);return true;
 });
}else if(['localhost','127.0.0.1','[::1]'].includes(location.hostname)){
 addEventListener('message',event=>{
  if(event.origin!==location.origin||event.source!==window.parent||window.parent===window||
     event.data?.action!=='shyrleyLocalOcrEngine'||event.ports.length!==1)return;
  const port=event.ports[0];
  scanMessage(event.data).then(result=>{port.postMessage(result);port.close();});
 });
}
