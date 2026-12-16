import {inspectModeSIq,inspectModeSText} from './mode-s.js';

self.onmessage=({data})=>{
  try{
    const result=data.text!=null?inspectModeSText(data.text):
      inspectModeSIq(new Int8Array(data.buffer),data.selection.rate,data.selection.firstSample);
    self.postMessage({result});
  }catch(error){self.postMessage({error:error.message});}
};
