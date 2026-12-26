// The capacitor: origin on iOS cannot put these URLs in HTTP Cache Storage.
// Implement only the named response operations used by api.js and offline-media.js.
let opening;
function database(){
  return opening??=new Promise((resolve,reject)=>{
    const req=indexedDB.open('acs-native-responses',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('responses');
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{
      const db=req.result;
      db.onversionchange=()=>{db.close();opening=null;};
      resolve(db);
    };
  }).catch(error=>{opening=null;throw error;});
}
async function run(mode,work){
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('responses',mode);
    const request=work(tx.objectStore('responses'));
    tx.oncomplete=()=>resolve(request.result);
    tx.onabort=()=>reject(tx.error??Error('Unable to store offline response.'));
  });
}
const range=name=>IDBKeyRange.bound([name],[name,[]]);
const generations=new Map();
export const nativeCache={
  async delete(name){
    generations.set(name,Symbol());
    await run('readwrite',store=>store.delete(range(name)));
  },
  async open(name){
    const generation=generations.get(name);
    const key=url=>[name,String(url)];
    return {
      async match(url){
        const row=await run('readonly',store=>store.get(key(url)));
        if(row&&generation===generations.get(name))return new Response(row.body,{headers:row.headers,status:row.status});
      },
      async put(url,response){
        const body=await response.arrayBuffer();
        if(generation!==generations.get(name))throw Error('Cache closed');
        const row={body,status:response.status,headers:[...response.headers],saved:Date.now()};
        await run('readwrite',store=>store.put(row,key(url)));
      },
      async keys(){
        const rows=[];
        await run('readonly',store=>{
          const cursor=store.openCursor(range(name));
          cursor.onsuccess=()=>{
            const entry=cursor.result;
            if(entry){rows.push([entry.key[1],entry.value.saved]);entry.continue();}
          };
          return cursor;
        });
        return rows.sort((a,b)=>a[1]-b[1]).map(([url])=>url);
      },
      delete:url=>run('readwrite',store=>store.delete(key(url)))
    };
  }
};
export const responseCache=globalThis.Capacitor?.getPlatform?.()==='ios'?nativeCache:globalThis.caches;
