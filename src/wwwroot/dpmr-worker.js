import {readDpmrIq} from './dpmr-iq.js';
self.onmessage=({data})=>{
  try{self.postMessage({result:readDpmrIq(data)});}
  catch(error){self.postMessage({error:error.message});}
};
