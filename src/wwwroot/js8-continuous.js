// UTC is represented in 12 kHz sample ticks so block boundaries never round a timestamp.
export function collectWindows(length,complete,discard){
  let next=null,start=null,buffer=null,lastLost=null;
  return function receive(first,block){
    if(!block.length)return;
    if(next!==null && first>next){
      // Several discontinuities may invalidate the same UTC slot.
      const from=Math.floor(next/length),through=Math.floor((first-1)/length);
      const unseen=lastLost===null?from:Math.max(from,lastLost+1);
      if(through>=unseen)discard(through-unseen+1);
      lastLost=through;
      buffer=null;
    }
    let offset=Math.max(0,(next??first)-first);
    while(offset<block.length){
      const tick=first+offset,position=tick%length;
      const count=Math.min(length-position,block.length-offset);
      if(position===0){start=tick;buffer=new Int16Array(length);}
      if(buffer)buffer.set(block.subarray(offset,offset+count),position);
      if(position+count===length && buffer){complete(start,buffer);buffer=null;}
      offset+=count;
    }
    next=Math.max(next??first,first+block.length);
  };
}

export async function audioInput(receive,ended,deviceId=''){
  const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:false,
    noiseSuppression:false,autoGainControl:false,...(deviceId?{deviceId:{exact:deviceId}}:{})},video:false});
  const track=stream.getAudioTracks()[0];
  let ctx,node,closed=false;
  function interrupt(message){
    if(closed)return;
    close();
    ended(message);
  }
  const suspended=()=>interrupt('Entrada suspensa pela fonte. Inicie novamente quando o áudio voltar.');
  function available(){
    if(closed)return false;
    if(!track||track.readyState!=='live')interrupt('Entrada desconectada.');
    else if(track.muted)suspended();
    return !closed;
  }
  function close(){
    if(closed)return;
    closed=true;
    if(track){track.onmute=null;track.onended=null;}
    if(node){node.port.onmessage=null;node.onprocessorerror=null;}
    if(ctx)ctx.onstatechange=null;
    stream.getTracks().forEach(t=>t.stop());
    node?.disconnect();
    if(ctx && ctx.state!=='closed')void ctx.close();
  }
  try{
    if(!available())return close;
    track.onmute=suspended;
    track.onended=()=>interrupt('Entrada desconectada.');
    ctx=new AudioContext({sampleRate:12000});
    await ctx.audioWorklet.addModule(new URL('./js8-pcm-input.js',import.meta.url));
    if(!available())return close;
    await ctx.resume();
    if(!available())return close;
    const epoch=Math.round((Date.now()/1000-ctx.currentTime)*12000);
    node=new AudioWorkletNode(ctx,'js8-pcm-input');
    ctx.createMediaStreamSource(stream).connect(node);
    node.connect(ctx.destination); // The processor's output is silent.
    node.port.onmessage=({data})=>{if(available())receive(epoch+data.frame,data.block);};
    ctx.onstatechange=()=>{if(!closed && ctx.state!=='running')interrupt('Relógio de áudio interrompido.');};
    node.onprocessorerror=()=>interrupt('Processador de áudio interrompido.');
    return close;
  }catch(error){close();throw error;}
}

// Four UTC slots on a deterministic clock. The third deliberately loses a block.
export function syntheticInput(receive,finished){
  const symbols='0623541432544202210025156572001337051502364356526463510777777777777771142506413';
  const length=72000,base=Date.UTC(2026,0,1)*12;
  let cursor=0,phase=0;
  const timer=setInterval(()=>{
    if(cursor>=4*length){clearInterval(timer);finished();return;}
    const size=Math.min(4093,4*length-cursor),block=new Int16Array(size);
    for(let i=0;i<size;i++){
      const frame=(cursor+i)%length-1200,index=Math.floor(frame/600);
      if(index>=0 && index<symbols.length){
        phase+=2*Math.PI*(1400+Number(symbols[index])*20)/12000;
        block[i]=Math.round(8500*Math.sin(phase));
      }
    }
    if(!(cursor>=2*length+8000 && cursor<2*length+12093)){
      receive(base+cursor,block);
      receive(base+cursor,block); // Repeated delivery must not repeat a decoded slot.
    }
    cursor+=size;
  },20);
  return ()=>clearInterval(timer);
}
