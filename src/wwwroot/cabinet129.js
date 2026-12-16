// Short, local cabinet sounds. The device route is read again before each stroke.
function impulse(ctx,dial){
  const rate=ctx.sampleRate,buffer=ctx.createBuffer(1,Math.ceil(rate*(dial ? .026:.058)),rate);
  const wave=buffer.getChannelData(0);
  for(let i=0;i<wave.length;i++){
    const t=i/rate,u=t-.009;
    const attack=(Math.random()*2-1)*.37*Math.exp(-t*1250);
    const body=Math.sin(t*2*Math.PI*(dial?1350:690))*.4*Math.exp(-t*240);
    const spring=dial||u<0?0:.25*Math.sin(u*2*Math.PI*335)*Math.exp(-u*140);
    wave[i]=attack+body+spring;
  }
  return buffer;
}
export function cabinet129(level,route){
  let ctx,last=-Infinity,idle,busy=false;
  const buffers=new Map();
  function stop(){
    clearTimeout(idle);
    const old=ctx;ctx=null;buffers.clear();
    if(old&&old.state!=='closed')void old.close().catch(()=>{});
  }
  async function play(dial=false){
    const now=performance.now();
    if(!level()||busy||now-last<(dial?60:35)||document.hidden)return;
    last=now;busy=true;
    try{
      const audio=ctx??=new AudioContext();
      clearTimeout(idle);idle=setTimeout(stop,30000);
      if(audio.state!=='running')await audio.resume();
      if(audio!==ctx)return;
      await route(audio);
      if(audio!==ctx||!level()||document.hidden||performance.now()-now>250)return;
      if(!buffers.has(dial))buffers.set(dial,impulse(audio,dial));
      const src=audio.createBufferSource(),gain=audio.createGain();
      src.buffer=buffers.get(dial);gain.gain.value=level()*(dial ? .11:.21);
      src.connect(gain).connect(audio.destination);
      src.start();
    }catch{stop();}finally{busy=false;}
  }
  return {play,stop};
}
export function warmup129(){
  if(matchMedia('(prefers-reduced-motion: reduce)').matches||document.hidden)return;
  const brand=document.querySelector('#station>.title>span');
  brand?.animate([{color:'#957048',textShadow:'none'},{color:'#ffe3ac',textShadow:'0 0 12px #fab436'}, {color:'#fff',textShadow:'none'}],{duration:1200});
  document.querySelectorAll('#navigation [data-go]').forEach((b,i)=>{
    b.animate([{boxShadow:'none'},{boxShadow:'inset 0 0 12px #ffc16c99'},{boxShadow:'none'}],{duration:420,delay:i*50});
  });
}
