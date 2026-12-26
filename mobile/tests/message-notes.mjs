import {chromium,webkit} from 'playwright-core';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

for(const engine of [chromium,webkit]){
  const browser=await engine.launch(engine===chromium?{channel:'chrome'}:{});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(5000);
    page.on('pageerror',console.error);
    let offline=false;
    await page.route('**/*',async route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==='/')return route.fulfill({contentType:'text/html',body:'<main></main>'});
      if(path.startsWith('/api/transcripts/'))return offline?route.abort():route.fulfill({json:{body:'[1:15] ___ [John 3:16]\n\nReflect'}});
      if(path.startsWith('/api/'))return route.fulfill({json:{}});
      try{return await route.fulfill({body:await readFile('../public'+path),contentType:path.endsWith('.js')?'text/javascript':'application/json'});}
      catch{return route.abort();}
    });
    for(offline of [false,true]){
      await page.goto('https://localhost/');
      await page.evaluate(async()=>{
        const {mountMessageNotes}=await import('/features/message-notes.js');
        mountMessageNotes(document.querySelector('main'),{id:'fixture',title:'Test'},{openBookmark:(_,s)=>window.seconds=s});
      });
      await page.locator('summary').click();
      const answer=page.locator('input'),note=page.locator('textarea').last();
      if(!offline){
        await answer.fill('Grace');
        await note.fill('My thought');
        await page.getByText('1:15').click();
        assert.equal(await page.evaluate(()=>window.seconds),75);
        assert.match(await page.locator('a').getAttribute('href'),/\/42\/3\/16$/);
      }
      assert.equal(await answer.inputValue(),'Grace');
      assert.equal(await note.inputValue(),'My thought');
    }
    console.log(engine.name(),'message notes passed');
  }finally{await browser.close();}
}
