import {readNxdnFrames} from './nxdn-sacch.js';
import {readNxdnIq} from './nxdn-iq.js';

self.onmessage=({data})=>{
  try{self.postMessage({result:data.iq?readNxdnIq(data,data.offsetHz,data.baud):readNxdnFrames(new Uint8Array(data))});}
  catch(error){self.postMessage({error:error.message});}
};
