import {prepareAviationIq,prepareVdl2Iq} from './vdl2-iq.js';

self.onmessage=({data:{iq,rate,offsetHz,format}})=>{
  try{
    const result=format?prepareAviationIq(iq,rate,offsetHz,format):prepareVdl2Iq(iq,rate,offsetHz);
    self.postMessage({result},[result.data.buffer]);
  }catch(error){self.postMessage({error:error.message});}
};
