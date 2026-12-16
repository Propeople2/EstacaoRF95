import {evaluateChannelSweep} from './channel-sweep.js';

self.onmessage=({data})=>{
  try{
    const result=evaluateChannelSweep(data,(row,done,total)=>self.postMessage({row,done,total}));
    self.postMessage({result});
  }catch(error){self.postMessage({error:error.message});}
};
