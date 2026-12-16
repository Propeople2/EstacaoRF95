import {scanIeee154} from './ieee154.js';

self.onmessage=({data})=>{
  try{self.postMessage({result:scanIeee154({iq:new Int8Array(data.buffer),rate:data.rate,center:data.center},data.channel)});}
  catch(error){self.postMessage({error:error.message});}
};
