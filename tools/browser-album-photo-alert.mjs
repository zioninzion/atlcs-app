// A new-photo alert opens the photo itself, with the album around it to swipe through.
// Run: node tools/browser-album-photo-alert.mjs [webkit|chrome] [screenshot folder]. Uses playwright-core from mobile/ (npm ci there first).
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
const shots=process.argv[3]??mkdtempSync(join(tmpdir(),'album-photo-alert-'));mkdirSync(shots,{recursive:true});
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
    const ids=[];
    for(let n=0;n<131;n++){
      const large=n===70;
      db.prepare('INSERT INTO shared_album_items(id,album_id,uploader_id,object_key,name,mime,size,created_at) VALUES(?,?,?,?,?,?,?,?)').run(ids[n]=randomUUID(),album,users['Grace Kim'].id,'album-'+randomUUID(),
        large?'long.mp4':'photo-'+String(n).padStart(3,'0')+'.png',large?'video/mp4':'image/png',large?500*1048576:picture.length,now-n*2000000);
    }
    const alert=(name,title,item)=>db.prepare('INSERT INTO notification_inbox(id,user_id,title,body,path,created) VALUES(?,?,?,?,?,?)')
      .run('fixture:'+randomUUID(),users[name].id,title,'New photos in the shared album.','#albums/'+album+'/'+item,now);
    for(const name of ['Grace Kim','Sam Lee']){alert(name,'Near photo',ids[3]);alert(name,'Far photo',ids[100]);alert(name,'Gone photo',randomUUID());}
    browser=await (engine==='webkit'?playwright.webkit.launch():playwright.chromium.launch({channel:'chrome'}));
    for(const [name,width] of [['Sam Lee',390],['Grace Kim',1200]]){
      const context=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block'});
      await context.addInitScript(()=>{localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1');});
      await context.addCookies([{name:'acs_account',value:users[name].token,url:base}]);
      const page=await context.newPage();page.on('pageerror',e=>errors.push(String(e)));
      await page.route(/\/api\/albums\/[^/]+\/items\/[^/?]+(?:\?(?!info).*)?$/,r=>r.request().method()==='GET'?r.fulfill({body:picture,contentType:'image/png'}):r.continue());
      const viewer=page.locator('dialog.album-viewer'),title=viewer.locator('[data-title]'),place=viewer.locator('[data-position]'),hash=()=>page.evaluate(()=>location.hash);
      const tap=async text=>{await page.goto(base+'/#notifications');await page.locator('[data-open-notice]',{hasText:text}).click();};
      await tap('Near photo');
      await until(()=>title.innerText(),'photo-003.png','near photo');await until(()=>place.innerText(),/^4 of 60\+$/,'near place');
      await viewer.locator('[data-close]').click();await until(()=>viewer.count(),0,'closed');
      assert.equal(await hash(),'#albums/'+album,'closing the photo leaves the album');
      // On the second page: later pages are held back, and the photo is already showing.
      let release;const held=new Promise(r=>release=r);
      await page.route(/offset=60/,async r=>{await held;await r.continue();});
      await tap('Far photo');
      await until(()=>title.innerText(),'photo-100.png','far photo');
      assert.equal(await place.innerText(),'1 of 1');release();
      await until(()=>place.innerText(),/^101 of 120\+$/,'far place');
      assert.equal(await title.innerText(),'photo-100.png');assert.equal(await hash(),'#albums/'+album+'/'+ids[100]);
      await page.screenshot({path:join(shots,`far-${engine}-${width}.png`)});
      await page.keyboard.press('ArrowRight');await until(()=>title.innerText(),'photo-101.png','next');
      await page.keyboard.press('ArrowLeft');await until(()=>title.innerText(),'photo-100.png','back');
      await page.keyboard.press('ArrowLeft');await until(()=>title.innerText(),'photo-099.png','previous');
      await tap('Gone photo');
      await page.getByText('That photo or video is no longer in the album.').waitFor({timeout:15000});await until(hash,'#albums/'+album,'album for a removed photo');
      await page.locator('.album-tile').first().waitFor();
      await context.close();
    }
    assert.deepEqual(errors.filter(e=>!e.includes('version.json')),[]);
    db.close();
  }finally{await browser?.close();server.kill();rmSync(folder,{recursive:true,force:true});}
}
for(const engine of engines){await run(engine);console.log(engine,'album photo alerts passed');}
console.log('Screenshots:',shots);
