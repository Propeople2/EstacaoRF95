import {inspectModulation} from './modulation-inspector.js';

self.onmessage=({data})=>{
  try{self.postMessage({result:inspectModulation(data)});}
  catch(error){self.postMessage({error:error.message});}
};
