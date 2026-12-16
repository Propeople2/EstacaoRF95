export function iqWindow(rate, clock=Date.now) {
  let count=0, origin=null, event=null;
  const history=[];
  const toSamples=ms=>Math.round(ms*rate/1000);
  const timeAt=sample=>new Date(origin+sample*1000/rate).toISOString();

  function extract(start,end) {
    const first=Math.max(start,history[0]?.start??count);
    const last=Math.min(end,count);
    if(last<=first)return null;
    const iq=new Int8Array((last-first)*2);
    for(const block of history){
      const from=Math.max(first,block.start), to=Math.min(last,block.end);
      if(to>from)iq.set(block.iq.subarray((from-block.start)*2,(to-block.start)*2),(from-first)*2);
    }
    return {iq,time:timeAt(first),firstSample:first};
  }

  function finish() {
    if(!event)return null;
    const {start,end,trigger}=event;
    event=null;
    const capture=extract(start,end);
    if(!capture||trigger>=count)return null;
    return {...capture,triggerSample:trigger-capture.firstSample,complete:count>=end};
  }

  function push(iq, trigger) {
    const samples=Math.floor(iq.length/2);
    if(!samples)return null;
    origin??=clock()-samples*1000/rate;
    const start=count;
    count+=samples;
    history.push({start,end:count,iq});
    if(trigger&&!event)event={start:Math.max(0,start-toSamples(trigger.preMs)),
      trigger:start,end:count+toSamples(trigger.postMs)};
    const keep=Math.min(count-toSamples(900),event?.start??count);
    while(history[0]?.end<=keep)history.shift();
    return event&&count>=event.end?finish():null;
  }

  return {push,finish,cancel(){event=null},latest:ms=>extract(Math.max(0,count-toSamples(ms)),count),
    get pending(){return event!==null}};
}
