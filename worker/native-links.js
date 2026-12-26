const appId='app.atlcs.students';

export function nativeAssociation(path,env){
  const headers={'Cache-Control':'public, max-age=300'};
  if(path==='/.well-known/apple-app-site-association'){
    const prefix=env.ACS_APP_ID_PREFIX;
    if(/^[A-Z0-9]{10}$/.test(prefix??'')){
      return Response.json({applinks:{details:[{appIDs:[prefix+'.'+appId],components:[{'/':'/','#':'?*'},{'/':'/index.html','#':'?*'}]}]}},{headers});
    }
  }else if(path==='/.well-known/assetlinks.json'){
    const fingerprints=(env.ACS_ANDROID_SHA256||'').split(',').map(value=>value.trim().toUpperCase());
    if(fingerprints.every(value=>/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(value))){
      return Response.json([{relation:['delegate_permission/common.handle_all_urls'],
        target:{namespace:'android_app',package_name:appId,sha256_cert_fingerprints:fingerprints}}],{headers});
    }
  }
  return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
}
