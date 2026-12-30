// The Admin guide button sits at the right of the Admin Panel title, on the same line, and opens the guide.
// Run: node tools/browser-admin-head.mjs [webkit|chrome] [screenshot folder]. Uses playwright-core from mobile/ (npm ci there first).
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
const shots=process.argv[3]??mkdtempSync(join(tmpdir(),'admin-head-'));mkdirSync(shots,{recursive:true});
const freePort=()=>new Promise(resolve=>{const s=createServer().listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>resolve(port));});});
async function until(read,want,label){
  let seen;
  for(const end=Date.now()+20000;Date.now()<end;await new Promise(r=>setTimeout(r,60))){
    seen=await read().catch(e=>e.message);
    if(seen===want)return;
  }
  assert.fail(label+': wanted '+want+', saw '+seen);
}

async function run(engine){
  const folder=mkdtempSync(join(tmpdir(),'acs-admin-head-')),file=join(folder,'hub.sqlite'),port=await freePort(),base='http://127.0.0.1:'+port,errors=[];
  const server=spawn('node',['scripts/preview.mjs'],{cwd:root,env:{...process.env,ATLCS_PREVIEW_DB:file,ATLCS_PORT:String(port)},stdio:['ignore','ignore','inherit']});
  let browser,db;
  try{
    await until(async()=>(await fetch(base+'/version.json')).ok,true,'preview');
    db=new DatabaseSync(file);
    const now=Date.now(),id=randomUUID(),token=randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,id+'@example.test','fixture','fixture');
    db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?)').run(id,'Grace Kim');
    db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(id,now);
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,now+3600000);
    db.prepare('INSERT INTO media_admins(user_id) VALUES(?)').run(id);
    browser=await (engine==='webkit'?playwright.webkit.launch():playwright.chromium.launch({channel:'chrome'}));
    for(const width of [320,360,375,390,430,768,1200]){
      const context=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block',hasTouch:width<700,isMobile:width<700,deviceScaleFactor:2});
      await context.addInitScript(()=>{localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1');});
      await context.addCookies([{name:'acs_account',value:token,url:base}]);
      const page=await context.newPage();page.on('pageerror',e=>errors.push(String(e)));
      await page.goto(base+'/#admin');
      const guide=page.getByRole('button',{name:'Admin guide',exact:true});await guide.waitFor();
      const seen=await page.evaluate(()=>{
        const box=e=>e.getBoundingClientRect(),head=box(document.querySelector('.admin-page-head')),title=box(document.querySelector('.admin-page-head h1')),guide=box(document.querySelector('[data-open-admin-guide]'));
        const text=document.createRange();text.selectNodeContents(document.querySelector('.admin-page-head h1'));
        return {wide:document.documentElement.scrollWidth,lines:text.getClientRects().length,middle:Math.abs((title.top+title.bottom)/2-(guide.top+guide.bottom)/2),
          gap:guide.left-text.getBoundingClientRect().right,edge:Math.abs(head.right-guide.right)};
      });
      assert.ok(seen.wide<=width,width+' scrolls sideways');assert.equal(seen.lines,1,width+' title wraps');
      assert.ok(seen.middle<4&&seen.gap>=4&&seen.edge<1,width+' '+JSON.stringify(seen));
      await page.screenshot({path:join(shots,`${engine}-${width}.png`),clip:{x:0,y:0,width,height:Math.min(width,420)}});
      await guide.click();await page.locator('#app-tour').getByRole('heading',{name:'Welcome to the Admin Panel'}).waitFor();
      await context.close();
    }
    assert.deepEqual(errors.filter(e=>!e.includes('version.json')),[]);
  }finally{await browser?.close();db?.close();server.kill();rmSync(folder,{recursive:true,force:true});}
}
for(const engine of engines){await run(engine);console.log(engine,'Admin Panel title passed');}
console.log('Screenshots:',shots);
