import {inspectTransportStream} from './transport-stream.js';

self.onmessage=async({data})=>{
  try{
    const bytes=new Uint8Array(await data.file.arrayBuffer());
    const result=inspectTransportStream(bytes);
    let stills=[];
    try{
      const {findIntra137}=await import('./tv-intra137.js');
      stills=findIntra137(bytes,result);
    }catch{ /* Preserve the TS report even when optional frame extraction fails. */ }
    self.postMessage({result,stills},stills.map(s=>s.data.buffer));
  }catch(error){self.postMessage({error:error.message});}
};
