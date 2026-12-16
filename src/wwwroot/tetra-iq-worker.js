import {readBschIq,readTetraTestVoice} from './tetra-iq.js';
self.onmessage=({data})=>{
  try{self.postMessage({result:data.testVoice?readTetraTestVoice(data):readBschIq(data)});}
  catch(error){self.postMessage({error:error.message});}
};
