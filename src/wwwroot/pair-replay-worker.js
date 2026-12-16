import {complexMixer} from './complex-resampler.js';

const rate=384000,passbandHz=125000,trimFrames=384;

self.onmessage=({data:pair})=>{
  try{
    const frequency=pair.clips[0].frequency;
    const end=Math.min(...pair.clips.map(clip=>Math.floor(clip.pairs*rate/clip.rate)))-trimFrames;
    if(end<=trimFrames)throw Error('O par está curto demais para converter.');
    const clips=pair.clips.map(clip=>{
      const source=Uint8Array.from(atob(clip.iq),value=>value.charCodeAt(0));
      const iq=new Int8Array(2*end);
      const convert=complexMixer(clip.rate,frequency-clip.frequency,rate,passbandHz,Math.ceil(clip.rate/48000));
      convert(new Int8Array(source.buffer),0,clip.pairs,iq,trimFrames,end);
      const {iq:encoded,...original}=clip;
      return {iq:iq.slice(2*trimFrames),rate,frequency:frequency/1e6,sampleSynchronizationVerified:false,
        source:clip.name+' · par '+pair.id.slice(0,8),fromFile:true,time:null,
        firstSample:trimFrames,dualReplay:{id:pair.id,raw:original,derived:{rate,frequency,passbandHz,trimFrames}}};
    });
    self.postMessage({clips},clips.map(clip=>clip.iq.buffer));
  }catch(error){self.postMessage({error:error.message});}
};
