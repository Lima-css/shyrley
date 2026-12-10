(() => {
 'use strict';
 const subs=new Set(), jobs=new Map(), id='shyrley-sim-local';
 const mockRows=[
  {date:'10/12/2026 08:15',action:'Alta ONT · simulada',status:'ÉXITO'},
  {date:'10/12/2026 08:22',action:'Validación · simulada',status:'ERROR'}
 ];
 // Esta página usa exclusivamente un perfil ficticio y almacenamiento local.
 try { localStorage.setItem('lc_asesor_name','ASESOR DEMO');localStorage.setItem('lc_auth_advisor_id_v1','DEMO001'); } catch {}
 function request(m){
  if(m.action==='shyrleySacLookup'){
   return Promise.resolve({ok:true,rows:m.serial==='ZTEG12345678'||m.serial==='ZTEG00000001'?mockRows:[]});
  }
  if(m.action!=='shyrleyOpenEquipmentOcr'||!['Serie','MAC','UA','equipo'].includes(m.kind)||!/^[0-9a-f-]{36}$/.test(m.token))return Promise.resolve({ok:false});
  if(!['127.0.0.1','localhost','[::1]'].includes(location.hostname)){
   const toast=document.getElementById('lc-toast');
   setTimeout(()=>{if(toast)toast.textContent='Para OCR, abre el simulador por localhost. Consulta el LEEME.';},0);
   return Promise.resolve({ok:false});
  }
  for(const [k,v] of jobs)if(v.end<Date.now()||v.child.closed)jobs.delete(k);
  const child=window.open('ocr/scan-local.html#'+m.token+'|'+encodeURIComponent(m.kind),'_blank');
  if(!child)return Promise.resolve({ok:false});
  jobs.set(m.token,{child,kind:m.kind,end:Date.now()+15*60*1000});
  return Promise.resolve({ok:true});
 }
 addEventListener('message',e=>{
  if(e.origin!==location.origin||e.data?.source!=='lc-demo-scan')return;
  const d=e.data,job=jobs.get(d.token);
  if(!job||job.child!==e.source||job.end<Date.now())return;
  if(d.action==='cancel'){jobs.delete(d.token);return;}
  if(d.action!=='apply'||!['Serie','MAC','UA'].includes(d.kind)||(job.kind!=='equipo'&&job.kind!==d.kind)||!/^[A-Z0-9:-]{7,24}$/.test(d.value||''))return;
  jobs.delete(d.token);let result={ok:false};
  for(const callback of subs)try{callback({action:'shyrleyReceiveEquipmentOcr',token:d.token,kind:d.kind,value:d.value},{id},r=>{if(r?.ok)result=r;});}catch{}
  job.child.postMessage({source:'lc-demo-host',token:d.token,result},location.origin);
 });
 async function image(value){
  try {
   const u=new URL(value,location.href);
   if(u.origin!==location.origin || u.protocol==='file:')return {ok:false};
   const resp=await fetch(u,{credentials:'omit',cache:'no-store'});if(!resp.ok)return {ok:false};
   const blob=await resp.blob();if(!blob.type.startsWith('image/')||blob.size>4000000)return {ok:false};
   return await new Promise(resolve=>{const fr=new FileReader();fr.onerror=()=>resolve({ok:false});fr.onload=()=>resolve({ok:true,dataUrl:fr.result});fr.readAsDataURL(blob);});
  } catch {return {ok:false};}
 }
 window.shyrleySimRuntime={request,image,subscribe:fn=>subs.add(fn),unsubscribe:fn=>subs.delete(fn)};
})();
