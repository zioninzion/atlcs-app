import {androidPlayback} from './playback.js';
import {bindResources} from './resources.js';
import {bindLinks} from './links.js';
import {createPush} from './native-push.js';
import {mobileLibrary} from './library.js';
globalThis.acsMobileLibrary=mobileLibrary;
// Keep imports and static images local. CapacitorHttp handles remote fetches
// through the platform network stack, including the server's session cookies.
const platformFetch=window.fetch.bind(window);
window.fetch=(input,options)=>{
  const url=new URL(input instanceof Request?input.url:input,location.href);
  if(url.protocol===location.protocol && url.host===location.host &&
    /^\/(api\/|assets\/(bible\/|rcv\/.*\.json$|ebooks\/|[^/]+\.json$))/.test(url.pathname)){
    const remote='https://atlcs.app'+url.pathname+url.search;
    input=input instanceof Request?new Request(remote,input):remote;
  }
  return platformFetch(input,options);
};

const startup=document.querySelector('[data-startup-status]');
try{
  if(window.Capacitor?.nativePromise)await bindLinks(window.Capacitor).catch(()=>console.warn('App links unavailable'));
  const {accountEntry}=await import('./features/account-entry.js');
  const cap=window.Capacitor;
  if(cap?.nativePromise){
    bindResources('https://atlcs.app');
    if(cap.getPlatform()==='android')globalThis.acsPlayback=androidPlayback(cap);
    const {deviceAccountId}=await import('./ui.js');
    const {api}=await import('./api.js');
    globalThis.acsNativePush=createPush(cap,deviceAccountId,api);
  }
  if(accountEntry()){
    await import('./app.js');
    const {startBibleDownloads}=await import('./features/data.js');
    startBibleDownloads();
  }
  startup.remove();
  globalThis.acsNativePush?.start();
}catch(error){
  console.error('ACS startup failed',error.name);
  startup.querySelector('[role=status]').textContent='ACS could not open. Check your connection and try again.';
  const retry=startup.querySelector('button');
  retry.hidden=false;
  retry.onclick=()=>location.reload();
}
