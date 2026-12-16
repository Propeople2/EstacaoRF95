import {cwCarrierOffset,demodulate,demodulatePair} from './signal.js';

self.addEventListener('message', ({data:{capture,mode,options,dual,secondary,measureCarrier}}) => {
  if(measureCarrier!==undefined){
    try{self.postMessage({offset:cwCarrierOffset(capture,measureCarrier)});}
    catch(error){self.postMessage({error:error.message});}
    return;
  }
  const audio=dual?demodulatePair(capture,mode,options,secondary):demodulate(capture,mode,options);
  const buffers=[audio.audio.buffer];
  if(audio.right)buffers.push(audio.right.buffer);
  self.postMessage(audio,buffers);
});
