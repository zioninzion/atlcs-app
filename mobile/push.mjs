const plugin='PushNotifications';
const post=(data,method='POST')=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});

export function createPush(cap,account,api){
  const call=(method,options={})=>cap.nativePromise(plugin,method,options);
  const device=(method,options={})=>cap.nativePromise('ACSDevice',method,options);
  const listen=(event,handler)=>cap.addListener(plugin,event,handler);
  const preference='atlcs:account:'+account+':native-push';
  let platform,available=false,enabled=false,pending,waiting,view,error='';
  let permission='prompt',revision=0;
  const refreshAlerts=()=>window.dispatchEvent(new Event('acs-native-notification'));
  const optedIn=()=>localStorage.getItem(preference)==='yes';
  function render(){
    if(!view?.status.isConnected)return;
    const {status,enable,disable}=view;
    const blocked=permission==='denied';
    enable.hidden=enabled;
    disable.hidden=!enabled;
    view.test.hidden=!enabled;
    view.test.disabled=Boolean(pending)||!available;
    enable.disabled=Boolean(pending)||blocked||!available;
    disable.disabled=Boolean(pending);
    status.textContent=error||(pending?'Checking device notifications…':
      !available?'Push notifications are not configured for this build.':
      blocked?'Allow notifications for ACS in device settings.':
      enabled?'Push notifications are on for this device.':'Push notifications are off for this device.');
  }
  function serialize(work){
    if(pending)return pending;
    error='';
    pending=Promise.resolve().then(work).catch(e=>{
      error=e.message||'Could not update notification settings. Try again.';
    }).finally(()=>{pending=null;render();});
    render();
    return pending;
  }
  async function save(token){
    if(!available||!optedIn()||permission!=='granted')return;
    const current=revision;
    await api('push/native',post({account,platform,token}));
    if(current===revision){enabled=true;error='';render();}
  }
  listen('registration',({value})=>{
    if(waiting)waiting.resolve(value);
    else if(optedIn()&&enabled)void serialize(()=>save(value));
  });
  listen('registrationError',()=>waiting?.reject(Error('Device registration failed. Check your connection and try again.')));
  async function register(){
    if(platform==='fcm')await call('createChannel',{id:'acs_updates',name:'ACS notifications',importance:4,visibility:0});
    const token=new Promise((resolve,reject)=>{waiting={resolve,reject};});
    const timer=setTimeout(()=>waiting?.reject(Error('Device registration timed out. Try again.')),20000);
    try{
      const [value]=await Promise.all([token,call('register')]);
      await save(value);
    }finally{clearTimeout(timer);waiting=null;}
  }
  async function turnOff(){
    revision++;
    await api('push/native',post({account},'DELETE'));
    localStorage.setItem(preference,'no');
    enabled=false;
    if(platform==='fcm'||platform?.startsWith('apns'))await call('unregister').catch(()=>{});
    await clear();
  }
  const check=()=>serialize(async()=>{
    ({platform}=await device('configuration'));
    const config=await api('push/native');
    available=config.platforms.includes(platform);
    enabled=config.enabled;
    permission=(await call('checkPermissions')).receive;
    if(permission==='denied'&&enabled)return turnOff();
    if(enabled)localStorage.setItem(preference,'yes');
    if(available&&optedIn()&&permission==='granted')await register();
  });
  const enable=()=>serialize(async()=>{
    if(!available)return;
    permission=(await call('requestPermissions')).receive;
    if(permission!=='granted')return;
    localStorage.setItem(preference,'yes');
    await register();
  });
  function badge(count){
    if(cap.getPlatform()==='ios')return device('badge',{count});
    if(!count)return call('removeAllDeliveredNotifications');
  }
  async function clear(){
    await Promise.allSettled([call('removeAllDeliveredNotifications'),badge(0)]);
  }
  let lastOpen='',lastTime=0;
  function open(data){
    if(!account||data?.account!==account)return;
    const path=typeof data.path==='string'&&/^#[a-z][a-z0-9-]*(?:[/?][^#\s\\]*)?$/i.test(data.path)&&data.path.length<=320?data.path:'#notifications';
    const key=path+'|'+(data.inboxId||'');
    if(lastOpen===key&&Date.now()-lastTime<3000)return;
    lastOpen=key;lastTime=Date.now();
    window.dispatchEvent(new CustomEvent('acs-native-open',{detail:path}));
    if(typeof data.inboxId==='string'&&/^[a-z0-9:-]{1,180}$/i.test(data.inboxId)){
      void api('inbox/status',post({ids:[data.inboxId],read:true})).then(refreshAlerts,refreshAlerts);
    }else refreshAlerts();
  }
  return {
    start(){
      if(cap.getPlatform()==='ios')void device('launchAlert').then(open).catch(()=>{});
      if(!account){void clear();return;}
      listen('pushNotificationActionPerformed',action=>{
        if(action.actionId==='tap')open(action.notification?.data);
      });
      listen('pushNotificationReceived',notification=>{
        if(notification.data?.account===account)refreshAlerts();
      });
      window.addEventListener('online',check);
      document.addEventListener('visibilitychange',()=>{if(!document.hidden&&navigator.onLine)void check();});
      if(navigator.onLine)void check();
    },
    async offer(confirm,notice){
      await (pending||check());
      if(!available||enabled||permission==='denied'||localStorage.getItem(preference)==='no')return;
      if(await confirm('Receive ACS notifications on this device? You can choose which alerts to receive in Notification settings.',{label:'Enable notifications',cancelLabel:'Not now'})){
        await enable();
        if(error)notice(error);
      }
    },
    settings(controls){
      const test=document.createElement('button');
      test.type='button';
      test.className='button outline';
      test.textContent='Send test notification';
      test.onclick=async()=>{
        await serialize(()=>api('push/native',post({account,test:true})));
        if(!error)controls.status.textContent='Test accepted by the notification service. Check this device.';
      };
      controls.disable.before(test);
      view={...controls,test};
      view.enable.onclick=enable;
      view.disable.onclick=()=>serialize(turnOff);
      view.status.closest('section').querySelector('.section-note').textContent='Choose which alerts you receive below. Device settings also control banners and sounds.';
      render();
      void check();
    },
    badge,clear
  };
}
