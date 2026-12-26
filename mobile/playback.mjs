export function androidPlayback(cap){
  let current;
  return {
    listen(handler){cap.addListener('ACSDevice','transport',handler);},
    update(title,audio){
      const playing=!audio.paused&&!audio.ended;
      if(!title||audio.ended||audio.error||!audio.src){
        if(!current)return;
        current=null;
      }else{
        if(!playing&&!current)return;
        current=title;
      }
      const data=current?{title,playing,position:Math.round(audio.currentTime*1000),
        duration:Number.isFinite(audio.duration)?Math.round(audio.duration*1000):-1,rate:audio.playbackRate}:{};
      cap.nativePromise('ACSDevice','playback',data).catch(()=>console.warn('Playback controls unavailable'));
    }
  };
}
