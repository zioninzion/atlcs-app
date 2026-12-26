import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';

const request=(name,env={})=>worker.fetch(new Request('https://atlcs.app/.well-known/'+name),env,{});
test('domain associations are disabled until valid distribution identifiers are supplied',async()=>{
  const apple='apple-app-site-association',android='assetlinks.json';
  assert.equal((await request(apple)).status,404);
  assert.equal((await request(android,{ACS_ANDROID_SHA256:'not-a-fingerprint'})).status,404);
  const ios=await request(apple,{ACS_APP_ID_PREFIX:'A123456789'});
  assert.match(ios.headers.get('Content-Type'),/application\/json/);
  assert.deepEqual((await ios.json()).applinks.details[0].appIDs,['A123456789.app.atlcs.students']);
  const hash=Array(32).fill('AB').join(':');
  const [{target}]=await (await request(android,{ACS_ANDROID_SHA256:hash})).json();
  assert.equal(target.package_name,'app.atlcs.students');
  assert.deepEqual(target.sha256_cert_fingerprints,[hash]);
});
