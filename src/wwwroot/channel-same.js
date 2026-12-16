import {fmDiscriminatorAudio} from './fm-baseband.js';
import {readSameRecords} from './same.js';

const audioRate=25000,symbol=48;
const waves=[3,4].map(cycles=>Array.from({length:symbol},(_,i)=>{
  const a=2*Math.PI*i*cycles/symbol;return [Math.cos(a),Math.sin(a)];
}));

function bursts(audio){
  const energies=waves.map(wave=>{
    const p=new Float32Array(audio.length);let re=0,im=0;
    for(let i=0;i<audio.length;i++){
      const [c,s]=wave[i%symbol],delta=audio[i]-(i>=symbol?audio[i-symbol]:0);
      re+=delta*c;im+=delta*s;
      if(i>=symbol-1)p[i-symbol+1]=re*re+im*im;
    }
    return p;
  });
  const found=[];
  for(let phase=0;phase<symbol;phase+=6){
    let shift=0,previous=-100,run=0,reading=false,text='',start=0,confidence=0;
    for(let clock=phase,bit=0;clock+symbol+5<audio.length;clock+=symbol,bit++){
      const i=Math.round(clock);
      const a=energies[0][i],b=energies[1][i],total=a+b;
      if(total<.00005){shift=0;run=0;previous=-100;reading=false;continue;}
      if(i>=5){
        const tone=b>a?1:0;
        const margin=k=>energies[tone][k]-energies[1-tone][k];
        clock+=Math.max(-2,Math.min(2,4*(margin(i+5)-margin(i-5))/total));
      }
      shift=(shift>>>1)|(b>a?128:0);
      if(shift===171&&(!reading||!text.length)&&(run<8||(bit-previous)%8===0)){
        run=bit-previous===8?run+1:1;previous=bit;
        if(run>=8){reading=true;text='';start=i-(run*8-1)*symbol;confidence=0;}
        continue;
      }
      if(!reading||(bit-previous)%8)continue;
      if(shift<32||shift>126||text.length>=275){reading=false;continue;}
      text+=String.fromCharCode(shift);confidence+=Math.abs(a-b)/total;
      if(text.length<=5&&!('ZCZC-'.startsWith(text)||'NNNN'.startsWith(text))){reading=false;continue;}
      if(text==='NNNN'||text.endsWith('-')&&text.length>=40){
        const [record]=readSameRecords([text]);
        if(!record||record.kind==='header'&&!record.issue)continue;
        const match={...record,start,end:i+symbol,confidence};
        const duplicate=found.findIndex(f=>Math.abs(f.end-match.end)<2*symbol);
        if(duplicate<0)found.push(match);
        else if(found[duplicate].confidence<confidence)found[duplicate]=match;
        reading=false;
      }
    }
  }
  return found.sort((a,b)=>a.end-b.end);
}

export function readSameChannel(previous,data){
  const {iq,first,end,rate,frequencyHz,mode,segment}=data;
  if(rate<32000||rate>192000)throw Error('SAME requer um canal FM centrado de 32 a 192 kS/s.');
  const continuous=previous&&previous.end===first&&previous.segment===segment&&previous.rate===rate&&previous.frequencyHz===frequencyHz;
  const tail=continuous?previous.tail:new Int8Array();
  const joined=new Int8Array(tail.length+iq.length);joined.set(tail);joined.set(iq,tail.length);
  const base=first-tail.length/2;
  const {audio,delaySeconds}=fmDiscriminatorAudio({iq:joined,rate,center:frequencyHz},0,audioRate);
  let last=continuous?previous.last:-Infinity;
  const frames=[];
  for(const r of bursts(audio)){
    const absolute=t=>Math.round(base+(t/audioRate+delaySeconds)*rate);
    const endSampleExclusive=absolute(r.end);
    if(endSampleExclusive<=last+Math.ceil(rate*.003))continue;
    frames.push({kind:r.kind,raw:r.raw,firstSample:Math.max(base,absolute(r.start)),endSampleExclusive,
      ...(r.kind==='header'?{originator:r.originator,event:r.event,areas:r.areas,issue:r.issue,durationMinutes:r.durationMinutes,station:r.station}:{})});
    last=endSampleExclusive;
  }
  return {state:{tail:joined.slice(-2*rate*5),last,end,segment,rate,frequencyHz},
    result:{first,end,mode,segment,missingBefore:previous?Math.max(0,first-previous.end):0,frames,accepted:frames.length,
      text:frames.map(f=>'Cópia SAME · '+f.raw).join(' / ')}};
}
