export const sensorChannelModes=['Nexus · rtl_433','Prologue · rtl_433'];

// Close an OOK burst only after the inter-message silence. Keep an unfinished
// burst across worker messages, but never across a lost sample or retune.
export async function readSensorChannel(previous,data){
  const {iq,first,end,rate,frequencyHz,mode,segment,token}=data;
  const profile=mode===sensorChannelModes[0]?'nexus':'prologue';
  const continuous=previous?.end===first&&previous.rate===rate&&previous.frequencyHz===frequencyHz&&
    previous.mode===mode&&previous.segment===segment;
  const state=continuous?previous:{rate,frequencyHz,mode,segment,parts:[],length:0,quiet:0,discard:false};
  const missingBefore=previous?Math.max(0,first-previous.end):0;
  const gap=Math.ceil(.012*rate),limit=Math.min(8_000_000,2*rate),frames=[];
  let start=state.length?0:-1,oversize=0;
  function append(stop){
    if(start>=0&&stop>start)state.parts.push(iq.slice(2*start,2*stop));
  }
  async function complete(last){
    const body=new Int8Array(state.length*2);
    let pos=0;
    for(const part of state.parts){body.set(part,pos);pos+=part.length;}
    const params=new URLSearchParams({rate,frequency:frequencyHz,profile});
    const response=await fetch('/api/decode/sensors?'+params,{method:'POST',headers:{'X-RF95-Token':token},body});
    if(!response.ok)throw Error('rtl_433 · '+((await response.json()).error??response.status));
    const result=await response.json();
    for(const event of result.decoded)frames.push({firstSample:state.first,endSampleExclusive:last,event,
      label:event.model+' · '+event.id+' · '+event.temperature_C+' °C'});
  }
  for(let n=0;n<iq.length/2;n++){
    const power=iq[2*n]**2+iq[2*n+1]**2;
    if(start<0&&!state.discard&&power<256)continue;
    if(start<0&&!state.discard){start=n;state.first=first+n;}
    state.quiet=power<256?state.quiet+1:0;
    if(!state.discard&&++state.length>limit){
      state.parts=[];state.length=0;state.discard=true;start=-1;oversize++;
    }
    if(state.quiet<gap)continue;
    if(!state.discard){
      append(n+1);
      await complete(first+n+1);
    }
    state.parts=[];state.length=0;state.discard=false;state.quiet=0;start=-1;
  }
  append(iq.length/2);state.end=end;
  const labels=frames.map(f=>f.label);
  if(oversize)labels.push(oversize+' rajada(s) acima do limite de 2 s');
  if(state.length)labels.push('Rajada incompleta · '+state.length+' pares');
  if(!labels.length)labels.push('Sem leitura '+profile);
  return {state,result:{first,end,mode,segment,missingBefore,oversize,unfinishedSamples:state.length,
    accepted:frames.length,frames,text:labels.join(' · ')}};
}
