// Regression: the Team undo/redo control never covers the field being typed in.
//
//   ATLCS_PREVIEW_DB=... ATLCS_PORT=PORT npm run preview
//   ATLCS_TEST_URL=http://localhost:PORT ATLCS_PREVIEW_DB=... PLAYWRIGHT_PATH=.../node_modules/playwright \
//     [ATLCS_CHROME_CHANNEL=chrome] [ATLCS_WEBKIT_PATH=.../pw_run.sh] [ATLCS_TEST_SCREENSHOTS=dir] \
//     node tools/browser-team-undo-card.mjs [chromium|webkit ...]
//
// Uses a simulated visual viewport because desktop Playwright cannot summon the iOS keyboard.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';

const env=process.env,url=env.ATLCS_TEST_URL.replace(/\/$/,'');
assert(['localhost','127.0.0.1'].includes(new URL(url).hostname));
const playwright=createRequire(import.meta.url)(env.PLAYWRIGHT_PATH||'playwright');
const db=new DatabaseSync(env.ATLCS_PREVIEW_DB);
db.exec('PRAGMA busy_timeout=10000');
const day=offset=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
const ok=async response=>{assert(response.ok(),await response.text());return response.json();};
const seen=(locator,state='visible',timeout=9000)=>locator.waitFor({state,timeout});

async function run(engine){
  const api=await playwright.request.newContext({baseURL:url}),email=randomUUID()+'@example.test';
  await ok(await api.post('/api/auth/register',{data:{name:'Fixture '+engine,email,password:'StaffFixturePassword123!'}}));
  db.prepare('INSERT INTO media_admins(user_id) SELECT user_id FROM accounts WHERE email=?').run(email);
  const year=await ok(await api.put('/api/staff/coord/years',{data:{name:'Year '+email.slice(0,8),start_date:day(-30),end_date:day(300)}}));
  const project=await ok(await api.post('/api/staff/coord/projects',{data:{year_id:year.id,title:'Retreat',members:[]}}));
  const browser=await playwright[engine].launch(engine==='chromium'
    ?{channel:env.ATLCS_CHROME_CHANNEL||undefined}:{executablePath:env.ATLCS_WEBKIT_PATH||undefined});
  try{
    const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,storageState:await api.storageState(),
      serviceWorkers:'block',reducedMotion:'reduce'});
    await context.addInitScript(()=>{
      localStorage.setItem('atlcs:browser-setup-opt-out','1');
      localStorage.setItem('atlcs:welcome-guide-seen','1');
      const viewport=new EventTarget();viewport.height=innerHeight;viewport.offsetTop=0;
      Object.defineProperty(window,'visualViewport',{value:viewport});
    });
    const page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(String(error)));
    const keyboard=height=>page.evaluate(value=>{
      visualViewport.height=value;visualViewport.dispatchEvent(new Event('resize'));
    },height);
    const shot=async name=>{if(env.ATLCS_TEST_SCREENSHOTS)await page.screenshot({path:`${env.ATLCS_TEST_SCREENSHOTS}/${engine}-${name}.png`});};
    await page.goto(url+'/#team/coord/project/'+project.id);
    const form=page.locator('[data-add-task]'),dock=page.locator('.team-history'),note=dock.locator('.staff-history-note');
    const undo=dock.getByRole('button',{name:'Undo',exact:true}),redo=dock.getByRole('button',{name:'Redo',exact:true});
    await form.locator('input[name=text]').fill('Tell attendees to bring sleeping bags');
    await form.locator('input[name=due_date]').fill(day(1));
    await form.locator('select[name=assignee]').selectOption({index:1});
    await form.locator('[type=submit]').click();
    await seen(note);
    assert.match(await note.textContent(),/Added task · Tell attendees/);
    await shot('after-edit');

    // Typing the next to-do: nothing floats over the page while the keyboard is up.
    await form.locator('input[name=text]').focus();
    await keyboard(460);
    await page.waitForSelector('html[data-keyboard-open]');
    assert.equal(await dock.isVisible(),false);
    await shot('keyboard');
    await form.locator('input[name=text]').evaluate(field=>field.blur());
    await keyboard(844);
    await seen(undo);

    // The description leaves on its own; the buttons stay and still work.
    await seen(note,'hidden');
    assert(await undo.isVisible());
    await shot('settled');
    await undo.click();
    await page.locator('[data-edit-task]').waitFor({state:'detached'});
    await seen(note);
    assert.match(await note.textContent(),/Redo · Added task/);
    await seen(note,'hidden');

    // A failure stays until it is handled.
    await page.route('**/api/staff/coord/tasks/**',route=>route.fulfill({status:409,json:{error:'Changed elsewhere.'}}));
    await redo.click();
    await page.waitForFunction(()=>document.querySelector('.team-history')?.textContent.includes('Redo failed'));
    await page.waitForTimeout(5500);
    assert(await note.isVisible());
    assert.deepEqual(errors,[]);
    console.log(engine,'undo card passed');
  }finally{await browser.close();await api.dispose();}
}

for(const engine of process.argv.length>2?process.argv.slice(2):['chromium','webkit'])await run(engine);
