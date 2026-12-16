import {inspectYsfBinary,inspectYsfAudio,inspectYsfIq,ysfAudioRate} from './ysf.js';
import {readAudioPcm} from './sstv.js';

self.onmessage=({data})=>{
  try{
    const {buffer,iq,wave}=data;
    const result=iq?inspectYsfIq({iq:new Int8Array(buffer),rate:iq.rate,center:iq.center},iq.offset):wave?
      inspectYsfAudio(readAudioPcm(buffer,120,ysfAudioRate).samples):inspectYsfBinary(new Uint8Array(buffer));
    self.postMessage({result});
  }catch(error){self.postMessage({error:error.message});}
};
