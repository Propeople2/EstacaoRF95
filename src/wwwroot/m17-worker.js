import {inspectM17} from './m17.js';
import {inspectM17Baseband,inspectM17Iq,m17AudioRate} from './m17-baseband.js';
import {readSstvWave} from './sstv.js';

self.addEventListener('message',({data})=>{
  try{
    const result=data.format==='wave'?inspectM17Baseband(readSstvWave(data.buffer,120,m17AudioRate)):
      data.format==='iq'?inspectM17Iq({iq:new Int8Array(data.buffer),rate:data.rate,center:data.center},data.offsetHz):
        inspectM17(new Uint8Array(data.buffer),data.format);
    self.postMessage({result});
  }
  catch(error){self.postMessage({error:error.message});}
});
