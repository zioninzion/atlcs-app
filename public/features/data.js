import {requestJSON,whileHolding} from '../api.js';
import {bibleBookPath,bibleTranslations} from '../bible-translations.js';

const translationCache='atlcs-bible-versions-v1';
const inFlight=new Map();

async function loadTranslationBook(code,book,requireCurrent){
  const {default:revisions}=await import('../bible-book-revisions.js');
  const revision=revisions[code]?.[book];
  if(!revision)throw new Error('Unknown Bible book.');
  const path='/'+bibleBookPath(code,book);
  const cache=await (globalThis.acsMobileLibrary??globalThis.caches)?.open(translationCache).catch(()=>null);
  const saved=await cache?.match(path).catch(()=>null);
  if(saved?.headers.get('X-ACS-Book-Revision')===revision)return saved.json();
  try{
    if(navigator.onLine===false)throw new Error('Connect to download this book.');
    const response=await fetch(path+'?revision='+revision,{cache:'no-cache',signal:AbortSignal.timeout(15000)});
    if(response.status===401||response.status===403)throw Object.assign(Error('Sign in to download this book.'),{status:response.status});
    if(!response.ok)throw new Error('This book could not be downloaded.');
    const bytes=await response.arrayBuffer();
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    const actual=Array.from(digest.slice(0,8),byte=>byte.toString(16).padStart(2,'0')).join('');
    if(actual!==revision)throw new Error('This translation has changed. Check for an app update.');
    const data=JSON.parse(new TextDecoder().decode(bytes));
    if(cache){
      const write=cache.put(path,new Response(bytes,{headers:{'Content-Type':'application/json','X-ACS-Book-Revision':revision}}));
      if(requireCurrent)await write;
      else await write.catch(()=>{});
    }else if(requireCurrent)throw new Error('Offline storage is unavailable.');
    return data;
  }catch(error){
    if(saved&&!requireCurrent&&!error.status)return saved.json();
    throw error;
  }
}

function translationBook(code,book,requireCurrent=false){
  const key=code+'/'+book+'/'+requireCurrent;
  if(!inFlight.has(key))inFlight.set(key,loadTranslationBook(code,book,requireCurrent).finally(()=>inFlight.delete(key)));
  return inFlight.get(key);
}

const downloads=new Map();
const counts=new Map();
export const translationProgress=code=>counts.get(code);
function updateCount(code,count){
  counts.set(code,count);
  globalThis.window?.dispatchEvent(new Event('acs-translation-progress'));
}

export async function downloadTranslation(code,progress,{quiet=false}={}){
  const mobile=globalThis.acsMobileLibrary;
  if((code==='rcv'&&!mobile)||!Object.hasOwn(bibleTranslations,code))return;
  const active=downloads.get(code);
  if(active){
    active.listeners.add(progress);
    return whileHolding('Bible translation download',()=>active.promise,{quiet});
  }
  const state={listeners:new Set([progress])};
  downloads.set(code,state);
  state.promise=whileHolding('Bible translation download',async()=>{
    let done=0;
    let pending=Array.from({length:66},(_,index)=>index);
    if(mobile){
      await translationBook('rcv','books',true);
      const saved=await mobile.bookRevisions();
      const {default:revisions}=await import('../bible-book-revisions.js');
      pending=pending.filter(n=>saved.get('/'+bibleBookPath(code,n))!==revisions[code][n]);
      done=66-pending.length;
      updateCount(code,done);
    }
    for(let start=0;start<pending.length;start+=3){
      await Promise.all(pending.slice(start,start+3).map(async book=>{
        await translationBook(code,book,true);
        done++;
        if(mobile)updateCount(code,done);
        for(const listener of state.listeners)listener(done);
      }));
    }
  },{quiet});
  try{await state.promise;}finally{downloads.delete(code);}
}

export async function startBibleDownloads(){
  const mobile=globalThis.acsMobileLibrary;
  if(!mobile)return;
  try{
    const saved=await mobile.bookRevisions();
    const {default:revisions}=await import('../bible-book-revisions.js');
    if(saved.get('/assets/rcv/books.json')===revisions.rcv.books){
      for(const code of Object.keys(bibleTranslations)){
        if(downloads.has(code))continue;
        let count=0;
        for(let n=0;n<66;n++){
          if(saved.get('/'+bibleBookPath(code,n))===revisions[code][n])count++;
        }
        if(count)updateCount(code,count);
      }
    }
  }catch{/* A manual download can retry if device storage is unavailable. */}
  const resume=()=>{
    if(navigator.onLine!==false&&translationProgress('rcv')!==66)
      void downloadTranslation('rcv',()=>{},{quiet:true}).catch(()=>{});
  };
  resume();
  window.addEventListener('online',resume);
}

async function cachedBible(url){
  try{
    const script=navigator.serviceWorker?.controller?.scriptURL;
    const version=script&&new URL(script).searchParams.get('v');
    let response=version&&await caches.match(url,{cacheName:'atlcs-static-'+version});
    response||=await caches.match(url);
    return response?.ok?await response.json():null;
  }catch{return null;}
}

export async function fetchJSON(url) {
  const alternate=/^\/?assets\/bible\/([a-z]+)\/(\d{1,2})\.json$/.exec(url);
  if(alternate)return translationBook(alternate[1],Number(alternate[2]));
  const bible=/^\/?assets\/rcv\/(?:books|[0-9]{1,2})\.json$/.test(url);
  if(bible&&globalThis.acsMobileLibrary)return translationBook('rcv',url.split('/').pop().slice(0,-5));
  if(bible&&globalThis.navigator?.onLine===false){
    const saved=await cachedBible(url);
    if(saved)return saved;
  }
  try{return await requestJSON(url);}
  catch(error){
    if(bible){
      const saved=await cachedBible(url);
      if(saved)return saved;
    }
    throw error;
  }
}
