import {runReceivePlan} from './dsp-output.js';
import {runMergeGraph} from './dsp-merge-graph.js';

self.addEventListener('message',({data:{input,plan}})=>{
  try {
    const result=plan?.mergeGraph?runMergeGraph(input,plan.mergeGraph):runReceivePlan(input,plan);
    const transfer=[];
    for(const route of [result,result.branch]){
      if(!route)continue;
      transfer.push(route.iq.buffer);
      const audio=route.terminal?.audio;
      if(audio?.audio)transfer.push(audio.audio.buffer);
      if(audio?.right)transfer.push(audio.right.buffer);
    }
    self.postMessage({result},transfer);
  }catch(error){self.postMessage({error:error.message});}
});
