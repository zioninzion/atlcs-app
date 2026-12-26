import {itemRoute,readingPlanDestination} from './item-links.js';

export function destination(value){
  let url;
  try{url=new URL(value);}catch{return null;}
  if(url.origin!=='https://atlcs.app'||url.username||url.password||url.search||
    !['/','/index.html'].includes(url.pathname)||url.hash.length>2048)return null;
  const hash=url.hash;
  if(/^#(?:home|media|bible|songs|more|events|announcements|glimmers|profile|notifications|library|downloads|signup)$/.test(hash))return hash;
  if(hash.startsWith('#bible/')&&readingPlanDestination(hash.slice(7)))return hash;
  return itemRoute(hash);
}

export async function bindLinks(cap){
  let received=false;
  const open=({url}={})=>{
    const route=destination(url);
    if(!route)return;
    received=true;
    if(location.hash!==route)location.hash=route;
  };
  await cap.addListener('App','appUrlOpen',open);
  const launch=await cap.nativePromise('App','getLaunchUrl',{});
  // A sign-in reload must not replay the URL that started the process.
  if(!received&&launch?.url&&performance.getEntriesByType('navigation')[0]?.type!=='reload')open(launch);
}
