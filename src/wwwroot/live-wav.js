import {pcm16,wavHeader} from './signal.js';

export async function openLiveWav(writable,sampleRate,onStop){
  const rate=Math.round(sampleRate);
  if(!Number.isInteger(rate)||rate<8000||rate>192000)throw new Error('Taxa WAV inválida para a gravação.');
  await writable.write(wavHeader(rate,2,0));
  const maximumFrames=Math.floor((0xffffffff-36)/4);
  let pending=Promise.resolve(),closing=false,queued=0,written=0,error=null;

  function append(packet){
    if(closing||error||!packet.audio.length)return;
    const frames=packet.audio.length;
    if(Math.round(packet.sampleRate)!==rate||written+queued+frames>maximumFrames||queued+frames>rate*6){
      closing=true;
      const why=Math.round(packet.sampleRate)!==rate?'A taxa de áudio mudou.':
        written+queued+frames>maximumFrames?'O arquivo atingiu o limite do WAV RIFF.':'O disco atrasou mais de 6 s.';
      onStop(why);
      return;
    }
    const data=new ArrayBuffer(frames*4),view=new DataView(data);
    for(let i=0;i<frames;i++){
      const left=packet.audio[i],right=packet.right?.[i]??left;
      view.setInt16(4*i,pcm16(left),true);
      view.setInt16(4*i+2,pcm16(right),true);
    }
    queued+=frames;
    pending=pending.then(async()=>{
      if(error)return;
      await writable.write(data);
      written+=frames;
    }).catch(reason=>{
      error=reason;
      onStop(reason.message);
    }).finally(()=>{queued-=frames;});
  }

  async function finish(){
    closing=true;
    try{
      await pending;
      if(error)throw error;
      await writable.seek(0);
      await writable.write(wavHeader(rate,2,written));
      await writable.close();
      return {frames:written,rate,seconds:written/rate};
    }catch(reason){
      await writable.abort().catch(()=>{});
      throw reason;
    }
  }
  return {append,finish,drain:()=>pending,get seconds(){return written/rate;}};
}
