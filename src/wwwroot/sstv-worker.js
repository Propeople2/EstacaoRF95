import {decodeSstv,martinExample,maxSstvSeconds,readSstvWave} from './sstv.js';
import {decodeFax,faxExample} from './wefax.js';
import {demodulate,wav} from './signal.js';

self.addEventListener('message',({data})=>{
  try{
    const fax=Boolean(data.fax);
    const channel=data.channel;
    const file=channel?wav(demodulate({iq:new Int8Array(data.file),rate:channel.rate},channel.sideband,
      {offsetHz:channel.offsetHz,bandwidth:9500,channelWidth:12000})):data.file;
    const audio=file?readSstvWave(file,fax?900:maxSstvSeconds):
      fax?faxExample(data.fax.demoPhasing,data.fax.demoClock):martinExample(data.demoVis);
    const result=fax?decodeFax(audio,data.fax):decodeSstv(audio);
    self.postMessage({result},[result.pixels.buffer]);
  }catch(error){
    self.postMessage({error:error.message});
  }
});
