export function receiveSchedule(jobs,draft){
  const intervals=[];
  const expired=[];
  const candidates=[...jobs.filter(job=>job.kind==='receive'&&['waiting','running'].includes(job.state)),
    ...(draft?[{...draft,id:'draft',state:'draft'}]:[])];
  for(const item of candidates){
    const start=Date.parse(item.due),rx=item.receiver;
    const duration=Number.isFinite(rx?.segmentSeconds)?rx.segmentSeconds*1000:rx?.milliseconds;
    if(!Number.isFinite(start)||!Number.isFinite(duration)||duration<=0)continue;
    const deadline=Date.parse(rx.deadline);
    const finish=Number.isFinite(deadline)?Math.min(start+duration,deadline):start+duration;
    const row={id:item.id,state:item.state,start,finish,requestedMs:duration,source:rx.source,
      frequencyHz:rx.frequency,label:rx.label??'',conflicts:[]};
    if(finish<=start)expired.push(row);
    else intervals.push(row);
  }
  intervals.sort((a,b)=>a.start-b.start||a.finish-b.finish);
  for(const [index,first] of intervals.entries()){
    for(let next=index+1;next<intervals.length&&intervals[next].start<first.finish;next++){
      const other=intervals[next];
      first.conflicts.push(other.id);other.conflicts.push(first.id);
    }
  }
  return {intervals,expired};
}
