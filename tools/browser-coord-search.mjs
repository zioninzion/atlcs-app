// Planning search: the box is never replaced while typing (that resets the phone keyboard's capitals), and it has a clear button.
// Run: node tools/browser-coord-search.mjs [webkit|chrome] [screenshot folder]. Uses playwright-core from mobile/ (npm ci there first).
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
const shots=process.argv[3]??mkdtempSync(join(tmpdir(),'coord-search-'));mkdirSync(shots,{recursive:true});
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
  const folder=mkdtempSync(join(tmpdir(),'acs-coord-')),file=join(folder,'hub.sqlite'),port=await freePort(),base='http://127.0.0.1:'+port,errors=[];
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
    db.prepare("INSERT INTO staff_coord_years(id,name,start_date,end_date,revision,created_at) VALUES('year','2026–2027','2026-08-01','2027-07-31',0,?)").run(now);
    const add=(title,stage)=>db.prepare('INSERT INTO staff_coord_projects(id,year_id,title,stage,members_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(randomUUID(),'year',title,stage,title==='Fall retreat'?JSON.stringify([{id}]):'[]',now,now);
    add('Spring into Christ','ready');add('Fall retreat','planning');add('Welcome week','done');
    db.prepare("UPDATE staff_coord_projects SET start_date='2027-06-01',end_date='2027-06-07' WHERE title='Spring into Christ'").run();
    browser=await (engine==='webkit'?playwright.webkit.launch():playwright.chromium.launch({channel:'chrome'}));
    for(const width of [320,390,1200]){
      const context=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block',hasTouch:width<1000});
      await context.addInitScript(()=>{localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1');});
      await context.addCookies([{name:'acs_account',value:token,url:base}]);
      const page=await context.newPage();page.on('pageerror',e=>errors.push(String(e)));
      await page.goto(base+'/#team/coord');
      const box=page.locator('[data-act=search]'),clear=page.locator('.staff-coord-filters [data-search-clear]'),cards=page.locator('.staff-coord-card'),
        mine=page.locator('[data-act=mine]'),stage=page.locator('[data-act=stage]'),count=(want,label)=>until(()=>cards.count(),want,label);
      await box.waitFor();await count(3,'all projects');
      assert.equal(await clear.isVisible(),false,'no clear button on an empty box');
      assert.equal(await box.getAttribute('autocapitalize'),'none');
      assert.equal(await page.locator('.staff-coord-stage:has(svg)').count(),3,'every stage has an icon');
      const tones=await page.locator('.staff-coord-stage').evaluateAll(all=>all.map(e=>getComputedStyle(e).color));assert.equal(new Set(tones).size,3,'stages have their own colors');
      for(const colorScheme of ['light','dark']){
        await page.emulateMedia({colorScheme});await page.screenshot({path:join(shots,`list-${colorScheme}-${engine}-${width}.png`)});
      }
      await page.emulateMedia({colorScheme:'light'});
      const inline=async()=>{
        for(const line of await page.locator('.staff-content :is(h2,h3).coord-tone,[data-archived-projects]>summary').evaluateAll(all=>all.map(e=>{const r=e.querySelector('svg').getBoundingClientRect(),t=document.createRange();const w=[...e.childNodes].find(n=>n.nodeType===3&&n.data.trim());t.selectNodeContents(w);const x=t.getBoundingClientRect();return {text:e.textContent,icon:r.top+r.height/2,top:x.top,bottom:x.bottom};})))
          assert(line.icon>line.top&&line.icon<line.bottom,'heading icon sits beside its words: '+JSON.stringify(line));
      };
      await inline();
      const same=async label=>assert(await box.evaluate(b=>b===window.box&&document.activeElement===b),label);
      await box.click();await box.evaluate(b=>{window.box=b;window.blurs=0;b.addEventListener('blur',()=>window.blurs++);});
      await page.locator('[data-archived-projects] summary').evaluate(s=>{s.parentElement.open=true;});
      await box.pressSequentially('spring into');await count(1,'search');
      await same('typing keeps the same box focused');assert.equal(await page.evaluate(()=>window.blurs),0);
      assert.equal(await box.inputValue(),'spring into');
      assert(await page.locator('[data-archived-projects]').evaluate(d=>d.open),'typing leaves Archived projects open');
      await page.screenshot({path:join(shots,`coord-${engine}-${width}.png`)});
      const [a,b,c,x]=await Promise.all([box,mine,stage,clear].map(l=>l.boundingBox()));
      assert(x.x>=a.x&&x.x+x.width<=a.x+a.width+1&&x.y>=a.y-1&&x.y+x.height<=a.y+a.height+1,'clear button is inside the box');
      assert(Math.abs(b.y-c.y)<2,'My projects and Stage share a line');
      if(width<650)assert(a.width>width-50&&b.y>=a.y+a.height,'the box has its own line on phones');
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scroll');
      // A project someone else adds appears without replacing the box.
      if(width===390){add('Spring into Lent','planning');await count(2,'background refresh');await same('refresh keeps the box');db.exec("DELETE FROM staff_coord_projects WHERE title='Spring into Lent'");}
      await clear.click();await count(3,'cleared');await same('clearing keeps the box focused');
      assert.equal(await box.inputValue(),'');assert.equal(await clear.isVisible(),false);
      await mine.click();await count(1,'my projects');assert.equal(await mine.getAttribute('aria-pressed'),'true');
      await mine.click();await count(3,'everyone');
      await stage.selectOption('ready');await count(1,'stage');await page.screenshot({path:join(shots,`stage-${engine}-${width}.png`)});await box.fill('zzz');await page.getByText('No projects match these filters.').waitFor();
      await page.reload();await clear.waitFor();assert.equal(await box.inputValue(),'zzz');
      if(width!==320){
        await box.fill('');await stage.selectOption('');await page.getByRole('link',{name:'Fall retreat',exact:true}).click();
        await page.locator('[data-stage-choice=planning][aria-pressed=true] svg').waitFor();
        assert.equal(await page.locator('[data-stage-choice]:has(svg)').count(),5);
        await page.screenshot({path:join(shots,`project-${engine}-${width}.png`)});
      }
      if(width===390){
        add('Christmas party','planning');add('Bible study groups','underway');
        db.exec("UPDATE staff_coord_projects SET start_date='2026-09-01' WHERE title='Christmas party'");
        await page.route('**/api/staff/events/recent',r=>r.fulfill({json:{events:[{id:randomUUID(),title:'Upper Room',starts:now,location:'Room 210',reviewed:false}]}}));
        await page.goto(base+'/#team/coord');await page.reload();await count(5,'every group');await page.getByText('Events needing review').waitFor();await inline();
        const [heading,link]=await Promise.all(['h2','a.button'].map(s=>page.locator('.staff-coord-review '+s).boundingBox()));
        assert(link.x>=heading.x+heading.width&&link.y<heading.y+heading.height,'Team events stays beside its heading');
        const [mark,name]=await Promise.all(['svg','strong'].map(s=>page.locator('.staff-coord-review-event '+s).boundingBox()));
        assert(mark.x+mark.width<=name.x&&mark.y<name.y+name.height&&mark.y+mark.height>name.y,'event icon sits beside its name');
        for(const colorScheme of ['light','dark']){await page.emulateMedia({colorScheme});await page.setViewportSize({width,height:1300});await page.screenshot({path:join(shots,`groups-${colorScheme}-${engine}.png`)});}
        db.exec("DELETE FROM staff_coord_projects WHERE title IN ('Christmas party','Bible study groups')");
      }
      await context.close();
    }
    assert.deepEqual(errors.filter(e=>!e.includes('version.json')),[]);
  }finally{await browser?.close();db?.close();server.kill();rmSync(folder,{recursive:true,force:true});}
}
for(const engine of engines){await run(engine);console.log(engine,'Planning search passed');}
console.log('Screenshots:',shots);
