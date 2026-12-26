import {execFileSync,spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {cpSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const [platform,device]=process.argv.slice(2);
const ios=platform==='ios';
if (!(ios ? /^[0-9a-f-]{36}$/i : /^emulator-\d+$/).test(device) || !['android','ios'].includes(platform))
  throw Error('Specify ios with a booted simulator UUID or android with an emulator serial');
const root=fileURLToPath(new URL('../',import.meta.url));
const temp=mkdtempSync(join(tmpdir(),'acs-session-'));
const appId='app.atlcs.students.fixture'+randomUUID().slice(0,8);
const email='session-'+randomUUID()+'@example.invalid',password=randomUUID()+'Aa1!';
const run=(cmd,...args)=>execFileSync(cmd,args,{cwd:temp,stdio:'inherit',timeout:240000});
const adb=(...args)=>run('adb','-s',device,...args);
const sim=(...args)=>run('xcrun','simctl',...args);
const listen=async server=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return server.address().port;
};
const probe=createServer();
const port=await listen(probe);
await new Promise(resolve=>probe.close(resolve));
const base='http://127.0.0.1:'+port;
const events=[];
const reports=createServer((req,res)=>{
  if(req.method==='POST')events.push(req.url.slice(1));
  res.end('{}');
});
const reportPort=await listen(reports);
const preview=spawn(process.execPath,['scripts/preview.mjs'],{cwd:join(root,'..'),stdio:'inherit',
  env:{PATH:process.env.PATH,HOME:process.env.HOME,ATLCS_PORT:String(port),ATLCS_PREVIEW_DB:join(temp,'test.sqlite')}});
const ports=[port,reportPort];
let installed=false;
try {
  for(let i=0;i<150;i++){
    if(preview.exitCode!==null)throw Error('Preview stopped');
    if(await fetch(base+'/api/profile').then(r=>r.ok,()=>false))break;
    await delay(200);
  }
  const register=await fetch(base+'/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({name:'Mobile fixture',email,password})});
  if(!register.ok)throw Error('Registration failed '+register.status);
  symlinkSync(join(root,'node_modules'),join(temp,'node_modules'));
  cpSync(join(root,platform),join(temp,platform),{recursive:true,verbatimSymlinks:true,
    filter:path=>!/(^|\/)(build|\.gradle|\.idea|xcuserdata)$/.test(path)});
  const edit=(path,from,to)=>{
    const file=join(temp,path),source=readFileSync(file,'utf8');
    if(!source.includes(from))throw Error('Missing test substitution in '+path);
    writeFileSync(file,source.replaceAll(from,to));
  };
  const assets=ios?'ios/App/App/public':'android/app/src/main/assets/public';
  const script=readFileSync(join(root,'tests/session-browser.js'),'utf8');
  edit(assets+'/mobile.js','https://atlcs.app',base);
  edit(assets+'/mobile.js','const startup=',`const REPORT_URL='http://127.0.0.1:${reportPort}', TEST_EMAIL='${email}', TEST_PASSWORD='${password}';\n${script}\nconst startup=`);
  if(ios){
    edit('ios/App/App.xcodeproj/project.pbxproj','app.atlcs.students',appId);
    run('xcodebuild','-quiet','-project','ios/App/App.xcodeproj','-scheme','App','-destination','id='+device,'-derivedDataPath','derived','build');
    sim('install',device,'derived/Build/Products/Debug-iphonesimulator/App.app');
  }else{
    // Use a separate application ID and synthetic Firebase resources. Never
    // reuse production configuration or contact FCM from this isolated test.
    writeFileSync(join(temp,'android/app/google-services.json'),JSON.stringify({
      project_info:{project_id:'acs-fixture',project_number:'123456789012'},
      client:[{client_info:{mobilesdk_app_id:'1:123456789012:android:0123456789abcdef',android_client_info:{package_name:appId}},
        api_key:[{current_key:'fixture-only'}]}],configuration_version:'1'
    }));
    edit('android/app/build.gradle','applicationId "app.atlcs.students"','applicationId "'+appId+'"');
    edit('android/app/src/main/AndroidManifest.xml','<application','<application android:usesCleartextTraffic="true"');
    if(process.env.ACS_TEST_RELEASE==='1'){
      // Exercise shrinking and bundle generation without signing or distributing the fixture.
      for(const name of ['ACS_KEYSTORE','ACS_STORE_PASSWORD','ACS_KEY_ALIAS','ACS_KEY_PASSWORD'])delete process.env[name];
      run('./android/gradlew','-p','android',':app:bundleRelease','--quiet');
      console.log('android isolated unsigned release bundle passed');
    }
    run('./android/gradlew','-p','android',':app:assembleDebug','--quiet');
    for(const p of ports)adb('reverse','tcp:'+p,'tcp:'+p);
    adb('install','android/app/build/outputs/apk/debug/app-debug.apk');
  }
  installed=true;
  for(const expected of ['restart','offline-complete','complete']){
    if(ios)sim('launch',device,appId);
    else {
      const extras=[];
      if(expected==='complete'){
        const db=new DatabaseSync(join(temp,'test.sqlite'),{readOnly:true});
        const {user_id}=db.prepare('SELECT user_id FROM accounts WHERE email=?').get(email);
        db.close();
        extras.push('--es','google.message_id','sample','--es','account',user_id,'--es','path',"'#more'");
      }
      adb('shell','am','start','-n',appId+'/app.atlcs.students.MainActivity',...extras);
    }
    for(let i=0;i<600&&!events.length;i++)await delay(200);
    if(!ios&&events[0]==='media-ready'){
      events.shift();
      const sessions=execFileSync('adb',['-s',device,'shell','dumpsys','media_session'],{encoding:'utf8'});
      if(!sessions.includes(appId)||!sessions.includes('ACS fixture'))throw Error('Missing Android media session');
      console.log('android native media session passed');
      for(let i=0;i<600&&!events.length;i++)await delay(200);
    }
    const result=events.shift();
    if(result!==expected)throw Error('Expected '+expected+', got '+(result||'timeout'));
    console.log(platform,result);
    if(expected!=='complete'){
      await delay(1500);
      if(ios)sim('terminate',device,appId);
      else adb('shell','am','force-stop',appId);
    }
  }
} finally {
  preview.kill();
  reports.close();
  if(!ios)for(const p of ports)try{adb('reverse','--remove','tcp:'+p);}catch{}
  try{if(installed)ios?sim('uninstall',device,appId):adb('uninstall',appId);}
  finally{rmSync(temp,{recursive:true,force:true});}
}
