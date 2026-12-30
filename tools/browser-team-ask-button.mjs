// The Ask button stands out in the Team header, fits beside the other buttons and opens Ask, light and dark.
// Run: node tools/browser-team-ask-button.mjs [webkit|chrome] [screenshot folder]. Uses playwright-core from mobile/ (npm ci there first).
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
const shots=process.argv[3]??mkdtempSync(join(tmpdir(),'ask-button-'));mkdirSync(shots,{recursive:true});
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
  const folder=mkdtempSync(join(tmpdir(),'acs-ask-')),file=join(folder,'hub.sqlite'),port=await freePort(),base='http://127.0.0.1:'+port,errors=[];
  const server=spawn('node',['scripts/preview.mjs'],{cwd:root,env:{...process.env,ATLCS_PREVIEW_DB:file,ATLCS_PORT:String(port),ANTHROPIC_API_KEY:'fake',ACS_ASK_TEST_URL:'http://127.0.0.1:9'},stdio:['ignore','ignore','inherit']});
  let browser,db;
  try{
    await until(async()=>(await fetch(base+'/version.json')).ok,true,'preview');
    db=new DatabaseSync(file);
    const now=Date.now(),id=randomUUID(),token=randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,id+'@example.test','fixture','fixture');
    db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?)').run(id,'Grace Kim');
    db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(id,now);
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,now+3600000);
    db.prepare("INSERT INTO account_roles(user_id,role) VALUES(?,'staff')").run(id);
    browser=await (engine==='webkit'?playwright.webkit.launch():playwright.chromium.launch({channel:'chrome'}));
    for(const [width,theme] of [[320,'light'],[360,'light'],[375,'light'],[381,'light'],[390,'light'],[390,'dark'],[430,'light'],[768,'light'],[1200,'light']]){
      const context=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block',hasTouch:width<700,isMobile:width<700,colorScheme:theme,deviceScaleFactor:2});
      await context.addInitScript(()=>{localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1');});
      await context.addCookies([{name:'acs_account',value:token,url:base}]);
      const page=await context.newPage();page.on('pageerror',e=>errors.push(String(e)));
      await page.goto(base+'/#team/today');
      const button=page.getByRole('button',{name:'Ask',exact:true});await button.waitFor();
      await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
      const seen=await page.evaluate(()=>{
        const box=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};};
        const ask=document.querySelector('.header-ask');
        return {wide:document.documentElement.scrollWidth,label:ask.querySelector('span').offsetWidth>0,image:getComputedStyle(ask).backgroundImage,
          boxes:[...document.querySelectorAll('.mobile-brand>a,.header-actions>*')].filter(e=>e.offsetWidth).map(box),
          cut:[...document.querySelectorAll('.mobile-brand>a')].some(e=>e.offsetWidth&&e.scrollWidth>e.clientWidth+1)};
      });
      const at=width+' '+theme;
      assert.ok(seen.wide<=width,at+' scrolls sideways');
      assert.equal(seen.label,width>380,at+' label');assert.match(seen.image,/gradient/);assert.equal(seen.cut,false,at+' ACS name is cut');
      for(const [i,a] of seen.boxes.entries()){
        assert.ok(a.left>=0&&a.right<=width+.5,at+' off screen');
        for(const b of seen.boxes.slice(i+1))assert.ok(a.right<=b.left+.5||b.right<=a.left+.5,at+' overlap '+JSON.stringify([a,b]));
      }
      await page.screenshot({path:join(shots,`${engine}-${width}-${theme}.png`),clip:{x:0,y:0,width,height:Math.min(width,420)}});
      await button.click();await page.getByRole('dialog',{name:'Ask'}).waitFor();
      await context.close();
    }
    assert.deepEqual(errors.filter(e=>!e.includes('version.json')),[]);
  }finally{await browser?.close();db?.close();server.kill();rmSync(folder,{recursive:true,force:true});}
}
for(const engine of engines){await run(engine);console.log(engine,'Ask button passed');}
console.log('Screenshots:',shots);
