import {encoder,encode64,RequestError} from './common.js';
import {json,payload} from './http.js';
import {PushProviderError} from './push-retries.js';
import {communityUsersSQL} from './community-membership.js';

const topic='app.atlcs.students';
const oauth='https://oauth2.googleapis.com/token';
const platforms=['apns','apns-dev','fcm'];
const credentials=new Map();
function config(env,platform){
  if(!platforms.includes(platform))return null;
  try{
    if(platform==='fcm'){
      const {project_id,client_email,private_key}=JSON.parse(env.ACS_FCM);
      if(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project_id)&&client_email&&private_key)
        return {project_id,client_email,key:private_key};
    }else{
      const {teamId,keyId,privateKey}=JSON.parse(env.ACS_APNS);
      if([teamId,keyId].every(id=>/^[A-Z0-9]{10}$/.test(id))&&privateKey)
        return {teamId,keyId,key:privateKey};
    }
  }catch{/* Unconfigured providers stay disabled. */}
  return null;
}
export const pushAvailable=env=>Boolean((env.ACS_PUSH_PRIVATE&&env.ACS_PUSH_PUBLIC)||config(env,'apns')||config(env,'fcm'));
function validToken(platform,token){
  return platforms.includes(platform)&&typeof token==='string'&&(platform==='fcm'?
    /^[a-zA-Z0-9_:-]{32,2048}$/.test(token):/^(?:[a-f0-9]{2}){32,128}$/i.test(token));
}
export async function nativeRegistration(request,env,identity){
  if(!identity.email||!identity.tokenHash)throw new RequestError('Sign in to manage notifications.',401);
  const {userId,tokenHash}=identity,db=env.DB;
  if(request.method==='GET'){
    const row=await db.prepare('SELECT endpoint FROM push_subscriptions WHERE user_id=? AND native_session=?').bind(userId,tokenHash).first();
    return json({platforms:platforms.filter(p=>config(env,p)),enabled:Boolean(row)});
  }
  const body=await payload(request);
  if(body.account!==userId)throw new RequestError('Account changed. Reopen ACS.',409);
  if(request.method==='DELETE'){
    await db.prepare('DELETE FROM push_subscriptions WHERE native_session=? AND user_id=?').bind(tokenHash,userId).run();
    return json({ok:true});
  }
  if(body.test===true){
    const now=Date.now();
    const recipient=await db.prepare(`UPDATE push_subscriptions SET native_test_at=?
      WHERE native_session=? AND user_id=? AND (native_test_at IS NULL OR native_test_at<=?)
      RETURNING endpoint,user_id,created`).bind(now,tokenHash,userId,now-60000).first();
    if(!recipient)throw new RequestError('Enable notifications and wait one minute between tests.',429);
    try{
      const result=await deliverNative(env,recipient,{title:'ACS test notification',body:'Tap to open ACS.',path:'#home',tag:'acs-test'},120);
      if(result==='accepted')return json({ok:true});
    }catch{/* Never return provider details or device tokens to the client. */}
    throw new RequestError('The notification service did not accept the test. Check your device registration.',503);
  }
  const {platform,token}=body;
  if(!validToken(platform,token))throw new RequestError('Invalid device registration.');
  if(!config(env,platform))throw new RequestError('Device notifications are not configured.',503);
  const endpoint=platform+':'+(platform==='fcm'?token:token.toLowerCase());
  // One atomic replacement handles token rotation and device reassignment.
  // Leave unchanged subscriptions intact so their pending retries survive.
  const row=await db.prepare(`INSERT OR REPLACE INTO push_subscriptions(endpoint,user_id,created,native_session)
    SELECT ?,user_id,?,token_hash FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?
    AND (SELECT COUNT(*) FROM push_subscriptions WHERE user_id=? AND endpoint<>? AND native_session IS NOT ?) < 10
    AND NOT EXISTS(SELECT 1 FROM push_subscriptions WHERE endpoint=? AND native_session=?)
    RETURNING created`).bind(endpoint,Date.now(),tokenHash,userId,Date.now(),userId,endpoint,tokenHash,endpoint,tokenHash).first();
  if(!row&&!await db.prepare('SELECT 1 FROM push_subscriptions WHERE endpoint=? AND native_session=? AND user_id=?').bind(endpoint,tokenHash,userId).first())
    throw new RequestError('Sign in again or remove an older notification device.',409);
  return json({ok:true});
}

async function sign(config,header,claims){
  const rsa=header.alg==='RS256';
  const algorithm=rsa?{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'}:{name:'ECDSA',namedCurve:'P-256',hash:'SHA-256'};
  const der=Uint8Array.from(atob(config.key.replace(/-----(BEGIN|END) PRIVATE KEY-----|\s/g,'')),c=>c.charCodeAt(0));
  const key=await crypto.subtle.importKey('pkcs8',der,algorithm,false,['sign']);
  const unsigned=[header,claims].map(value=>encode64(encoder.encode(JSON.stringify(value)))).join('.');
  return unsigned+'.'+encode64(await crypto.subtle.sign(algorithm,key,encoder.encode(unsigned)));
}
async function request(fetcher,url,options){
  try{return await fetcher(url,{...options,method:'POST',redirect:'manual',signal:AbortSignal.timeout(8000)});}
  catch{throw new PushProviderError(503);}
}
async function authorize(platform,c,fetcher){
  const iat=Math.floor(Date.now()/1000);
  if(platform!=='fcm')return sign(c,{alg:'ES256',kid:c.keyId},{iss:c.teamId,iat});
  const assertion=await sign(c,{alg:'RS256',typ:'JWT'},{iss:c.client_email,scope:'https://www.googleapis.com/auth/firebase.messaging',aud:oauth,iat,exp:iat+3600});
  const response=await request(fetcher,oauth,{body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
  if(!response.ok)throw new PushProviderError(response.status,response.headers.get('Retry-After'));
  const result=await response.json();
  if(!result.access_token)throw new PushProviderError(503);
  return result.access_token;
}
// Persist only resolved bearer strings across Worker invocations. Network
// requests for Google credentials belong to the current request context.
function credential(platform,c,fetcher,pending){
  const provider=platform==='fcm'?'fcm':'apns';
  const issuer=c.client_email||c.teamId+c.keyId;
  const entry=credentials.get(provider);
  if(entry&&entry.until>Date.now()&&entry.key===c.key&&entry.issuer===issuer)return entry.token;
  if(!pending.has(provider)){
    const work=authorize(platform,c,fetcher).then(token=>{
      credentials.set(provider,{until:Date.now()+45*60000,key:c.key,issuer,token});
      return token;
    }).finally(()=>pending.delete(provider));
    pending.set(provider,work);
  }
  return pending.get(provider);
}

export async function deliverNative(env,recipient,message,ttl=3600,fetcher=fetch,pending=new Map()){
  const {endpoint,user_id:user,created}=recipient;
  const split=endpoint.indexOf(':'),platform=endpoint.slice(0,split),token=endpoint.slice(split+1);
  const c=config(env,platform);
  if(!c||!validToken(platform,token))return 'disabled';
  const fcm=platform==='fcm';
  const bearer=await credential(platform,c,fetcher,pending);
  // Revalidate ownership and expiry immediately before delivery, including retries.
  const active=await env.DB.prepare(`SELECT EXISTS(SELECT 1 FROM (${communityUsersSQL}) WHERE user_id=p.user_id) AS community,
      (SELECT group_concat(role) FROM application_roles WHERE user_id=p.user_id) AS roles,
      EXISTS(SELECT 1 FROM account_mfa WHERE user_id=p.user_id) AS enrolled
    FROM push_subscriptions p JOIN account_sessions s ON s.token_hash=p.native_session AND s.user_id=p.user_id
    WHERE p.endpoint=? AND p.user_id=? AND p.created=? AND s.expires>?`).bind(endpoint,user,created,Date.now()).first();
  if(!active)return 'expired';
  const {unreadCounts}=await import('./notification-settings.js');
  const roles=env.ACS_MANAGER_MFA_REQUIRED==='1'&&!active.enrolled?[]:(active.roles?.split(',')||[]);
  const badge=(await unreadCounts(env.DB,{userId:user,communityApproved:Boolean(active.community),roles,admin:roles.includes('administrator')})).deviceTotal;
  const truncate=(value,n)=>[...String(value||'')].slice(0,n).join('');
  // APNs and FCM receive readable payloads. Keep chat previews, pastoral
  // requests and staff details inside the authenticated app.
  const chat=/^#(?:messages|direct-message)(?:\/|$)/.test(message.path);
  const publicAlert=/^#(?:announcements|play|events|bible|reading|home|morning-revival)(?:[/?]|$)/.test(message.path);
  const alert=publicAlert?{title:truncate(message.title||'ACS',100),body:truncate(message.body,280)}:
    {title:'ACS',body:chat?'You have a new message.':'You have a new notification.'};
  const data={path:/^#[a-z0-9_?&=.%/:-]{1,320}$/i.test(message.path)?message.path:'#notifications',account:user};
  if(message.inboxId&&/^[a-z0-9:-]{1,180}$/i.test(message.inboxId))data.inboxId=message.inboxId;
  const tag=message.tag?encode64(await crypto.subtle.digest('SHA-256',encoder.encode(message.tag))):undefined;
  const headers={'content-type':'application/json',authorization:'Bearer '+bearer};
  let url,body;
  if(fcm){
    url='https://fcm.googleapis.com/v1/projects/'+c.project_id+'/messages:send';
    body={message:{token,notification:alert,data,android:{priority:'HIGH',ttl:ttl+'s',
      notification:{channel_id:'acs_updates',sound:'default',tag,notification_count:badge}}}};
  }else{
    url='https://'+(platform==='apns-dev'?'api.sandbox':'api')+'.push.apple.com/3/device/'+token;
    Object.assign(headers,{'apns-topic':topic,'apns-push-type':'alert','apns-priority':'10',
      'apns-expiration':String(Math.floor(Date.now()/1000)+ttl)});
    if(tag)headers['apns-collapse-id']=tag;
    body={aps:{alert,badge,sound:'default'},...data};
  }
  const response=await request(fetcher,url,{headers,body:JSON.stringify(body)});
  if(response.ok){await response.body?.cancel();return 'accepted';}
  const detail=await response.json().catch(()=>null);
  const gone=fcm?detail?.error?.details?.some(d=>d.errorCode==='UNREGISTERED'):
    ['Unregistered','BadDeviceToken','DeviceTokenNotForTopic'].includes(detail?.reason);
  if(gone){
    await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=? AND created=? AND native_session IS NOT NULL').bind(endpoint,user,created).run();
    return 'expired';
  }
  if(response.status===401||detail?.reason==='ExpiredProviderToken'){
    credentials.delete(fcm?'fcm':'apns');
    throw new PushProviderError(503);
  }
  throw new PushProviderError(response.status,response.headers.get('Retry-After'));
}
