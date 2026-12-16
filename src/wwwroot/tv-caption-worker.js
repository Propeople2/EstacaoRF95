import {readTvCaptions} from './tv-captions.js';

self.onmessage=async({data})=>{
  try{
    const bytes=new Uint8Array(await data.file.slice(0,32*1024*1024).arrayBuffer());
    const result=readTvCaptions(bytes,data.transport,data.pid);
    self.postMessage({result:{...result,bytesRead:bytes.length,partial:bytes.length<data.file.size}});
  }catch(error){self.postMessage({error:error.message});}
};
