// RF.peaks returns strength-ordered peaks. Matching must not depend on
// that order: a strong new carrier must not steal a closer, weaker match.
const epsilon=1e-10; // MHz rounding only
function nearest(row,list,tolerance){
  let index=-1,distance=Infinity;
  for(let i=0;i<list.length;i++){
    const delta=Math.abs(row.frequency-list[i].frequency);
    if(delta>tolerance+epsilon)continue;
    if(delta<distance-epsilon){
      distance=delta;
      index=i;
    }else if(Math.abs(delta-distance)<=epsilon){
      // Equidistant neighbors: no evidence for either attribution.
      index=-1;
    }
  }
  return index;
}

// Newest frame first. Require independent, reciprocal nearest matches
// against the actual frequency in the current sweep, never a drift chain.
// Score ranks repeatability and level, not protocol confidence or SNR.
export function persistentPeaks(frames,{toleranceMHz=.05,threshold=-90}={}){
  if(!Array.isArray(frames)||frames.length<2||!Number.isFinite(threshold)||
    !Number.isFinite(toleranceMHz)||toleranceMHz<0)return [];
  const valid=frame=>Array.isArray(frame)?frame.filter(row=>
    Number.isFinite(row?.frequency)&&Number.isFinite(row.level)&&row.level>=threshold):[];
  const current=valid(frames[0]),prior=frames.slice(1,3).map(valid);
  const results=[];
  current.forEach((row,i)=>{
    const levels=[row.level];
    for(const frame of prior){
      const j=nearest(row,frame,toleranceMHz);
      if(j>=0&&nearest(frame[j],current,toleranceMHz)===i)levels.push(frame[j].level);
    }
    const hits=levels.length;
    if(hits<2)return;
    const low=Math.min(...levels),spreadDb=Math.max(...levels)-low;
    const score=Math.round(20*hits+Math.min(25,low-threshold)+Math.max(0,15-spreadDb));
    results.push({...row,hits,spreadDb,score});
  });
  return results;
}
