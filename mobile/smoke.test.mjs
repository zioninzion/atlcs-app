import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {chromium,webkit} from 'playwright-core';

test('protected content stays on the server',async()=>{
  assert.deepEqual(await readdir('dist/assets/rcv'),['word-counts.js']);
  assert.equal((await readdir('dist/assets')).some(name=>/^(bible|ebooks)$|\.json$/.test(name)),false);
});

const engine=process.env.ACS_WEBKIT?webkit:chromium;
for(const signedIn of [false,true])test(signedIn?'member navigation':'account entry',async t=>{
  const browser=await engine.launch(engine===chromium?{channel:'chrome'}:{});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const requests=[],errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
    const {origin,pathname}=new URL(route.request().url());
    if(origin==='https://atlcs.app'){
      requests.push(pathname);
      const profile=signedIn?{email:'test@example.invalid',storageId:'fixture',name:'Test'}:{};
      return route.fulfill({headers:{'Access-Control-Allow-Origin':'*'},json:pathname==='/api/profile'?profile:{}});
    }
    if(origin!=='https://localhost') return route.abort();
    const path='dist'+(pathname==='/'?'/index.html':pathname);
    try{await readFile(path);return route.fulfill({path});}
    catch{return route.fulfill({status:404});}
  });
  await page.goto('https://localhost/');
  await page.waitForSelector(signedIn?'#mobile-nav a':'.account-entry input',{timeout:5000}).catch(error=>{
    throw Error([error.message,...errors,requests.slice(0,8)].join(' '));
  });
  assert.ok(requests.includes('/api/profile'));
  if(signedIn)assert.ok(await page.locator('#mobile-nav a').count()>=5);
  await page.evaluate(()=>fetch('/assets/rcv/books.json'));
  assert.ok(requests.includes('/assets/rcv/books.json'));
  assert.deepEqual(errors,[]);
});

test('library separates accounts, denies stale writes and expires with the profile',async t=>{
  const browser=await engine.launch(engine===chromium?{channel:'chrome'}:{});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route('**/*',route=>route.request().url()==='https://localhost/library.js'
    ?route.fulfill({path:'dist/library.js'}):route.fulfill({contentType:'text/html',body:'<!doctype html>'}));
  await page.goto('https://localhost/');
  const results=await page.evaluate(async()=>{
    const {mobileLibrary:library}=await import('/library.js');
    function account(storageId,expires=Date.now()+60000){
      localStorage.setItem('atlcs:offline-profile',JSON.stringify({profile:{storageId},expires}));
      library.configure(storageId);
    }
    const denied=promise=>promise.then(()=>false,()=>true);
    account('first');
    const first=await library.open('songs');
    await first.put('catalog',Response.json({count:4}));
    account('second');
    const second=await library.open('songs');
    const isolated=!(await second.match('catalog'));
    const stale=await denied(first.put('catalog',Response.json({count:1})));
    await second.put('catalog',Response.json({count:7}));
    await library.clear('first');
    const retained=(await (await second.match('catalog')).json()).count;
    account('second',Date.now()-1);
    const expired=await denied(second.match('catalog'));
    account('first');
    const purged=!(await first.match('catalog'));
    return {isolated,stale,retained,expired,purged};
  });
  assert.deepEqual(results,{isolated:true,stale:true,retained:7,expired:true,purged:true});
});

for(const platform of ['apns-dev','fcm'])test(platform+' permission, rotation, same-account taps and unsubscribe',async t=>{
  const browser=await engine.launch(engine===chromium?{channel:'chrome'}:{});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route('**/*',route=>route.request().url()==='https://localhost/native-push.js'
    ?route.fulfill({path:'dist/native-push.js'}):route.fulfill({contentType:'text/html',body:'<!doctype html><section><p></p><button id="enable"></button><button id="disable"></button><small class="section-note"></small></section>'}));
  await page.goto('https://localhost/');
  const results=await page.evaluate(async platform=>{
    const {createPush}=await import('/native-push.js');
    const events={},calls=[],tokens=[],routes=[],read=[],native={
      getPlatform:()=>platform==='fcm'?'android':'ios',
      addListener(_,name,handler){events[name]=handler;},
      async nativePromise(_,method){
        calls.push(method);
        if(method==='configuration')return {platform};
        if(method==='checkPermissions')return {receive:'prompt'};
        if(method==='requestPermissions')return {receive:'granted'};
        if(method==='register')events.registration({value:'initial'});
      }
    };
    const api=async(path,init)=>{
      if(!init)return {platforms:[platform],enabled:false};
      const body=JSON.parse(init.body);
      if(path==='inbox/status')read.push(...body.ids);
      else tokens.push(init.method==='DELETE'?'removed':body.token);
    };
    const push=createPush(native,'account-a',api);
    const controls={status:document.querySelector('p'),enable:document.querySelector('#enable'),disable:document.querySelector('#disable')};
    window.addEventListener('acs-native-open',event=>routes.push(event.detail));
    push.start();push.settings(controls);
    const tick=()=>new Promise(resolve=>setTimeout(resolve,10));
    await tick();
    const prompted=calls.includes('requestPermissions');
    controls.enable.click();await tick();
    events.registration({value:'new-token'});await tick();
    const tap=(account,path)=>events.pushNotificationActionPerformed({actionId:'tap',notification:{data:{account,path,inboxId:'inbox:1'}}});
    tap('account-b','#messages');
    tap('account-a','#bible/plan/today/2026-12-24');
    tap('account-a','#bible/plan/today/2026-12-24');
    tap('account-a','https://example.invalid');
    controls.disable.click();await tick();
    events.registration({value:'too-late'});await tick();
    return {prompted,tokens,read,routes,channel:calls.includes('createChannel'),off:controls.disable.hidden};
  },platform);
  assert.deepEqual(results,{prompted:false,tokens:['initial','new-token','removed'],read:['inbox:1','inbox:1'],
    routes:['#bible/plan/today/2026-12-24','#notifications'],channel:platform==='fcm',off:true});
});
