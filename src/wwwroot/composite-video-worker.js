import {decodeCompositeVideo,exampleCompositeVideo,detectFmVideo} from './composite-video.js';

self.addEventListener('message',({data})=>{
  try{
    const {buffer,options,iq}=data;
    let radio,samples;
    if(iq){
      const demodulated=detectFmVideo(iq,options);
      ({samples,...radio}=demodulated);
    }else samples=buffer?new Int8Array(buffer):exampleCompositeVideo(options.rate,options.standard,options.demoFields??2,options.demoColor);
    const result=decodeCompositeVideo(samples,options);
    if(radio)result.radio=radio;
    self.postMessage({result},result.preview.map(item=>item.pixels.buffer));
  }catch(error){
    self.postMessage({error:error.message});
  }
});
