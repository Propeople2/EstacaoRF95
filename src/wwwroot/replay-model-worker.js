import {classifyReplayModel} from './replay-model.js';
import {inferReplaySelection} from './replay-inference.js';

self.onmessage=async({data})=>{
  try{
    if(data.classifier==='embedded'){
      const {embeddedReplayModel}=await import('./replay-embedded-model.js');
      self.postMessage({model:await inferReplaySelection(embeddedReplayModel,data)});
    }else self.postMessage({model:classifyReplayModel(data)});
  }
  catch(error){self.postMessage({error:error.message});}
};
