import test from 'node:test';
import assert from 'node:assert/strict';
import {destination} from '../dist/links.js';
import {itemURL} from '../dist/item-links.js';
import {androidPlayback} from '../playback.mjs';
import {resourceURL} from '../resources.mjs';

test('share URLs round-trip through the verified host only',()=>{
  for(const route of ['#songs/12345','#bible/kjv/42/3/16','#play/0912587a-73a7-41af-8d98-3bc365f456aa']){
    const url=itemURL(route,'capacitor://localhost');
    assert.equal(url,'https://atlcs.app/'+route);
    assert.equal(destination(url),route);
  }
  for(const url of ['http://atlcs.app/#home','https://atlcs.app.evil.test/#home','https://atlcs.app/api/#home',
    'https://test@atlcs.app/#home','https://atlcs.app/#unknown','https://atlcs.app/?x=1#songs','javascript:alert(1)']){
    assert.equal(destination(url),null);
  }
});

test('resource bridge accepts only local protected API paths',()=>{
  const base='https://atlcs.app';
  for(const src of ['blob:local','//elsewhere.test/file','/api/../other','https://example.com/api/file'])assert.equal(resourceURL(src,base),src);
  const url=new URL(resourceURL('/api/media/content/test?a=2&b=3',base),'https://localhost');
  assert.equal(url.searchParams.get('u'),base+'/api/media/content/test?a=2&b=3');
});

test('playback service follows play, pause, seek and teardown without starting for a preload',()=>{
  const states=[];
  const playback=androidPlayback({async nativePromise(_,method,data){states.push(data);}});
  const audio={src:'blob:test',currentTime:2,duration:100,playbackRate:1.5,paused:true};
  playback.update('Message',audio);
  assert.equal(states.length,0);
  audio.paused=false;
  playback.update('Message',audio);
  assert.deepEqual(states[0],{title:'Message',playing:true,duration:100000,position:2000,rate:1.5});
  audio.currentTime=8;
  audio.paused=true;
  playback.update('Message',audio);
  assert.equal(states[1].position,8000);
  assert.equal(states[1].playing,false);
  playback.update(null,audio);
  assert.deepEqual(states[2],{});
});
