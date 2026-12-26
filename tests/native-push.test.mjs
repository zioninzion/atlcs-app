import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {generateKeyPairSync} from 'node:crypto';
import {nativeRegistration,deliverNative} from '../worker/native-push.js';
import {sendPush,runPushRetries} from '../worker/notifications.js';
const pem=pair=>pair.privateKey.export({type:'pkcs8',format:'pem'});
const apns=JSON.stringify({teamId:'ABCDE12345',keyId:'1234567890',privateKey:pem(generateKeyPairSync('ec',{namedCurve:'P-256'}))});
const fcm=JSON.stringify({project_id:'acs-local',client_email:'sender@example.invalid',private_key:pem(generateKeyPairSync('rsa',{modulusLength:2048}))});
const identity={userId:'alice',email:'alice@example.invalid',tokenHash:'session'};
const device={platform:'apns-dev',account:'alice',token:'ab'.repeat(32)};
const message={title:'Private group',body:'private text',path:'#messages/thread/10',tag:'acs-message',inboxId:'inbox:1'};
function setup(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('PRAGMA foreign_keys=ON');
  for(const file of readdirSync('drizzle').filter(x=>x.endsWith('.sql')).sort())
    db.exec(readFileSync('drizzle/'+file,'utf8'));
  const prepare=(sql,args=[])=>({bind:(...v)=>prepare(sql,v),first:async()=>db.prepare(sql).get(...args)??null,
    run:async()=>db.prepare(sql).run(...args),all:async()=>({results:db.prepare(sql).all(...args)})});
  const env={DB:{prepare},ACS_APNS:apns,ACS_FCM:fcm};
  db.exec("INSERT INTO accounts(user_id,email,salt,password_hash) VALUES ('alice','alice@example.invalid','x','x'),('bob','bob@example.invalid','x','x')");
  db.exec("INSERT INTO account_sessions VALUES ('session','alice',9999999999999),('other','bob',9999999999999)");
  const register=(data=device,method='POST',who=identity)=>nativeRegistration(new Request('https://atlcs.app/api/push/native',
    {method,body:method==='GET'?undefined:JSON.stringify(data),headers:{'content-type':'application/json'}}),env,who);
  return {db,env,register,row:()=>db.prepare('SELECT * FROM push_subscriptions').get()};
}
test('native registration follows one login, protects retries and rotates ownership',async t=>{
  const {db,register,row,env}=setup(t);
  await assert.rejects(register(device,'POST',{}),{status:401});
  await assert.rejects(register({...device,account:'bob'}),{status:409});
  await assert.rejects(register({...device,token:'https://example.invalid'}),{status:400});
  await register();
  const first=row();
  await register();
  assert.equal(row().created,first.created);
  await register({...device,token:'cc'.repeat(32)});
  assert.notEqual(row().endpoint,first.endpoint);
  assert.equal(db.prepare('SELECT count(*) n FROM push_subscriptions').get().n,1);
  await register({...device,token:'cc'.repeat(32),account:'bob'},'POST',{...identity,userId:'bob',tokenHash:'other'});
  await register(device,'DELETE');
  assert.equal(row().user_id,'bob');
  assert.equal(await deliverNative(env,first,message,60,()=>assert.fail('stale delivery')),'expired');
  db.exec("DELETE FROM account_sessions WHERE token_hash='other'");
  assert.equal(row(),undefined);
});
test('APNs sandbox and production use scoped payloads, badge, and explicit token expiry',async t=>{
  const {db,env,register,row}=setup(t);
  db.exec("INSERT INTO notification_inbox VALUES ('inbox:1','alice','Title','Body','#home',1,NULL)");
  for(const platform of ['apns-dev','apns']){
    await register({...device,platform});
    const result=await deliverNative(env,row(),message,120,async(url,options)=>{
      assert.equal(url,'https://api'+(platform==='apns-dev'?'.sandbox':'')+'.push.apple.com/3/device/'+device.token);
      assert.equal(options.headers['apns-topic'],'app.atlcs.students');
      assert.match(options.headers.authorization,/^Bearer [^.]+\.[^.]+\.[^.]+$/);
      assert.equal(options.headers['apns-push-type'],'alert');
      const data=JSON.parse(options.body);
      assert.equal(data.aps.badge,1);assert.equal(data.path,message.path);
      assert.equal(data.inboxId,'inbox:1');assert.equal(data.account,'alice');
      assert.ok(!options.body.includes('private text'));
      return new Response(null,{status:200});
    });
    assert.equal(result,'accepted');
  }
  await assert.rejects(deliverNative(env,row(),message,60,async()=>Response.json({reason:'InvalidProviderToken'},{status:403})),{status:403});
  assert.ok(row());
  await deliverNative(env,row(),message,60,async()=>Response.json({reason:'Unregistered'},{status:410}));
  assert.equal(row(),undefined);
});
test('FCM HTTP v1 obtains scoped access, sends route, and retains tokens on project errors',async t=>{
  const {env,register,row}=setup(t);
  await register({...device,platform:'fcm',token:'example:'+device.token});
  let calls=0;
  const send=async(url,options)=>{
    calls++;
    if(url.endsWith('/token')){
      assert.match(options.body.get('assertion'),/^[^.]+\.[^.]+\.[^.]+$/);
      return Response.json({access_token:'fixture'});
    }
    assert.equal(url,'https://fcm.googleapis.com/v1/projects/acs-local/messages:send');
    assert.equal(options.headers.authorization,'Bearer fixture');
    const data=JSON.parse(options.body).message;
    assert.equal(data.data.path,message.path);assert.equal(data.android.ttl,'120s');
    assert.equal(data.android.notification.channel_id,'acs_updates');
    return Response.json({name:'test'});
  };
  assert.equal(await deliverNative(env,row(),message,120,send),'accepted');
  assert.equal(calls,2);
  await assert.rejects(deliverNative(env,row(),message,60,async()=>Response.json({},{status:404})),{status:404});
  assert.ok(row());
  await deliverNative(env,row(),message,60,async()=>Response.json({error:{details:[{errorCode:'UNREGISTERED'}]}},{status:404}));
  assert.equal(row(),undefined);
});
test('native-only fanout respects push preference, retries temporary failures and cancels on revocation',async t=>{
  const {env,db,register}=setup(t);
  await register();
  const mock=t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:503}));
  const send=()=>sendPush(env,'announcements',{user:'alice'},{...message,path:'#announcements/abc'});
  db.exec("INSERT INTO notification_delivery(user_id,category,push,inbox) VALUES ('alice','announcements',0,1)");
  await send();assert.equal(mock.mock.callCount(),0);
  db.exec('UPDATE notification_delivery SET push=1');
  await send();assert.equal(mock.mock.callCount(),1);
  assert.equal(db.prepare('SELECT count(*) n FROM push_retries').get().n,1);
  db.exec("DELETE FROM account_sessions WHERE token_hash='session'");
  assert.equal(await runPushRetries(env,Date.now()+600000),0);
  assert.equal(db.prepare('SELECT count(*) n FROM push_retries').get().n,0);
});
test('device test alerts target only this login, with a fixed body and cooldown',async t=>{
  const {register}=setup(t);
  await register();
  const mock=t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(JSON.parse(init.body).aps.alert.title,'ACS test notification');
    assert.equal(url,'https://api.sandbox.push.apple.com/3/device/'+device.token);
    return new Response(null,{status:200});
  });
  const request={account:'alice',test:true,body:'ignored'};
  assert.equal((await register(request)).status,200);
  await assert.rejects(register(request),{status:429});
  assert.equal(mock.mock.callCount(),1);
  await register(device,'DELETE');
  assert.equal((await (await register(undefined,'GET')).json()).enabled,false);
});
