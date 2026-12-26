// Native releases come through the store. Never reload an active edit or download.
export function startAppUpdates(){}
export async function checkForUpdateWithStatus(report){
  const cap=globalThis.Capacitor;
  const store=cap?.getPlatform?.()==='ios'?'App Store':'Google Play';
  try{
    const info=await cap.nativePromise('App','getInfo',{});
    const response=await fetch('https://atlcs.app/native-releases.json',{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw Error();
    const build=(await response.json())[cap.getPlatform()];
    if(!Number.isSafeInteger(build)||build<=0)throw Error();
    report(Number(info.build)<build?'Update ACS in the '+store+'.':'ACS '+info.version+' is up to date.');
  }catch{report('Could not verify the latest ACS version. Check the '+store+' for updates.');}
}
export async function checkForUpdate(event,view){
  await checkForUpdateWithStatus(message=>{view.querySelector('[data-update-status]').textContent=message;});
}
