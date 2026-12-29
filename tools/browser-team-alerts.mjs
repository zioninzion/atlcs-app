// A Team alert in the notifications list opens the page it is about.
// Run: node tools/browser-team-alerts.mjs [webkit|chrome] [screenshot folder]. Uses playwright-core from mobile/ (npm ci there first).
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
const shots=process.argv[3]??mkdtempSync(join(tmpdir(),'team-alerts-'));mkdirSync(shots,{recursive:true});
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
  const folder=mkdtempSync(join(tmpdir(),'acs-alerts-')),file=join(folder,'hub.sqlite'),port=await freePort(),base='http://127.0.0.1:'+port,errors=[];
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
    db.prepare("INSERT INTO account_roles(user_id,role) VALUES(?,'staff')").run(id);
    // A 30-week term that began 20 weeks ago, so week 20 is not the week that opens by default.
    const start=new Date(now-20*7*86400000);start.setUTCDate(start.getUTCDate()-start.getUTCDay());
    db.exec('UPDATE staff_terms SET active=0');
    db.prepare("INSERT INTO staff_terms(id,name,start_date,weeks,active,revision,updated_at,updated_by) VALUES(?,'Fall',?,30,1,0,?,?)").run(randomUUID(),start.toISOString().slice(0,10),now,id);
    const alert=(title,path)=>db.prepare('INSERT INTO notification_inbox(id,user_id,title,body,path,created) VALUES(?,?,?,?,?,?)').run('fixture:'+randomUUID(),id,title,'Test',path,now);
    alert('Timesheet due soon','#team/sheet/week/20');alert('Appointment picked up','#team/today');
    browser=await (engine==='webkit'?playwright.webkit.launch():playwright.chromium.launch({channel:'chrome'}));
    const context=await browser.newContext({viewport:{width:390,height:850},serviceWorkers:'block',hasTouch:true});
    await context.addInitScript(()=>{localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1');});
    await context.addCookies([{name:'acs_account',value:token,url:base}]);
    const page=await context.newPage();page.on('pageerror',e=>errors.push(String(e)));
    for(const [title,hash] of [['Timesheet due soon','#team/sheet/week/20'],['Appointment picked up','#team/today']]){
      await page.goto(base+'/#notifications');
      await page.locator('[data-open-notice]',{hasText:title}).tap();
      await until(()=>page.evaluate(()=>location.hash),hash,title);
      await page.locator('.staff-content').first().waitFor();
      if(title.startsWith('Timesheet')){
        await page.locator('[data-act=count-week][data-week="20"]').waitFor({state:'attached',timeout:15000});
        await page.locator('.staff-grid-overflow').first().waitFor({timeout:15000});
        await page.screenshot({path:join(shots,`timesheet-${engine}.png`)});
      }
    }
    await context.close();
    assert.deepEqual(errors.filter(e=>!e.includes('version.json')),[]);
  }finally{await browser?.close();db?.close();server.kill();rmSync(folder,{recursive:true,force:true});}
}
for(const engine of engines){await run(engine);console.log(engine,'Team alerts passed');}
console.log('Screenshots:',shots);
