// Times and dates in Library spreadsheets. A sheet imported when times were saved as "1899-12-30 08:00" shows 8:00 AM,
// =A3+30 under a time adds 30 minutes, ordinary time formulas work, typed times save as text and dates keep their format.
// Run: node tools/browser-library-sheet-times.mjs [webkit|chrome] [screenshot folder]. Uses playwright-core from mobile/ (npm ci there first).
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
const shots=process.argv[3]??mkdtempSync(join(tmpdir(),'sheet-times-'));mkdirSync(shots,{recursive:true});
const freePort=()=>new Promise(resolve=>{const s=createServer().listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>resolve(port));});});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const sheet={rows:[['','2027-01-04','',''],['Time','2027-01-04','',''],['1899-12-30 08:00','Get Ready','',''],['1899-12-30 08:30','','','']],
  grid:{filters:[],format:{0:{1:'x1'},1:{1:'x2'},2:{0:'x3'},3:{0:'x3'}},
    styles:{x1:{bl:1,n:{pattern:'ddd'}},x2:{n:{pattern:'m/d'}},x3:{bl:1,n:{pattern:'yyyy-mm-dd hh:mm'}}}}};

async function run(engine){
  const folder=mkdtempSync(join(tmpdir(),'acs-sheet-times-')),file=join(folder,'hub.sqlite'),port=await freePort(),base='http://127.0.0.1:'+port,errors=[];
  const server=spawn('node',['scripts/preview.mjs'],{cwd:root,env:{...process.env,ATLCS_PREVIEW_DB:file,ATLCS_PORT:String(port)},stdio:['ignore','ignore','inherit']});
  let browser,db;
  try{
    for(let i=0;i<200;i++)try{if((await fetch(base+'/version.json')).ok)break;}catch{await pause(100);}
    db=new DatabaseSync(file);
    const now=Date.now(),id=randomUUID(),book=randomUUID(),token=randomBytes(32).toString('base64url'),content=JSON.stringify(sheet);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,id+'@example.test','fixture','fixture');
    db.prepare('INSERT INTO profiles(user_id,name) VALUES (?,?)').run(id,'Grace Kim');
    db.prepare('INSERT INTO community_memberships(user_id,approved_at) VALUES (?,?)').run(id,now);
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('base64url'),id,now+3600000);
    db.prepare("INSERT INTO account_roles(user_id,role) VALUES(?,'staff')").run(id);
    db.prepare('INSERT INTO staff_library(id,name,kind,content,bytes,creator,created_at,modified_at,modified_by) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(book,'Retreat times','spreadsheet',content,content.length,id,now,now,id);
    const saved=()=>JSON.parse(db.prepare('SELECT content FROM staff_library WHERE id=?').get(book).content);
    browser=await (engine==='webkit'?playwright.webkit.launch():playwright.chromium.launch({channel:'chrome'}));
    const context=await browser.newContext({viewport:{width:1200,height:850},serviceWorkers:'block'});
    await context.addInitScript(()=>{localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1');});
    await context.addCookies([{name:'acs_account',value:token,url:base}]);
    const page=await context.newPage();
    page.on('pageerror',error=>errors.push(String(error)));
    if(process.env.VERBOSE)page.on('console',m=>console.log(m.text().slice(0,500)));
    await page.goto(base+'/#team/coord/library/'+book);
    const frame=page.frameLocator('iframe[data-book]');
    const opened=async()=>{await frame.locator('canvas').first().waitFor({timeout:30000});await pause(2500);};
    await opened();
    // The name box at the left of the formula bar selects a cell.
    const enter=async(cell,text)=>{
      const box=await page.locator('iframe[data-book]').boundingBox();
      await page.mouse.click(box.x+30,box.y+90);await page.keyboard.press('ControlOrMeta+a');await page.keyboard.type(cell);await page.keyboard.press('Enter');await pause(400);
      await page.keyboard.type(text,{delay:20});await pause(300);await page.keyboard.press('Enter');await pause(600);
    };
    await page.screenshot({path:join(shots,engine+'-opened.png')});
    await enter('A5','=A4+30');
    await enter('C3','=A3+30');
    await enter('C4','=A3+TIME(1,15,0)');
    await enter('C5','=B2+30');
    await enter('D3','9:45');
    await page.screenshot({path:join(shots,engine+'-typed.png')});
    let rows;
    for(let i=0;i<100;i++){rows=saved().rows;if(rows[2][3])break;await pause(100);}
    if(process.env.VERBOSE)console.log(JSON.stringify(saved()).slice(0,2500));
    assert.equal(rows[4][0],'=A4+TIME(0,30,0)');assert.equal(rows[2][2],'=A3+TIME(0,30,0)');
    assert.equal(rows[4][2],'=B2+30','a date plus 30 stays 30 days');
    assert.deepEqual([rows[2][0],rows[3][0],rows[2][3],rows[0][1]],['08:00','08:30','09:45','2027-01-04']);
    // Formulas take the format of the cell they add to.
    const {grid}=saved(),pattern=(r,c)=>grid.styles[grid.format[r]?.[c]]?.n?.pattern;
    assert.deepEqual([pattern(4,0),pattern(2,2),pattern(3,2),pattern(4,2)],['h:mm AM/PM','h:mm AM/PM','h:mm AM/PM','m/d']);
    await page.reload();await opened();
    await page.screenshot({path:join(shots,engine+'-reopened.png')});
    assert.deepEqual(errors,[]);
  }finally{await browser?.close();db?.close();server.kill();await pause(300);rmSync(folder,{recursive:true,force:true});}
}
for(const engine of engines){await run(engine);console.log(engine,'Library sheet times passed');}
