// TOA (mundo aislado): recibe únicamente el resumen, nunca tokens ni cookies.
(() => {
  if (window.__syToaListenerV42) return;
  window.__syToaListenerV42 = true;
  const pending = new Map();
  window.addEventListener('message',(event)=>{
    if (event.source!==window || event.origin!==location.origin || !event.data || event.data.source!=='SY_TOA_BRIDGE') return;
    if (event.data.type==='result') {
      const request=pending.get(event.data.id);
      if (!request) return;
      pending.delete(event.data.id);clearTimeout(request.timer);
      request.respond({ok:true,result:event.data.result});
    }
  });
  chrome.runtime.onMessage.addListener((msg,_sender,respond)=>{
    if (!msg || msg.action!=='shyrleyToaLookup' || !/^\d{5,12}$/.test(String(msg.sot||''))) return;
    const id=`lc-${Date.now()}-${Math.random().toString(36).slice(2,9)}`;
    const timer=setTimeout(()=>{const request=pending.get(id);if(request){pending.delete(id);respond({ok:false,status:'timeout'});}},14500);
    pending.set(id,{timer,respond});
    window.postMessage({source:'SY_TOA_CONTENT',type:'lookup',id,sot:String(msg.sot)},location.origin);
    return true;
  });
})();
