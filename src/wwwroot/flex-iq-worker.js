import {fmDiscriminatorAudio} from './fm-baseband.js';

self.onmessage=({data:{iq,rate,center,offsetHz}})=>{
  try{
    const {audio,delaySeconds}=fmDiscriminatorAudio({iq,rate,center},offsetHz,22050);
    const pcm=new ArrayBuffer(audio.length*2),view=new DataView(pcm);
    for(let i=0;i<audio.length;i++){
      const sample=Math.round(Math.max(-1,Math.min(1,audio[i]))*32767);
      view.setInt16(2*i,sample,true);
    }
    self.postMessage({pcm,delaySeconds},[pcm]);
  }catch(e){self.postMessage({error:e.message});}
};
