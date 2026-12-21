"""Shared album Trash: deleting an album hides it from everyone for 30 days. Undo and Trash → Restore bring it back,
and Delete forever removes it. Optional arguments: an engine (chromium or webkit) and a screenshot folder."""
import os,socket,sqlite3,subprocess,sys,tempfile,time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
engines=sys.argv[1:2] or ['chromium','webkit']
OUT=Path(sys.argv[2] if len(sys.argv)>2 else tempfile.mkdtemp());OUT.mkdir(exist_ok=True,parents=True)
ns={'__file__':__file__};exec((ROOT/'tools/browser-library-history.py').read_text().split('\ndef exercise')[0],ns);member=ns['member']

def png(w,h,color):
    import struct,zlib
    raw=b''.join(b'\x00'+bytes(color)*w for _ in range(h))
    chunk=lambda t,d:struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d)&0xffffffff)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b'')

def run(engine):
  errors=[]
  with tempfile.TemporaryDirectory() as s:
    k=socket.socket();k.bind(('127.0.0.1',0));port=str(k.getsockname()[1]);k.close()
    base='http://127.0.0.1:'+port;dbp=Path(s,'hub.sqlite');log=open(Path(s,'log'),'w+')
    p=subprocess.Popen(['node','scripts/preview.mjs'],cwd=ROOT,env={**os.environ,'ATLCS_PREVIEW_DB':str(dbp),'ATLCS_PORT':port},stdout=log,stderr=log)
    try:
      for _ in range(150):
        try: urlopen(base+'/version.json',timeout=1);break
        except OSError: time.sleep(.1)
      tokens={name:member(dbp,name) for name in ('Grace Kim','Daniel Reyes')}
      with sqlite3.connect(dbp) as db:
        db.execute("DELETE FROM account_roles WHERE user_id IN (SELECT user_id FROM profiles WHERE name<>'Grace Kim')")
        daniel=db.execute("SELECT user_id FROM profiles WHERE name='Daniel Reyes'").fetchone()[0]
      with sync_playwright() as pw:
        browser=getattr(pw,engine).launch()
        def page(name,width):
          c=browser.new_context(viewport={'width':width,'height':850},service_workers='block')
          c.add_init_script("localStorage.setItem('atlcs:browser-setup-opt-out','1');localStorage.setItem('atlcs:welcome-guide-seen','1')")
          c.add_cookies([{'name':'acs_account','value':tokens[name],'url':base}])
          g=c.new_page();g.on('pageerror',lambda e:(errors.append(str(e)),print('PAGEERROR',e,flush=True)));return g
        for width in (390,1200):
          grace=page('Grace Kim',width);grace.goto(base+'/#home')
          title='Lake retreat '+str(width)
          album=grace.evaluate("""async ([bytes,title,daniel])=>{
            const post=(path,body,headers={},method='POST')=>fetch('/api/albums'+path,{method,body,headers}).then(r=>r.json());
            const {id}=await post('',JSON.stringify({title}),{'content-type':'application/json'});
            await post('/'+id+'/items?name=lake.png&type=image/png&width=1600&height=1000',new Blob([new Uint8Array(bytes)]),{'content-type':'image/png'});
            await post('/'+id+'/people',JSON.stringify({people:[{userId:daniel,role:'viewer'}]}),{'content-type':'application/json'},'PUT');
            return id;
          }""",[list(png(1600,1000,(40,120,200))),title,daniel])
          dan=page('Daniel Reyes',width);dan.goto(base+'/#albums')
          expect(dan.locator('.album-card',has_text=title)).to_be_visible()
          # Grace deletes it from Album settings: it moves to Trash, with Undo.
          grace.goto(base+'/#albums/'+album)
          grace.get_by_role('button',name='Album settings').click()
          grace.locator('dialog[open]').get_by_role('button',name='Delete album').click()
          grace.locator('dialog[open]').filter(has_text='moves to Trash').get_by_role('button',name='Move to Trash').click()
          expect(grace.locator('#notice')).to_contain_text('moved to Trash')
          expect(grace.locator('.album-card',has_text=title)).to_have_count(0)
          # Daniel no longer sees it, and its link is unavailable.
          dan.reload();expect(dan.locator('.album-list, .gallery-status').first).to_be_visible()
          expect(dan.locator('.album-card',has_text=title)).to_have_count(0)
          expect(dan.get_by_role('link',name='Trash',exact=False)).to_have_count(0)
          dan.goto(base+'/#albums/'+album);expect(dan.locator('body')).to_contain_text('unavailable')
          # Undo brings it back.
          grace.locator('#notice').get_by_role('button',name='Undo').click()
          expect(grace.locator('.page-heading h1, h1').first).to_have_text(title)
          # Deleted again, Grace finds it in Trash with the days left, restores it, deletes it again and deletes it forever.
          grace.get_by_role('button',name='Album settings').click()
          grace.locator('dialog[open]').get_by_role('button',name='Delete album').click()
          grace.locator('dialog[open]').filter(has_text='moves to Trash').get_by_role('button',name='Move to Trash').click()
          expect(grace.locator('#notice')).to_contain_text('moved to Trash')
          grace.get_by_role('link',name='Trash (1)').click()
          row=grace.locator('.album-trash-row',has_text=title)
          expect(row).to_contain_text('30 days left')
          grace.screenshot(path=str(OUT/f'{engine}-{width}-trash.png'))
          row.get_by_role('button',name='Restore').click()
          expect(grace.locator('.gallery-status')).to_have_text('Trash is empty.')
          dan.goto(base+'/#albums');expect(dan.locator('.album-card',has_text=title)).to_be_visible()
          grace.evaluate("id=>fetch('/api/albums/'+id,{method:'DELETE'})",album)
          grace.reload();row=grace.locator('.album-trash-row',has_text=title)
          row.get_by_role('button',name='Delete forever').click()
          grace.locator('dialog[open]').filter(has_text='cannot be undone').get_by_role('button',name='Delete forever').click()
          expect(grace.locator('.gallery-status')).to_have_text('Trash is empty.')
          with sqlite3.connect(dbp) as db:
            assert db.execute('SELECT count(*) FROM shared_albums WHERE id=?',(album,)).fetchone()[0]==0
          grace.context.close();dan.context.close()
        browser.close()
    finally:
      p.terminate();p.wait()
  errors=[e for e in errors if not ('version.json' in e and 'access control checks' in e)]
  assert not errors,errors
  print(engine,'ok',OUT)

for engine in engines: run(engine)
