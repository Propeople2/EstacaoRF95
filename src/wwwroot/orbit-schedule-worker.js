import {planOverlaps,scheduledPasses} from './orbit.js';

self.onmessage=({data:{items,station,hours,mask,sectors,calculatedAt}})=>{
  try{
    const passes=[];
    for(const item of items){
      passes.push(...scheduledPasses({...item,mask,sectors,calculatedAt},station,hours));
      self.postMessage({progress:item.sat.name});
    }
    self.postMessage({passes:planOverlaps(passes,calculatedAt+hours*3600000)});
  }catch(error){self.postMessage({error:error.message});}
};
