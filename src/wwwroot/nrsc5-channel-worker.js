import {prepareNrsc5File} from './nrsc5-channel.js';

self.onmessage=async ({data:{file,rate,offsetHz}})=>{
  try{
    const prepared=await prepareNrsc5File(file,rate,offsetHz);
    self.postMessage({buffer:prepared.buffer},[prepared.buffer]);
  }catch(error){self.postMessage({error:error.message});}
};
