// Photos and videos removed from a shared album: Undo, the Trash page, Restore, Restore all and Delete forever.
// Run: node tools/browser-album-photo-trash.mjs [webkit|chrome] [screenshot folder]. Uses playwright-core from mobile/ (npm ci there first).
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
const shots=process.argv[3]??mkdtempSync(join(tmpdir(),'album-photo-trash-'));mkdirSync(shots,{recursive:true});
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
      const v=await open('Grace Kim',width,false),{page}=v,dialog=()=>page.locator('dialog[open]').last(),press=(where,name)=>where.getByRole('button',{name,exact:true}).click();
      const fits=async label=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label+' no sideways scroll');
      // Two photos go to Trash with Select; Undo puts them back.
      const pick=async()=>{await v.select.click();for(let n=0;n<2;n++)await page.locator('.album-tile button').nth(n).click();
        await v.bar.locator('[data-remove-selected]').click();await dialog().getByText('They move to Trash').waitFor();await press(dialog(),'Move to Trash');await v.notice(/^2 items moved to Trash/);};
      const first=await page.locator('.album-tile').first().getAttribute('data-item');
      await pick();await until(()=>page.locator('.album-tile[data-item="'+first+'"]').count(),0,'gone from the grid');await press(page.locator('#notice'),'Undo');await v.notice('2 items restored.');
      await until(()=>page.locator('.album-tile').first().getAttribute('data-item'),first,'restored to its place');
      // One removed in the viewer shows its notice there; Undo brings it back too.
      await page.locator('.album-tile button').first().click();
      const viewer=page.locator('dialog.album-viewer'),said=viewer.locator('>.notice');await viewer.waitFor();
      const remove=async()=>{await viewer.locator('[data-remove]').click();await dialog().getByText('It moves to Trash').waitFor();await press(dialog(),'Move to Trash');
        await until(()=>said.innerText(),/^1 item moved to Trash/,'viewer notice');};
      await remove();await page.screenshot({path:join(shots,`viewer-${engine}-${width}.png`)});
      await press(said,'Undo');await until(()=>said.innerText(),'1 item restored.','restored in the viewer');
      await until(()=>page.locator('.album-tile[data-item="'+first+'"]').count(),1,'back in the grid');
      // Closing the viewer keeps the notice and its Undo.
      await remove();await press(viewer,'Close');await viewer.waitFor({state:'detached'});
      await press(page.locator('#notice'),'Undo');await v.notice('1 item restored.');
      await page.goto(base+'/#albums/'+album);await page.reload();await page.locator('.album-tile').first().waitFor();
      // The Trash page: restore one, then delete the other forever.
      await pick();await page.goto(base+'/#albums');await page.getByRole('link',{name:'Trash (2)'}).click();
      const rows=page.locator('.album-trash-row[data-item]');await until(()=>rows.count(),2,'rows');
      await rows.first().getByText('30 days left').waitFor();await fits('trash');
      await page.screenshot({path:join(shots,`trash-${engine}-${width}.png`)});
      const [image,text]=await Promise.all(['.album-trash-thumb','strong'].map(s=>rows.first().locator(s).boundingBox()));
      assert(text.x>=image.x+image.width,'the name sits beside the picture');
      // Undo pressed on this page empties it too.
      await press(page.locator('#notice'),'Undo');await page.getByText('Trash is empty.').waitFor();
      await page.goto(base+'/#albums/'+album);await page.locator('.album-tile').first().waitFor();await pick();
      await page.goto(base+'/#albums/trash');await until(()=>rows.count(),2,'rows again');
      await press(rows.first(),'Restore');await until(()=>rows.count(),1,'one restored');
      await press(rows.first(),'Delete forever');await dialog().getByText('This cannot be undone').waitFor();await press(dialog(),'Delete forever');
      await page.getByText('Trash is empty.').waitFor();
      // Restore all brings back a whole group.
      await page.goto(base+'/#albums/'+album);await page.locator('.album-tile').first().waitFor();await pick();
      await page.goto(base+'/#albums/trash');await press(page.locator('.album-trash-head'),'Restore all');await page.getByText('Trash is empty.').waitFor();
      await v.context.close();
    }
    // A viewer has no Trash button.
    const sam=await open('Sam Lee',390,false);await sam.page.goto(base+'/#albums');await sam.page.locator('.album-card').waitFor();
    assert.equal(await sam.page.locator('a[href="#albums/trash"]').count(),0);await sam.context.close();
    assert.deepEqual(errors.filter(e=>!e.includes('version.json')),[]);
  }finally{await browser?.close();server.kill();rmSync(folder,{recursive:true,force:true});}
}
for(const engine of engines){await run(engine);console.log(engine,'album photo trash passed');}
console.log('Screenshots:',shots);
