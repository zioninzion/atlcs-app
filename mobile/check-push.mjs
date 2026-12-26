// Report missing release inputs without printing keys, tokens or account details.
import {readFileSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const read=path=>readFileSync(path,'utf8');
function check(ok,label){
  console.log(ok?'OK     ':'MISSING',label);
  if(!ok)process.exitCode=1;
}
const {appId}=JSON.parse(read('capacitor.config.json'));
const project=read('ios/App/App.xcodeproj/project.pbxproj');
check(appId==='app.atlcs.students'&&project.includes('PRODUCT_BUNDLE_IDENTIFIER = '+appId+';')&&
  read('android/app/build.gradle').includes('applicationId "'+appId+'"')&&
  read('../worker/native-push.js').includes("const topic='"+appId+"'"),'Matching Worker topic and app identifiers');
check(project.includes('CODE_SIGN_ENTITLEMENTS = App/App.entitlements;')&&read('ios/App/App/App.entitlements').includes('aps-environment'),'APNs entitlement');
check(/DEVELOPMENT_TEAM = [A-Z0-9]{10};/.test(project)||/^[A-Z0-9]{10}$/.test(process.env.DEVELOPMENT_TEAM||''),'Apple signing team in Xcode or DEVELOPMENT_TEAM');
let signed=false;
try{signed=/[1-9]\d* valid identities/.test(execFileSync('security',['find-identity','-v','-p','codesigning'],{encoding:'utf8'}));}catch{}
check(signed,'Local code signing identity');
let firebase=false;
try{
  const file=JSON.parse(read('android/app/google-services.json'));
  firebase=file.project_info.project_id&&file.client.some(c=>c.client_info.android_client_info.package_name===appId&&c.client_info.mobilesdk_app_id&&c.api_key?.[0]?.current_key);
}catch{}
check(firebase,'Android Firebase client for '+appId);
check(project.includes('CODE_SIGN_ENTITLEMENTS = App/Release.entitlements;')&&
  read('ios/App/App/Release.entitlements').includes('<string>production</string>')&&
  ['App','Release'].every(name=>read('ios/App/App/'+name+'.entitlements').includes('applinks:atlcs.app')),
  'Production APNs and associated domains');
check(/^[A-Z0-9]{10}$/.test(process.env.ACS_APP_ID_PREFIX||''),'Apple App ID prefix for domain association');
check((process.env.ACS_ANDROID_SHA256||'').split(',').every(value=>/^(?:[0-9a-f]{2}:){31}[0-9a-f]{2}$/i.test(value.trim())),
  'Play app signing fingerprint for domain association');
check(['ACS_KEYSTORE','ACS_STORE_PASSWORD','ACS_KEY_ALIAS','ACS_KEY_PASSWORD'].every(name=>process.env[name])&&
  process.env.ACS_KEYSTORE.startsWith('/')&&existsSync(process.env.ACS_KEYSTORE),'Android upload signing configuration');
check(existsSync('../drizzle/0211_message_outlines.sql'),'Message outline migration in checkout');
check(existsSync('../drizzle/0210_native_push.sql'),'Native registration migration in checkout');
try{
  const list=JSON.parse(execFileSync('npx',['--yes','wrangler@4.170.0','secret','list','--config','wrangler.toml','--format','json'],
    {cwd:'..',encoding:'utf8',timeout:45000,stdio:['ignore','pipe','pipe']}));
  for(const name of ['ACS_APNS','ACS_FCM'])check(list.some(item=>item.name===name),'Worker secret '+name);
}catch{check(false,'Access to Worker binding names');}
console.log('This checks configuration presence only. Verify signed entitlements, delivery and taps on both physical devices.');
