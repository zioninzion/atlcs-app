// Full-screen songs use the height above the key controls: no stray margin after the last stanza, and the largest font that fits.
// Run: node tools/browser-song-fill.mjs [webkit|chrome] [screenshot folder]. Uses playwright-core from mobile/ (npm ci there first).
// MEASURE_ONLY=1 prints the measurements without checking them.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const playwright=createRequire(join(root,'mobile/package.json'))('playwright-core');
const engines=process.argv[2]?[process.argv[2]]:['webkit','chrome'];
const shots=process.argv[3];if(shots)mkdirSync(shots,{recursive:true});
const freePort=()=>new Promise(resolve=>{const s=createServer().listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>resolve(port));});});
const verse=n=>`\n\n${n}\nIn the cool open meadow\nEvening makes me lie down\nIt leads me by waters of rest\nNo more hurry and strain\nAll the worry is vain\nIn the field I am perfectly blessed.`;
const lyrics='# Capo 1\n\n1\nA [G]morning song with[G7]in me\n[C]Rising to the [Am]day\nThe [D]early light is [D7]shining on [G]me[D]\nAll the [G]hills hear the [G7]sound\nAnd the [C]valleys a[Am]round\nAnd the [D]river sings [D7]softly to [G]me.'
  +'\n\n  Oh, I [D]treasure the [D7]song of the [G]day[G7]\n  And my [C]heart at the last will be [G]still[D]\n  Oh, the [G]sound of the [G7]song on the [C]way[Am]\n  In the [G]morning I [D]sing on the [G]hill.'+verse(2)+verse(3);

async function run(engine){
  const folder=mkdtempSync(join(tmpdir(),'acs-song-')),base='http://127.0.0.1:'+await freePort();
  const server=spawn('node',['scripts/preview.mjs'],{cwd:root,env:{...process.env,ATLCS_PREVIEW_DB:join(folder,'hub.sqlite'),ATLCS_PORT:new URL(base).port},stdio:['ignore','ignore','inherit']});
  let browser;
  try{
    for(const end=Date.now()+20000;;await new Promise(r=>setTimeout(r,100))){
      if(await fetch(base+'/version.json').then(r=>r.ok,()=>false))break;
      assert.ok(Date.now()<end,'preview did not start');
    }
    browser=await (engine==='webkit'?playwright.webkit.launch():playwright.chromium.launch({channel:'chrome'}));
    const api=await playwright.request.newContext({baseURL:base});
    assert.ok((await api.post('/api/auth/register',{data:{name:'Song fixture',email:Date.now()+'@example.test',password:'SomePassword123!'}})).ok());
    const storageState=await api.storageState();await api.dispose();
    const checked=await Promise.allSettled([[320,568],[390,844],[393,852],[430,932],[844,390],[1200,800]].flatMap(size=>[[...size,true],[...size,false]]).map(async([width,height,chords])=>{
      const context=await browser.newContext({storageState,serviceWorkers:'block',viewport:{width,height},deviceScaleFactor:2});
      await context.addInitScript(()=>{localStorage.setItem('atlcs:welcome-guide-seen','1');localStorage.setItem('atlcs:browser-setup-opt-out','1');Element.prototype.requestFullscreen=()=>Promise.reject(new Error('fallback'));});
      await context.route('**/api/songbase-library**',r=>r.fulfill({status:503}));
      await context.route('**/api/songs/123',r=>r.fulfill({json:{title:'Fill fixture',language:'english',lyrics}}));
      const page=await context.newPage();
      await page.goto(base+'/#songs/123');
      await page.getByRole('button',{name:'Full screen song'}).click();
      const toggle=page.locator('.song-fullscreen [data-song-chords]'),mode=chords?'written':'off';
      for(let i=0;i<4&&await toggle.getAttribute('data-chord-mode')!==mode;i++)await toggle.click();
      assert.equal(await toggle.getAttribute('data-chord-mode'),mode);
      await page.waitForTimeout(1200);
      const m=await page.locator('.song-fullscreen-stage').evaluate(stage=>{
        const song=stage.querySelector('.song-lyrics'),last=Math.max(...[...song.querySelectorAll('.song-stanza p')].map(p=>p.getBoundingClientRect().bottom));
        return {size:parseFloat(song.style.fontSize),columns:song.style.columnCount,gap:+(stage.getBoundingClientRect().bottom-last).toFixed(1),over:stage.scrollHeight-stage.clientHeight,wide:stage.scrollWidth-stage.clientWidth};
      });
      console.log(engine,width+'x'+height,chords?'chords':'words',JSON.stringify(m));
      if(shots)await page.screenshot({path:join(shots,engine+'-'+width+(chords?'-chords':'')+'.png')});
      if(!process.env.MEASURE_ONLY){
        assert.ok(m.wide<=1,'no sideways scrolling');
        assert.ok(m.over<=0||m.size===16,'fits, or scrolls at 16px');
        // One column limited by height: about a third of a line may be left over.
        if(m.columns==='1'&&m.over<=0)assert.ok(m.gap>=-1&&m.gap<=m.size*.5,'gap '+m.gap);
      }
      await page.locator('.song-fullscreen [data-song-mode]').first().click();
      await page.waitForTimeout(400);
      const slide=await page.locator('.song-fullscreen-stage').evaluate(stage=>({over:stage.scrollHeight-stage.clientHeight,wide:stage.scrollWidth-stage.clientWidth,shown:[...stage.querySelectorAll('.song-stanza')].filter(x=>!x.hidden).length}));
      if(!process.env.MEASURE_ONLY)assert.ok(slide.shown===1&&slide.over<=1&&slide.wide<=1,'stanza mode '+JSON.stringify(slide));
      await context.close();
    }));
    for(const result of checked)if(result.status==='rejected')throw result.reason;
  }finally{await browser?.close();server.kill();rmSync(folder,{recursive:true,force:true});}
}
for(const engine of engines)await run(engine);
console.log('ok');
