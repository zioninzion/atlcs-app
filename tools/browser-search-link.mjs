// #search/<words> links: a fresh launch and an open app both show the search, first result focused, and Back does not search again.
// Run: node tools/browser-search-link.mjs [webkit|chrome] [screenshot folder]. Uses playwright-core from mobile/ (npm ci there first).
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const playwright=createRequire(join(root,'mobile/package.json'))('playwright-core');
const engines=process.argv[2]?[process.argv[2]]:['webkit','chrome'];
const shots=process.argv[3]??mkdtempSync(join(tmpdir(),'search-link-'));mkdirSync(shots,{recursive:true});
const freePort=()=>new Promise(resolve=>{const s=createServer().listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>resolve(port));});});

async function run(engine){
  const folder=mkdtempSync(join(tmpdir(),'acs-search-link-')),file=join(folder,'hub.sqlite'),port=await freePort(),base='http://127.0.0.1:'+port,errors=[];
  const server=spawn('node',['scripts/preview.mjs'],{cwd:root,env:{...process.env,ATLCS_PREVIEW_DB:file,ATLCS_PORT:String(port)},stdio:['ignore','ignore','inherit']});
  let browser,db;
  try{
    for(const end=Date.now()+20000;;await new Promise(r=>setTimeout(r,100))){
      if(await fetch(base+'/version.json').then(r=>r.ok,()=>false))break;
      assert(Date.now()<end,'preview did not start');
    }
    db=new DatabaseSync(file);
    const now=Date.now(),id=randomUUID(),token=randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,id+'@example.test','fixture','fixture');
    db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?)').run(id,'Grace Kim');
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,now+3600000);
    browser=await (engine==='webkit'?playwright.webkit.launch():playwright.chromium.launch({channel:'chrome'}));
    for(const width of [390,1200]){
      const context=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block'});
      await context.addInitScript(()=>{localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1');});
      await context.addCookies([{name:'acs_account',value:token,url:base}]);
      const page=await context.newPage();page.on('pageerror',e=>errors.push(String(e)));
      const dialog=page.locator('#search-dialog'),input=page.locator('#hub-search'),hash=()=>page.evaluate(()=>location.hash);
      const focused=want=>page.waitForFunction(want=>document.activeElement?.matches('#hub-results a')&&document.activeElement.getAttribute('href').includes(want),want,{timeout:30000});
      // Fresh launch.
      await page.goto(base+'/#search/john%203%3A12');
      await dialog.waitFor();assert.equal(await input.inputValue(),'john 3:12');
      assert(await dialog.locator('[data-search-clear]').isVisible(),'the words can be cleared');
      await focused('/42/3/12');
      assert.equal(await hash(),'#home');
      await page.screenshot({path:join(shots,`search-${engine}-${width}.png`)});
      await page.keyboard.press('Enter');
      await page.waitForFunction(()=>location.hash.startsWith('#bible/')&&!document.querySelector('#search-dialog').open);
      // The app is already open, on another page.
      const passage=await hash();
      await page.evaluate(()=>{location.hash='#search/'+encodeURIComponent('Jesus wept');});
      await dialog.waitFor();assert.equal(await input.inputValue(),'Jesus wept');
      await focused('/42/11/35');
      assert.equal(await hash(),passage,'the page underneath stays');
      // A second link while search is already open replaces the words.
      await page.evaluate(()=>{location.hash='#search/'+encodeURIComponent('rom 8:28');});
      await focused('/44/8/28');assert.equal(await input.inputValue(),'rom 8:28');
      await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
      await page.goBack();await page.waitForTimeout(300);
      assert.equal(await dialog.isVisible(),false,'Back does not search again');
      await context.close();
    }
    assert.deepEqual(errors.filter(e=>!e.includes('version.json')),[]);
  }finally{await browser?.close();db?.close();server.kill();rmSync(folder,{recursive:true,force:true});}
}
for(const engine of engines){await run(engine);console.log(engine,'search links passed');}
console.log('Screenshots:',shots);
