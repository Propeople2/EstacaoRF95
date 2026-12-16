// Broadcast FM discovery uses the same 88.1–107.9 MHz raster as the dial.
// Look for local maxima, not connected regions above the noise floor. Two
// adjacent stations can share one such region. Audio verification is separate.
function pass(frame){
  const bins=[],values=frame?.values??[],step=20e6/values.length;
  for(let i=0;i<values.length;i++){
    if(frame.covered&&!frame.covered[i]||!Number.isFinite(values[i]))continue;
    const hz=frame.centersHz?frame.centersHz[i]:88e6+(i+.5)*step;
    if(!Number.isFinite(hz)||hz<88e6||hz>=108e6)continue;
    const width=Number.isFinite(frame.widthsHz?.[i])?frame.widthsHz[i]:step;
    bins.push({hz,level:values[i],radius:Math.min(25000,Math.max(0,width/2))});
  }
  if(!bins.length)return null;
  bins.sort((a,b)=>a.hz-b.hz);
  const levels=bins.map(b=>b.level).sort((a,b)=>a-b);
  const floor=levels[Math.floor(levels.length*.35)];
  const spread=floor-levels[Math.floor(levels.length*.10)];
  const threshold=floor+Math.max(9,Math.min(15,3*spread));
  const peaks=new Map();
  for(let i=0;i<bins.length;i++){
    const left=bins[i],{level}=left;
    if(level<threshold)continue;
    const start=i;
    while(i+1<bins.length&&bins[i+1].level===level&&
      bins[i+1].hz-bins[i].hz<=bins[i].radius+bins[i+1].radius+1)i++;
    const right=bins[i];
    let maximum=true;
    for(let j=start-1;j>=0&&left.hz-bins[j].hz<=60000;j--){
      if(bins[j].level>level){maximum=false;break}
    }
    if(!maximum)continue;
    for(let j=i+1;j<bins.length&&bins[j].hz-right.hz<=60000;j++){
      if(bins[j].level>level){maximum=false;break}
    }
    if(!maximum)continue;
    // A clipped plateau can cover several channel centers. Its left edge
    // alone is not a reliable tuning frequency.
    const lo=left.hz-left.radius,hi=right.hz+right.radius;
    const first=Math.max(0,Math.ceil((lo-88100000)/200000));
    const last=Math.min(99,Math.floor((hi-88100000)/200000));
    if(first<=last){
      for(let n=first;n<=last;n++){
        const target=88100000+n*200000;
        peaks.set(target,Math.max(peaks.get(target)??-Infinity,level));
      }
      continue;
    }
    const hz=(lo+hi)/2,radius=(hi-lo)/2;
    // If a measurement straddles a channel boundary, verify both possible
    // centers. Merely touching a boundary does not establish coverage.
    const index=Math.floor((hz-88e6)/200000);
    for(let n=Math.max(0,index-1);n<=Math.min(99,index+1);n++){
      const target=88100000+n*200000;
      if(n!==index&&Math.abs(hz-target)>=100000+radius)continue;
      peaks.set(target,Math.max(peaks.get(target)??-Infinity,level));
    }
  }
  return peaks;
}

export function fmCandidates(first,second){
  const a=pass(first),b=pass(second);
  if(!a||!b)return null;
  const list=[];
  for(const [hz,level] of a){
    if(b.has(hz))list.push({frequency:hz/1e6,count:2,level:level+b.get(hz)});
  }
  return list.sort((x,y)=>y.level-x.level||x.frequency-y.frequency);
}
