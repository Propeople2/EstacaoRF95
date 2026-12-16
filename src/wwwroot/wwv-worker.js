import {readWwv,readWwvIq} from './wwv-clock.js';
self.onmessage=({data})=>{
  try{self.postMessage({result:data.iq?readWwvIq(data.buffer,data.rate,data.century):readWwv(data.buffer,data)});}
  catch(error){self.postMessage({error:error.message});}
};

