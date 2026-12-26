// WebKit's capacitor: origin cannot use HTTP Cache Storage. Keep the same
// Response interface on both platforms, with atomic writes in IndexedDB.
let opening,owner;
const databaseName='acs-mobile-library-v1';
function database(){
  return opening??=new Promise((resolve,reject)=>{
    const request=indexedDB.open(databaseName,1);
    request.onupgradeneeded=()=>request.result.createObjectStore('files');
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const db=request.result;
      db.onversionchange=()=>{db.close();opening=null;};
      resolve(db);
    };
  }).catch(error=>{opening=null;throw error;});
}
function authorized(account){
  const saved=JSON.parse(localStorage.getItem('atlcs:offline-profile'));
  if(!account||account!==owner||saved?.profile?.storageId!==account||!(saved.expires>Date.now()))
    throw Error('Sign in to use your offline library.');
}
async function transact(account,mode,operation){
  const db=await database();
  if(account)authorized(account);
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('files',mode);
    const request=operation(tx.objectStore('files'));
    tx.oncomplete=()=>resolve(request.result);
    tx.onabort=()=>reject(tx.error||Error('Unable to save the offline library.'));
  });
}
export const mobileLibrary={
  configure(account){
    owner=account;
    if(account)navigator.storage?.persist?.().catch(()=>{});
  },
  async clear(account){
    if(account===owner)owner=null;
    await transact(null,'readwrite',store=>store.delete(IDBKeyRange.bound([account],[account,[]])));
  },
  async bookRevisions(){
    const account=owner;
    authorized(account);
    const entries=await transact(account,'readonly',store=>store.getAll(
      IDBKeyRange.bound([account,'revisions'],[account,'revisions',[]])
    ));
    return new Map(entries);
  },
  async open(name){
    const account=owner;
    authorized(account);
    return {
      async match(path){
        const file=await transact(account,'readonly',store=>store.get([account,name,path]));
        authorized(account);
        return file?new Response(file.bytes,{headers:file.headers}):undefined;
      },
      async put(path,response){
        const bytes=await response.arrayBuffer();
        const headers=[...response.headers];
        const revision=response.headers.get('X-ACS-Book-Revision');
        await transact(account,'readwrite',store=>{
          // Status and contents must commit together, including on quota failure.
          if(revision)store.put([path,revision],[account,'revisions',path]);
          return store.put({bytes,headers},[account,name,path]);
        });
      }
    };
  }
};
