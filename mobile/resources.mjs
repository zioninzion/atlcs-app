// HTML media and image requests bypass window.fetch. Use the same cookie jar
// as CapacitorHttp, keeping byte-range requests and external URLs intact.
export function resourceURL(value,base){
  if(typeof value!=='string'||!value.startsWith('/api/'))return value;
  const remote=new URL(value,base);
  if(remote.origin!==base||!remote.pathname.startsWith('/api/'))return value;
  return '/_capacitor_http_interceptor_?u='+encodeURIComponent(remote.href);
}

export function bindResources(base){
  const resolve=value=>resourceURL(value,base);
  globalThis.acsResourceURL=resolve;
  const selector='img[src^="/api/"],audio[src^="/api/"],video[src^="/api/"],video[poster^="/api/"],source[src^="/api/"]';
  function update(node){
    if(!node.matches(selector))return;
    for(const key of ['src','poster']){
      const value=node.getAttribute(key);
      const next=resolve(value);
      if(next!==value)node.setAttribute(key,next);
    }
  }
  const observer=new MutationObserver(records=>{
    for(const record of records){
      if(record.type==='attributes')update(record.target);
      for(const node of record.addedNodes){
        if(node.nodeType!==1)continue;
        update(node);
        node.querySelectorAll(selector).forEach(update);
      }
    }
  });
  observer.observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:['src','poster']});
}
