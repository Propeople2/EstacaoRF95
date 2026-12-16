export function coverageSectors(passes,start,end,now,staleSeconds,count=16){
  const size=passes[0]?.trace.length||0;
  const last=new Float64Array(size).fill(NaN);
  let remaining=size;
  for(const {trace,time} of passes){
    if(!Number.isFinite(time)||trace.length!==size)continue;
    for(let index=0;index<size;index++){
      if(Number.isNaN(last[index])&&Number.isFinite(trace[index])){
        last[index]=time;
        remaining--;
      }
    }
    if(remaining===0)break;
  }
  const sectors=Array.from({length:count},(_,index)=>({
    start:start+(end-start)*index/count,end:start+(end-start)*(index+1)/count,
    observed:0,fresh:0,bins:0,latest:null,oldest:null
  }));
  for(let index=0;index<size;index++){
    const sector=sectors[Math.floor((index+.5)*count/size)],time=last[index];
    sector.bins++;
    if(!Number.isFinite(time))continue;
    sector.observed++;
    if(now-time<staleSeconds*1000)sector.fresh++;
    sector.latest=sector.latest===null?time:Math.max(sector.latest,time);
    sector.oldest=sector.oldest===null?time:Math.min(sector.oldest,time);
  }
  return sectors;
}
