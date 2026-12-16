import {scanRsidWave} from './rsid.js';
import {demodulate,wav} from './signal.js';

self.onmessage=({data:{buffer,options,iq}})=>{
  try{
    const audio=iq?wav(demodulate({iq:new Int8Array(buffer),rate:iq.rate},iq.sideband,
      {offsetHz:iq.offsetHz,bandwidth:9500,channelWidth:12000})):buffer;
    const result=scanRsidWave(audio,iq?{...options,start:0}:options,progress=>self.postMessage({progress}));
    if(iq){
      const start=iq.first/iq.rate;
      result.start+=start;
      for(const row of result.rows){
        row.seconds+=start;
        if(row.extended)row.extensionTime+=start;
        row.firstSample=iq.firstSample+Math.round((row.seconds-start)*iq.rate);
        row.radioHz=iq.tunedHz+(iq.sideband==='USB'?1:-1)*row.centerHz;
      }
    }
    self.postMessage({result});
  }catch(error){self.postMessage({error:error.message});}
};
