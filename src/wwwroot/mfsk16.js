import {mfskCharacters} from './mfsk-varicode.js';
import {audioPcmRange,openAudioPcm} from './sstv.js';

const audioRate=8000;
// Symbol lengths, bit widths and diagonal depths used by the fldigi profiles.
export const mfskProfiles={
  MFSK8:{symbolSamples:1024,lanes:5,depth:5},
  MFSK16:{symbolSamples:512,lanes:4,depth:10},
  MFSK32:{symbolSamples:256,lanes:4,depth:10},
  MFSK64:{symbolSamples:128,lanes:4,depth:10}
};
export function mfskMinimumSeconds(mode){
  const {lanes,depth,symbolSamples}=mfskProfiles[mode];
  return ((lanes-1)*depth+14)*symbolSamples/audioRate;
}
const gray=Array.from({length:32},(_,tone)=>tone^(tone>>1));
const parity=Uint8Array.from({length:128},(_,value)=>value.toString(2).replaceAll('0','').length&1);
const outputA=parity.map((_,register)=>parity[register&0x6d]);
const outputB=parity.map((_,register)=>parity[register&0x4f]);
const windowsDecoder=new TextDecoder('windows-1252');

export function filterTones(lowHz,spacing,tones){
  return Array.from({length:tones},(_,tone)=>2*Math.cos(2*Math.PI*(lowHz+tone*spacing)/audioRate));
}
export function tonePowers(samples,first,filters,symbolSamples){
  return filters.map(coefficient=>{
    let last=0,prior=0;
    for(let index=first;index<first+symbolSamples;index++){
      const value=samples[index]+coefficient*last-prior;
      prior=last;last=value;
    }
    return Math.max(0,last*last+prior*prior-coefficient*last*prior);
  });
}
function dominant(powers){
  let tone=0,runnerUp=0;
  for(let index=1;index<powers.length;index++){
    if(powers[index]>powers[tone]){runnerUp=powers[tone];tone=index;}
    else runnerUp=Math.max(runnerUp,powers[index]);
  }
  return {tone,peak:powers[tone],gap:powers[tone]-runnerUp};
}
function alignment(samples,energy,lowHz,symbolSamples,tones){
  const count=Math.floor(samples.length/symbolSamples)-2;
  const probeCount=Math.min(48,count),spacing=audioRate/symbolSamples,driftStep=spacing/8;
  const probes=Array.from({length:probeCount},(_,index)=>Math.floor(index*count/probeCount)*symbolSamples);
  let best={phase:0,offset:0,score:-Infinity};
  const evaluate=(phase,offset)=>{
    const filters=filterTones(lowHz+offset,spacing,tones);
    let score=0,active=0;
    for(const probe of probes){
      const from=probe+phase,norm=(energy[from+symbolSamples]-energy[from])*symbolSamples/2;
      if(norm<.1)continue;
      score+=dominant(tonePowers(samples,from,filters,symbolSamples)).gap/norm;
      active++;
    }
    if(active&&score/active>best.score)best={phase,offset,score:score/active};
  };
  for(let phase=0;phase<symbolSamples;phase+=symbolSamples/8){
    for(let step=-3;step<=3;step++)evaluate(phase,step*driftStep);
  }
  const coarse=best;
  for(let phase=-3;phase<=3;phase++){
    for(let step=-3;step<=3;step++)
      evaluate((coarse.phase+phase*symbolSamples/32+symbolSamples)%symbolSamples,coarse.offset+step*driftStep/4);
  }
  return best;
}
function softBits(powers,reverse,lanes){
  const tones=powers.length;
  const normalization=Math.max(1e-12,...powers);
  return Array.from({length:lanes},(_,lane)=>{
    let zero=0,one=0;
    for(let tone=0;tone<tones;tone++){
      const bits=gray[reverse?tones-1-tone:tone];
      if(bits&(1<<(lanes-1-lane)))one=Math.max(one,powers[tone]);
      else zero=Math.max(zero,powers[tone]);
    }
    return (one-zero)/normalization;
  });
}
export function undoInterleave(symbols,lanes,depth){
  const length=symbols.length-(lanes-1)*depth;
  return Float64Array.from({length:length*lanes},(_,index)=>{
    const lane=index%lanes;
    return symbols[Math.floor(index/lanes)+depth*lane][lane];
  });
}
export function decodeFec(soft,offset){
  const count=Math.floor((soft.length-offset)/2),states=64;
  let previous=new Float64Array(states),next=new Float64Array(states);
  const routes=new Uint8Array(count*states);
  for(let time=0;time<count;time++){
    const a=soft[time*2+offset],b=soft[time*2+offset+1];
    for(let state=0;state<states;state++){
      const older=state|64;
      const score=register=>a*(2*outputA[register]-1)+b*(2*outputB[register]-1);
      const first=previous[state>>1]+score(state),second=previous[older>>1]+score(older);
      const selected=second>first;
      next[state]=selected?second:first;
      routes[time*states+state]=(selected?older:state)>>1;
    }
    [previous,next]=[next,previous];
  }
  const maximum=Math.max(...previous),bits=new Uint8Array(count);
  let state=previous.indexOf(maximum),changes=0,reliable=0;
  for(let time=count-1;time>=0;time--){
    const predecessor=routes[time*states+state],register=(predecessor<<1)|(state&1);
    const a=soft[time*2+offset],b=soft[time*2+offset+1];
    reliable+=Number(a!==0)+Number(b!==0);
    changes+=Number(a!==0&&Number(a>0)!==outputA[register])+Number(b!==0&&Number(b>0)!==outputB[register]);
    bits[time]=state&1;
    state=predecessor;
  }
  return {bits,changes,reliable,score:maximum/Math.max(1,reliable),offset};
}
function readText(bits,firstSymbol,phase,{lanes,symbolSamples}){
  let word=0,invalid=0,controls=0,length=0;
  const characters=[];
  for(let index=0;index<bits.length;index++){
    const bit=bits[index];
    if(bit&&word&&(word&3)===0){
      const code=mfskCharacters.get(word);
      if(code===undefined)invalid++;
      else if(code===8)characters.pop();
      else if([9,10,13].includes(code)||code>=32&&code!==127){
        characters.push({text:windowsDecoder.decode(Uint8Array.of(code)),
          seconds:(phase+(firstSymbol+Math.floor(index*2/lanes))*symbolSamples)/audioRate});
      }else controls++;
      word=0;length=0;
    }
    if(bit||word){
      word=(word<<1)|bit;
      if(++length>12){word=0;length=0;}
    }
  }
  return {characters,text:characters.map(item=>item.text).join('').replace(/\r\n?/g,'\n'),invalid,controls};
}

export function decodeMfsk(samples,{mode='MFSK16',centerHz=1500,reverse=false}={}){
  if(!Object.hasOwn(mfskProfiles,mode))throw new Error('Escolha um perfil MFSK do terminal.');
  const profile=mfskProfiles[mode],{symbolSamples,lanes,depth}=profile;
  const tones=2**lanes,spacing=audioRate/symbolSamples;
  const minimumSymbols=(lanes-1)*depth+14,lowHz=centerHz-spacing*(tones-1)/2;
  if(!Number.isFinite(centerHz)||lowHz<100||lowHz+(tones-1)*spacing>3400)
    throw new Error('Ajuste o centro para que os tons de '+mode+' fiquem entre 100 e 3.400 Hz.');
  if(samples.length<symbolSamples*minimumSymbols)
    throw new Error('Escolha um trecho de pelo menos '+mfskMinimumSeconds(mode).toFixed(3)+' s para '+mode+'.');
  const energy=new Float64Array(samples.length+1);
  for(let index=0;index<samples.length;index++)energy[index+1]=energy[index]+samples[index]**2;
  const timing=alignment(samples,energy,lowHz,symbolSamples,tones);
  const {phase,offset}=timing,filters=filterTones(lowHz+offset,spacing,tones),trace=[],decisions=[];
  const erasure=new Float64Array(lanes);
  for(let from=phase;from+symbolSamples<=samples.length;from+=symbolSamples){
    const norm=(energy[from+symbolSamples]-energy[from])*symbolSamples/2;
    const powers=tonePowers(samples,from,filters,symbolSamples);
    const {tone,peak,gap}=dominant(powers);
    const quality=norm>0?gap/norm:0;
    const signal=norm>.12&&quality>=.18;
    trace.push({seconds:from/audioRate,tone:signal?tone:null,confidence:quality,
      rms:Math.sqrt(Math.max(0,(energy[from+symbolSamples]-energy[from])/symbolSamples))});
    decisions.push(signal?softBits(powers,reverse,lanes).map(bit=>bit*Math.min(1,Math.max(0,peak/norm))):erasure);
  }
  const first=trace.findIndex(point=>point.tone!==null),last=trace.findLastIndex(point=>point.tone!==null);
  const distinct=new Set(trace.map(point=>point.tone).filter(tone=>tone!==null)).size;
  const base={trace,mode,tones,baud:spacing,centerHz,offsetHz:offset,phaseSeconds:phase/audioRate,reverse,distinct};
  if(first<0||last-first+1<minimumSymbols||distinct<4)return {...base,text:'',problem:'Sem sequência '+mode+' suficiente no canal escolhido.'};
  const stream=undoInterleave(decisions.slice(first,last+1),lanes,depth);
  const aligned=decodeFec(stream,0),shifted=decodeFec(stream,1);
  const decoded=shifted.score>aligned.score?shifted:aligned;
  if(decoded.reliable<24||decoded.changes/decoded.reliable>.10)
    return {...base,text:'',problem:'A sequência não passou pela verificação de consistência do FEC.'};
  return {...base,...readText(decoded.bits,first,phase,profile),encodedBits:decoded.reliable,corrected:decoded.changes,
    pairOffset:decoded.offset,problem:''};
}

export function decodeMfskWave(buffer,options={}){
  const pcm=openAudioPcm(buffer,Infinity,2,{allowUnsigned8:true});
  const {start=0,duration=180}=options;
  if(!Number.isFinite(start)||start<0||!Number.isFinite(duration)||duration<1||duration>180)
    throw new Error('Informe um início válido e uma duração de 1 a 180 s.');
  const first=Math.round(start*pcm.rate),last=Math.min(pcm.frames,first+Math.round(duration*pcm.rate));
  if(first>=last)throw new Error('O início está fora do arquivo WAV.');
  const {samples}=audioPcmRange(pcm,audioRate,first,last);
  return {...decodeMfsk(samples,options),waveStart:first/pcm.rate,waveDuration:(last-first)/pcm.rate};
}
