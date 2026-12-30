// Select all in a shared album: pages that have not loaded are loaded first, and on iPhone a large selection saves to Photos in groups.
// Run: node tools/browser-album-select-all.mjs [webkit|chrome] [screenshot folder]. Uses playwright-core from mobile/ (npm ci there first).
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
const shots=process.argv[3]??mkdtempSync(join(tmpdir(),'album-select-all-'));mkdirSync(shots,{recursive:true});
const iphone='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const picture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(read,want,label){
  let seen;
  for(const end=Date.now()+20000;Date.now()<end;await pause(60)){
    seen=await read().catch(e=>e.message);
    if(want instanceof RegExp?want.test(seen):seen===want)return;
  }
  assert.fail(label+': wanted '+want+', saw '+seen);
}
const freePort=()=>new Promise(resolve=>{const s=createServer().listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>resolve(port));});});

async function run(engine){
  const folder=mkdtempSync(join(tmpdir(),'acs-album-')),file=join(folder,'hub.sqlite'),port=await freePort(),base='http://127.0.0.1:'+port,errors=[];
  const server=spawn('node',['scripts/preview.mjs'],{cwd:root,env:{...process.env,ATLCS_PREVIEW_DB:file,ATLCS_PORT:String(port)},stdio:['ignore','ignore','inherit']});
  let browser;
  try{
    await until(async()=>(await fetch(base+'/version.json')).ok,true,'preview');
    const db=new DatabaseSync(file),now=Date.now(),album=randomUUID(),users={};
    for(const name of ['Grace Kim','Sam Lee']){
      const id=randomUUID(),token=randomBytes(32).toString('base64url');users[name]={id,token};
      db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,id+'@example.test','fixture','fixture');
      db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?)').run(id,name);
      db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(id,now);
      db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,now+3600000);
    }
    db.prepare("INSERT INTO shared_albums(id,title,description,audience,owner_id,created_at,updated_at) VALUES(?,'Fall retreat','','members',?,?,?)").run(album,users['Grace Kim'].id,now,now);
    db.prepare("INSERT INTO shared_album_members(album_id,user_id,role,added_at) VALUES(?,?,'viewer',?)").run(album,users['Sam Lee'].id,now);
    // 130 photos over a few days, and one video over the 400 MB share limit.
    for(let n=0;n<131;n++){
      const large=n===70;
      db.prepare('INSERT INTO shared_album_items(id,album_id,uploader_id,object_key,name,mime,size,created_at) VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),album,users['Grace Kim'].id,'album-'+randomUUID(),
        large?'long.mp4':'photo-'+String(n).padStart(3,'0')+'.png',large?'video/mp4':'image/png',large?500*1048576:picture.length,now-n*2000000);
    }
    // Someone with a long name is tagged, so the People menu shows beside Sort.
    const long=randomUUID();
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(long,long+'@example.test','fixture','fixture');
    db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?)').run(long,'Bartholomew Featherstonehaugh');
    db.prepare('INSERT INTO shared_album_tags(item_id,user_id,created_at) SELECT id,?,? FROM shared_album_items ORDER BY created_at DESC LIMIT 2').run(long,now);
    db.close();
    browser=await (engine==='webkit'?playwright.webkit.launch():playwright.chromium.launch({channel:'chrome'}));
    const open=async(name,width,phone)=>{
      const context=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block',...(phone?{userAgent:iphone,hasTouch:true}:{})});
      // The share sheet is replaced with a recorder; window.shareResult makes it close or fail.
      if(phone)await context.addInitScript(()=>{
        window.shared=[];
        Object.defineProperty(navigator,'canShare',{value:d=>Boolean(d?.files?.length)});
        Object.defineProperty(navigator,'share',{value:async d=>{if(window.shareResult)throw new DOMException('x',window.shareResult);window.shared.push(d.files.map(f=>f.name));}});
      });
      await context.addInitScript(()=>{localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1');});
      await context.addCookies([{name:'acs_account',value:users[name].token,url:base}]);
      const page=await context.newPage();page.on('pageerror',e=>errors.push(String(e)));
      await page.route(/\/api\/albums\/[^/]+\/items\/[^/?]+/,r=>r.request().method()==='GET'?r.fulfill({body:picture,contentType:'image/png'}):r.continue());
      await page.goto(base+'/#albums/'+album);await page.locator('.album-tile').first().waitFor({timeout:20000});
      const bar=page.locator('[data-selection]'),at=s=>bar.locator(s);
      return {page,context,select:page.locator('[data-select]'),every:at('[data-select-all]'),save:at('[data-save-selected]'),bar,
        count:want=>until(()=>at('[data-selected-count]').innerText(),want+' selected','count'),
        text:(locator,want)=>until(async()=>(await locator.innerText()).trim(),want,'text'),
        notice:want=>until(()=>page.locator('#notice').innerText(),want,'notice'),
        tiles:want=>until(()=>page.locator('.album-tile').count(),want,'tiles')};
    };
    for(const width of [320,390,1200]){
      const v=await open('Sam Lee',width,width<1000);
      assert((await v.select.locator('span').boundingBox()).width>20,'Select shows its name');
      await v.text(v.select,'Select');
      const line=async()=>{
        const [people,sort]=await Promise.all(['[data-person]','[data-sort]'].map(s=>v.page.locator(s).boundingBox()));
        assert(Math.abs(people.y-sort.y)<2&&people.x+people.width<=sort.x,'People and Sort share a line at '+width+': '+JSON.stringify([people,sort]));
        assert(sort.x+sort.width<=width,'Sort fits');
      };
      await line();
      await v.page.locator('[data-person]').selectOption({index:1});await v.tiles(2);await line();
      await v.page.screenshot({path:join(shots,`people-${engine}-${width}.png`)});
      await v.page.locator('[data-person]').selectOption('');await until(async()=>await v.page.locator('.album-tile').count()>2,true,'everyone');
      await v.page.screenshot({path:join(shots,`toolbar-${engine}-${width}.png`)});
      await v.select.click();await v.every.click();await v.count(131);await v.tiles(131);
      assert.equal(await v.page.locator('.album-tile[aria-selected=true]').count(),131);
      await v.text(v.every,'Clear all');
      await v.bar.scrollIntoViewIfNeeded();await v.page.screenshot({path:join(shots,`selected-${engine}-${width}.png`)});
      assert(await v.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scroll');
      await v.every.click();await v.count(0);await v.text(v.every,'Select all');
      await v.every.click();await v.count(131);
      await v.page.locator('.album-tile button').first().click();await v.count(130);await v.text(v.every,'Select all');
      await v.every.click();await v.count(131);
      if(width===390){
        await v.save.click();await v.notice(/3 groups/);
        await v.text(v.save,'Tap to save 50 to Photos (1 of 3)');
        await v.page.screenshot({path:join(shots,`group-${engine}.png`)});
        // Closing the share sheet keeps the group ready.
        await v.page.evaluate(()=>{window.shareResult='AbortError';});await v.save.click();await pause(150);
        await v.text(v.save,'Tap to save 50 to Photos (1 of 3)');await v.count(131);
        await v.page.evaluate(()=>{window.shareResult=null;});
        await v.save.click();await v.text(v.save,'Tap to save 50 to Photos (2 of 3)');await v.count(81);
        await v.save.click();await v.text(v.save,'Tap to save 30 to Photos (3 of 3)');
        await v.save.click();await v.text(v.save,'Save to Photos');await v.count(1);
        const shared=await v.page.evaluate(()=>window.shared),names=shared.flat();
        assert.deepEqual(shared.map(x=>x.length),[50,50,30]);assert.equal(new Set(names).size,130);assert(!names.includes('long.mp4'));
        await v.save.click();await v.notice(/Use Files instead/);
        // A failed download keeps the selection. Done stops the rest.
        await v.every.click();await v.count(131);await v.page.route(/\/items\/[^/?]+$/,r=>r.abort());
        await v.save.click();await v.notice(/could not be loaded/);await v.count(131);
        await v.select.click();await v.bar.waitFor({state:'hidden'});assert.equal(await v.page.locator('.album-tile[aria-selected=true]').count(),0);
      }
      await v.context.close();
    }
    // A page that fails to load selects nothing and says so; trying again works. A filter limits Select all.
    let v=await open('Sam Lee',390,true);await v.page.route(/offset=120/,r=>r.abort());
    await v.select.click();await v.every.click();await v.notice(/could not be loaded/);await v.count(0);
    await v.page.unroute(/offset=120/);await v.every.click();await v.count(131);
    await v.page.locator('[data-filter=video]').click();await v.tiles(1);await v.count(0);await v.every.click();await v.count(1);await v.context.close();
    // Removing from the first page does not make later pages skip anything.
    v=await open('Grace Kim',390,true);await v.select.click();
    for(let n=0;n<3;n++)await v.page.locator('.album-tile button').nth(n).click();
    await v.page.screenshot({path:join(shots,`manager-${engine}.png`)});
    await v.bar.locator('[data-remove-selected]').click();await v.page.locator('dialog[open]').last().getByRole('button',{name:'Move to Trash'}).click();
    await v.bar.waitFor({state:'hidden'});await v.select.click();await v.every.click();await v.count(128);await v.context.close();
    assert.deepEqual(errors.filter(e=>!e.includes('version.json')),[]);
  }finally{await browser?.close();server.kill();rmSync(folder,{recursive:true,force:true});}
}
for(const engine of engines){await run(engine);console.log(engine,'album select all passed');}
console.log('Screenshots:',shots);
