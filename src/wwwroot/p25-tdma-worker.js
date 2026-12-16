import {readTdmaIq} from './p25-tdma-iq.js';
self.onmessage=({data})=>{
  try{self.postMessage({result:readTdmaIq(data)});}
  catch(error){self.postMessage({error:error.message});}
};
