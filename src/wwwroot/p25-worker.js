import {inspectP25Packed} from './p25-nid.js';
import {inspectP25Audio,p25AudioRate} from './p25-audio.js';
import {fmDiscriminatorAudio} from './fm-baseband.js';
import {readAudioPcm} from './sstv.js';
import {readP25Control} from './p25-control.js';

self.onmessage=({data})=>{
  try {
    const {buffer,options}=data,selection=options.selection;
    let result;
    if(options.control)result={control:readP25Control(new Uint8Array(buffer))};
    else if(selection){
      const {audio,delaySeconds}=fmDiscriminatorAudio({iq:new Int8Array(buffer),rate:selection.rate,
        center:selection.center},selection.offsetHz,p25AudioRate);
      result=inspectP25Audio(audio);
      const utc=Date.parse(selection.windowUtc);
      for(const row of [...result.frames,...(result.control?.rows??[])]){
        row.seconds+=delaySeconds;
        const relative=Math.round(row.seconds*selection.rate);
        row.sourceSample=selection.firstSample+relative;
        row.utc=Number.isFinite(utc)?new Date(utc+relative*1000/selection.rate).toISOString():null;
      }
      result.selection=selection;
    }else if(options.audio)result=inspectP25Audio(readAudioPcm(buffer,60,p25AudioRate).samples);
    else result=inspectP25Packed(new Uint8Array(buffer),options);
    self.postMessage({result});
  }
  catch(error){self.postMessage({error:error.message});}
};
