import {createHash} from 'node:crypto';
import {cp, mkdir, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
await rm('dist',{recursive:true,force:true});
await mkdir('dist');
// Only ship public assets. The Worker authorizes access to books and indexes.
for(const name of await readdir('../public')){
  if(!/\.(js|css|html)$/.test(name) || /^(sw|recover|startup)\./.test(name)) continue;
  await cp('../public/'+name,'dist/'+name);
}
for(const name of ['styles','features','vendor','assets/fonts','assets/pdfjs','assets/rcv/word-counts.js']){
  await cp('../public/'+name,'dist/'+name,{recursive:true});
}
for(const name of await readdir('../public/assets')){
  if(/\.(jpg|png)$/.test(name)) await cp('../public/assets/'+name,'dist/assets/'+name);
}
async function replace(file,before,after){
  const path='dist/'+file;
  const source=await readFile(path,'utf8');
  if(source.split(before).length!==2) throw Error('Review mobile adaptation in '+file);
  await writeFile(path,source.replace(before,after));
}
await replace('index.html','<link rel="manifest" href="manifest.webmanifest">','');
await replace('index.html','<script src="startup.js" defer></script>','<script type="module" src="mobile.js"></script>');
await replace('app.js',"navigator.standalone||matchMedia('(display-mode: standalone)').matches",'true');
await cp('links.mjs','dist/links.js');
await replace('item-links.js',"new URL('/'+fragment,origin)", "new URL('/'+fragment,'https://atlcs.app')");
await replace('item-links.js','url.origin===origin&&','(url.origin===origin||url.origin==="https://atlcs.app")&&');
await replace('groups.js',"encodeURIComponent(g.id),location.origin","encodeURIComponent(g.id),'https://atlcs.app'");
await replace('features/library-share.js',"location.origin+'/#files/s/'","'https://atlcs.app/#files/s/'");
await cp('startup.mjs','dist/mobile.js');
await cp('updates.mjs','dist/features/updates.js');

await cp('library.mjs','dist/library.js');
// Only digests are shipped. The signed-in device downloads the actual books.
const rcv={};
for(const book of ['books',...Array.from({length:66},(_,i)=>i)]){
  const bytes=await readFile('../public/assets/rcv/'+book+'.json');
  rcv[book]=createHash('sha256').update(bytes).digest('hex').slice(0,16);
}
await replace('bible-book-revisions.js','export default {','export default {rcv:'+JSON.stringify(rcv)+',');
await cp('push.mjs','dist/native-push.js');
await cp('resources.mjs','dist/resources.js');
await cp('playback.mjs','dist/playback.js');
await cp('cache.mjs','dist/native-cache.js');
for(const file of ['api.js','offline-media.js']){
  const source=await readFile('dist/'+file,'utf8');
  await writeFile('dist/'+file,"import {responseCache} from './native-cache.js';\n"+
    source.replace(/\b(?:globalThis\.)?caches\b/g,'responseCache'));
}
