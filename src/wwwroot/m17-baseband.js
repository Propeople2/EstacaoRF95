import {inspectM17} from './m17.js';
import {fmDiscriminatorAudio} from './fm-baseband.js';

export const m17AudioRate=24000;
const samplesPerSymbol=5, symbolsPerFrame=192;
const syncPatterns=[
  [0x55f7,[3,3,3,3,-3,-3,3,-3]],
  [0xff5d,[-3,-3,-3,-3,3,3,-3,3]],
  [0x75ff,[3,-3,3,3,-3,-3,-3,-3]]
].map(([word,levels])=>{
  const mean=levels.reduce((sum,value)=>sum+value,0)/levels.length;
  const centered=levels.map(value=>value-mean);
  return {word,mean,centered,energy:centered.reduce((sum,value)=>sum+value*value,0)};
});

function matchedFilter(audio){
  const radius=4*samplesPerSymbol,rolloff=.5;
  const taps=Float64Array.from({length:radius*2+1},(_,index)=>{
    const t=(index-radius)/samplesPerSymbol;
    if(t===0)return 1-rolloff+4*rolloff/Math.PI;
    if(Math.abs(4*rolloff*t)===1){
      const angle=Math.PI/(4*rolloff);
      return rolloff*Math.SQRT1_2*((1+2/Math.PI)*Math.sin(angle)+(1-2/Math.PI)*Math.cos(angle));
    }
    return (Math.sin(Math.PI*t*(1-rolloff))+4*rolloff*t*Math.cos(Math.PI*t*(1+rolloff)))/
      (Math.PI*t*(1-(4*rolloff*t)**2));
  });
  const filtered=new Float32Array(audio.length);
  for(let offset=radius;offset<audio.length-radius;offset++){
    let value=0;
    for(let tap=0;tap<taps.length;tap++)value+=audio[offset-radius+tap]*taps[tap];
    filtered[offset]=value;
  }
  return filtered;
}

function fitSync(signal,offset,pattern,polarity=0){
  let sum=0,squares=0,cross=0;
  for(let index=0;index<8;index++){
    const value=signal[offset+index*samplesPerSymbol];
    sum+=value;
    squares+=value*value;
    cross+=value*pattern.centered[index];
  }
  const gain=cross/pattern.energy;
  if(Math.abs(gain)<.008||polarity&&Math.sign(gain)!==polarity)return null;
  const residual=Math.max(0,squares-sum*sum/8-gain*cross)/(gain*gain*8);
  if(residual>.32)return null;
  return {gain,dc:sum/8-gain*pattern.mean,residual,offset,word:pattern.word};
}

function physicalBytes(signal,sync){
  const frame=new Uint8Array(48);
  frame[0]=sync.word>>8;
  frame[1]=sync.word&255;
  for(let symbol=8;symbol<symbolsPerFrame;symbol++){
    const normalized=(signal[sync.offset+symbol*samplesPerSymbol]-sync.dc)/sync.gain;
    const dibit=(normalized<0?2:0)+(Math.abs(normalized)>=2?1:0);
    frame[symbol>>2]|=dibit<<(6-2*(symbol%4));
  }
  return frame;
}

export function inspectM17Baseband(audio){
  const filtered=matchedFilter(audio);
  const frameSamples=symbolsPerFrame*samplesPerSymbol,results=[],stream=[],packets=[],voices=[];
  const totals={LSF:0,Stream:0,Pacote:0,BERT:0,unknown:0,badCrc:0,badPacket:0};
  const end=filtered.length-frameSamples-20;
  for(let index=20;index<=end;index++){
    const sync=fitSync(filtered,index,syncPatterns[0]);
    if(!sync)continue;
    const initial=physicalBytes(filtered,sync);
    const first=inspectM17(initial,'air').rows[0];
    if(!first)continue;
    const frames=[initial],positions=[index];
    const key=first.mode==='Pacote'?'Pacote':'Stream';
    const following=syncPatterns[key==='Pacote'?2:1];
    let last=index;
    while(last+frameSamples+6<=end){
      let best=null;
      const expected=last+frameSamples;
      for(let position=expected-5;position<=expected+5;position++){
        const candidate=fitSync(filtered,position,following,Math.sign(sync.gain));
        if(candidate&&(!best||candidate.residual<best.residual))best=candidate;
      }
      if(!best)break;
      frames.push(physicalBytes(filtered,best));
      positions.push(best.offset);
      last=best.offset;
    }
    const combined=new Uint8Array(frames.length*48);
    for(const [frame,bytes] of frames.entries())combined.set(bytes,frame*48);
    const read=inspectM17(combined,'air');
    const fromSample=({offset,...row})=>({...row,seconds:positions[offset/48]/m17AudioRate});
    results.push(...read.rows.map(fromSample));
    stream.push(...read.stream.map(fromSample));
    packets.push(...read.packets.map(fromSample));
    voices.push(...read.voices.map(fromSample));
    for(const key of Object.keys(totals))totals[key]+=read.totals[key];
    index=last+frameSamples-1;
  }
  return {format:'wave',totals,rows:results,stream,packets,voices,
    frames:totals.LSF+totals.Stream+totals.Pacote+totals.BERT};
}

export function inspectM17Iq({iq,rate,center=100_000_000},offsetHz){
  if(!Number.isFinite(rate)||rate<32000||rate>20_000_000||iq.length%2||
    iq.length>8_000_000||iq.length/2/rate>120||
    !Number.isFinite(offsetHz)||Math.abs(offsetHz)+7000>rate*.45)
    throw new Error('O canal M17 precisa caber na janela de I/Q, com taxa de pelo menos 32 kS/s.');
  const {audio,delaySeconds:delay}=fmDiscriminatorAudio({iq,rate,center},offsetHz,m17AudioRate);
  const result=inspectM17Baseband(audio);
  const reference=items=>items.map(item=>({...item,seconds:item.seconds+delay}));
  return {...result,format:'iq',rows:reference(result.rows),stream:reference(result.stream),
    packets:reference(result.packets),voices:reference(result.voices)};
}
