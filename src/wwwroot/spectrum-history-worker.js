import {spectrumHistory} from './spectrum-analyzer.js';

self.onmessage=({data})=>{
  try{
    const {buffer,metadata,plan}=data;
    self.postMessage({result:spectrumHistory({...metadata,iq:new Int8Array(buffer)},plan)});
  }catch(error){self.postMessage({error:error.message});}
};
