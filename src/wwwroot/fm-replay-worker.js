import {decodeRds} from './rds.js';
import {demodulate} from './signal.js';

self.onmessage=({data:{capture,offsetHz,widthHz}})=>{
  try{
    const {station,evidence}=decodeRds(capture,{offsetHz});
    const audio=demodulate(capture,'WFM',{offsetHz,channelWidth:widthHz,bandwidth:15000,stereo:true});
    self.postMessage({station,evidence,audio},audio.right?[audio.audio.buffer,audio.right.buffer]:[audio.audio.buffer]);
  }catch(error){self.postMessage({error:error.message});}
};