// Block all application networking on the middle cold launch. The test
// reporter alone uses the original transport to notify the host runner.
const testTransport=window.fetch;
const disconnected=localStorage.sessionTest==='offline';
if(disconnected)Object.defineProperty(navigator,'onLine',{value:false,configurable:true});
window.fetch=async(input,options)=>{
  if(disconnected)throw TypeError('Fixture offline');
  if(String(input).startsWith('/api/songbase-library')){
    return Response.json({fullSnapshot:true,linked:true,data_updated_between:[null,new Date().toISOString()],
      songCount:1,songs:[{id:12345,title:'Fixture title',lang:'english',lyrics:'Offline fixture line'}],
      books:[],destroyed:{songs:[],books:[]}});
  }
  return testTransport(input,options);
};
// Injected only into the temporary simulator build.
async function exerciseSession() {
  const report = step => testTransport(REPORT_URL + '/' + step, {method:'POST'});
  const waitFor = async selector => {
    for (let i=0; i<200; i++) {
      const element = document.querySelector(selector);
      if (element) return element;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw Error('missing-control-'+selector.replace(/[^a-z0-9]/gi,''));
  };
  try {
    const state = localStorage.sessionTest;
    if(disconnected){
      await waitFor('#mobile-nav a');
      const {fetchJSON,translationProgress}=await import('./features/data.js');
      const {offlineSong,songCatalog,searchSongs}=await import('./features/offline-library.js');
      if((await fetchJSON('assets/rcv/books.json')).length!==66)throw Error('missing-index');
      for(const prefix of ['rcv','bible/kjv']){
        for(let n=0;n<66;n++){
          const data=await fetchJSON('assets/'+prefix+'/'+n+'.json');
          if(!data[0]?.length)throw Error('missing-book-'+n);
        }
      }
      if((await offlineSong('12345')).lyrics!=='Offline fixture line')throw Error('missing-lyrics');
      const {api}=await import('./api.js');
      if(!await api('media'))throw Error('no-offline-media');
      if(!searchSongs(await songCatalog(),'Offline fixture line').length)throw Error('missing-search');
      if(translationProgress('rcv')!==66||translationProgress('kjv')!==66)throw Error('download-status');
      document.querySelector('dialog[open] [value="done"]')?.click();
      location.hash='#bible';
      await waitFor('#view #verses [data-verse-number]');
      location.hash='#songs/12345';
      const line=await waitFor('#view [data-song] .song-line');
      if(!line.textContent.includes('Offline fixture line'))throw Error('rendered-song');
      location.hash='#home';
      localStorage.sessionTest='restart';
      await report('offline-complete');
      return;
    }
    const profile = await (await fetch('/api/profile',{cache:'no-store'})).json();
    const books = await fetch('/assets/rcv/books.json',{cache:'no-store'});
    if (state==='login'||state==='restart') {
      if (!books.ok || (await books.json())[0]?.[0]!=='Genesis') throw Error('protected-read-'+books.status);
    } else if (books.status!==401) throw Error('unexpected-access-'+books.status);
    if (!state) {
      if (profile.email) throw Error('unexpected-session');
      const form = await waitFor('.account-form');
      form.elements.email.value = TEST_EMAIL;
      form.elements.password.value = TEST_PASSWORD;
      localStorage.sessionTest='login';
      form.requestSubmit();
    } else if (state==='logout') {
      if (profile.email || localStorage.getItem('atlcs:offline-profile')) throw Error('session-remains');
      await waitFor('.account-form');
      const db=await new Promise(resolve=>{
        const req=indexedDB.open('acs-mobile-library-v1');
        req.onsuccess=()=>resolve(req.result);
      });
      const count=await new Promise(resolve=>{
        const req=db.transaction('files').objectStore('files').count();
        req.onsuccess=()=>resolve(req.result);
      });
      db.close();
      if(count)throw Error('library-not-cleared');
      await report('complete');
    } else {
      if (profile.email!==TEST_EMAIL) throw Error('session-lost-'+state);
      await waitFor('#mobile-nav a');
      if(!globalThis.acsNativePush)throw Error('no-native-push');
      const native=window.Capacitor;
      const launch=await native.nativePromise('App','getLaunchUrl',{});
      if(launch?.url&&!launch.url.startsWith('https://atlcs.app/'))throw Error('unexpected-launch');
      const check=await fetch(globalThis.acsResourceURL('/api/profile'));
      if((await check.json()).email!==TEST_EMAIL)throw Error('resource-cookie');
      const config=await native.nativePromise('ACSDevice','configuration',{});
      if(!['fcm','apns-dev'].includes(config.platform))throw Error('missing-platform');
      const permission=await native.nativePromise('PushNotifications','checkPermissions',{});
      if(!permission.receive)throw Error('no-permission-api');
      if(config.platform==='fcm'&&state==='login'){
        await native.nativePromise('ACSDevice','playback',{title:'ACS fixture',playing:true,position:1000,duration:90000,rate:1});
        await new Promise(resolve=>setTimeout(resolve,1000));
        await report('media-ready');
        await new Promise(resolve=>setTimeout(resolve,3000));
        await native.nativePromise('ACSDevice','playback',{});
      }
      if (state==='login') {
        const {api}=await import('./api.js');
        await api('media');
        const {downloadTranslation}=await import('./features/data.js');
        const {syncSongbase}=await import('./features/offline-library.js');
        if(!await syncSongbase({force:true}))throw Error('song-sync');
        await downloadTranslation('rcv',()=>{});
        await downloadTranslation('kjv',()=>{});
        localStorage.sessionTest='offline';
        await report('restart');
      } else {
        // A cold-start Android notification tap must reach the existing router.
        if(config.platform==='fcm')await waitFor('#view [data-more-links]');
        for (const [tab,content] of Object.entries({
          media:'.media-shortcuts', bible:'#verses', songs:'.song-filters', more:'[data-more-links]'
        })) {
          document.querySelector('dialog[open] [value="done"]')?.click();
          (await waitFor('#mobile-nav [data-tab='+tab+']')).click();
          await waitFor('#view '+content);
        }
        location.hash='#profile';
        const form=await waitFor('.account-out');
        localStorage.sessionTest='logout';
        form.requestSubmit();
      }
    }
  } catch (error) {
    await report('failed-'+encodeURIComponent(error.name+'-'+error.message.slice(0,100)));
  }
}
void exerciseSession();
