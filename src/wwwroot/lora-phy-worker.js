import {analyzeLora} from './lora-phy.js';

self.onmessage=({data})=>{
  try {
    const result=analyzeLora({iq:new Int8Array(data.buffer),rate:data.rate,center:data.center},data.settings);
    self.postMessage({result});
  } catch(error){self.postMessage({error:error.message});}
};
