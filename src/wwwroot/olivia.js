import {audioPcmRange,openAudioPcm} from './sstv.js';
import {filterTones,tonePowers} from './mfsk16.js';

const rate=8000;
export const oliviaProfiles=['4/125','4/250','8/250','8/500','16/500','16/1000','32/1000'];
export const contestiaProfiles=[
  '4/125','4/250','4/500','4/1000','4/2000','8/125','8/250','8/500','8/1000','8/2000',
  '16/250','16/500','16/1000','16/2000','32/1000','32/2000','64/500','64/1000','64/2000'
];
export function oliviaMinimumSeconds(profile,family='Olivia'){
  const [tones,bandwidth]=profile.split('/').map(Number);
  return (family==='Contestia'?32:64)*tones/bandwidth;
}
const degray=Array.from({length:64},(_,gray)=>{
  let value=0;
  for(let bits=gray;bits;bits>>>=1)value^=bits;
  return value;
});
const signs=(size,mask)=>Array.from({length:size},(_,bit)=>(mask>>BigInt(bit))&1n?-1:1);
const codes={
  Olivia:{size:64,rotation:13,sign:signs(64,0xe257e6d0291574ecn)},
  Contestia:{size:32,rotation:5,sign:signs(32,0xedb88320n)}
};

function hadamard(values){
  for(let width=1;width<values.length;width*=2){
    for(let group=0;group<values.length;group+=width*2){
      for(let point=group;point<group+width;point++){
        const a=values[point],b=values[point+width];
        values[point]=a+b;
        values[point+width]=b-a;
      }
    }
  }
}

export function readOliviaBlock(soft,first,lanes,codebook=codes.Olivia){
  const blockSize=codebook.size;
  const decoded=[];
  for(let lane=0;lane<lanes;lane++){
    const values=Float64Array.from({length:blockSize},(_,time)=>{
      const bit=soft[(first+time)*lanes+(lane+time)%lanes];
      return bit*codebook.sign[(lane*codebook.rotation+time)%blockSize];
    });
    let scale=0,power=0;
    for(const value of values){scale+=Math.abs(value);power+=value*value;}
    hadamard(values);
    let peak=0;
    for(let index=1;index<values.length;index++)if(Math.abs(values[index])>Math.abs(values[peak]))peak=index;
    const effective=power?scale*scale/power:0;
    decoded.push({code:peak+(values[peak]<0?blockSize:0),confidence:effective>=blockSize*7/16?Math.abs(values[peak])/scale:0});
  }
  const mean=decoded.reduce((sum,entry)=>sum+entry.confidence,0)/lanes;
  const weakest=Math.min(...decoded.map(entry=>entry.confidence));
  return {decoded,mean,weakest};
}

function lineTiming(samples,symbolSamples,lowHz,spacing,tones){
  const count=Math.floor(samples.length/symbolSamples)-2,probes=Math.min(68,count);
  const positions=Array.from({length:probes},(_,index)=>Math.floor(index*count/probes)*symbolSamples);
  let best={phase:0,shift:0,score:0};
  const energy=new Float64Array(samples.length+1);
  for(let index=0;index<samples.length;index++)energy[index+1]=energy[index]+samples[index]**2;
  const evaluate=(phase,shift)=>{
    const filters=filterTones(lowHz+shift,spacing,tones);
    let score=0,active=0;
    for(const sample of positions){
      const first=sample+phase,raw=energy[first+symbolSamples]-energy[first];
      if(raw<.003)continue;
      const powers=tonePowers(samples,first,filters,symbolSamples);
      const largest=Math.max(...powers),sum=powers.reduce((a,b)=>a+b,0);
      if(sum>0)score+=largest/sum;
      active++;
    }
    if(active&&score/active>best.score)best={phase,shift,score:score/active};
  };
  for(let phase=0;phase<symbolSamples;phase+=Math.max(1,symbolSamples/8)){
    for(let step=-4;step<=4;step++)evaluate(phase,step*spacing/8);
  }
  const coarse=best;
  const phaseIncrement=Math.max(1,Math.floor(symbolSamples/32));
  for(let phase=-3;phase<=3;phase++){
    for(let step=-3;step<=3;step++)evaluate((coarse.phase+phase*phaseIncrement+symbolSamples)%symbolSamples,
      coarse.shift+step*spacing/32);
  }
  return best;
}

function oliviaSymbols(samples,phase,filters,symbolSamples,lanes,reverse){
  const count=Math.floor((samples.length-phase)/symbolSamples),tones=filters.length;
  const soft=new Float32Array(count*lanes),trace=[];
  for(let symbol=0;symbol<count;symbol++){
    const first=phase+symbol*symbolSamples,powers=tonePowers(samples,first,filters,symbolSamples);
    let peak=0,total=0;
    for(let tone=0;tone<tones;tone++){
      if(powers[tone]>powers[peak])peak=tone;
      total+=powers[tone];
    }
    const valid=total>0.002*symbolSamples;
    if(valid){
      const powersByTone=powers.map(power=>power**1.5);
      const weight=powersByTone.reduce((sum,value)=>sum+value,0);
      for(let tone=0;tone<tones;tone++){
        const code=degray[reverse?tones-1-tone:tone],probability=powersByTone[tone]/weight;
        for(let lane=0;lane<lanes;lane++)soft[symbol*lanes+lane]+=code&(1<<lane)?-probability:probability;
      }
    }
    trace.push({seconds:first/rate,tone:valid?peak:null,concentration:valid?powers[peak]/total:0});
  }
  return {soft,trace,count};
}

function findBlockPhase(soft,count,lanes,codebook){
  const blockSize=codebook.size;
  let best={first:0,score:0};
  for(let first=0;first<blockSize;first++){
    let score=0;
    for(let index=first;index+blockSize<=count;index+=blockSize){
      const block=readOliviaBlock(soft,index,lanes,codebook);
      if(block.mean>=.53&&block.weakest>=.42)score+=block.mean**2;
    }
    if(score>best.score)best={first,score};
  }
  return best;
}

export function decodeOlivia(samples,{profile='16/500',centerHz=1500,reverse=false,family='Olivia'}={}){
  if(!Object.hasOwn(codes,family))throw Error('Família de modulação desconhecida.');
  const codebook=codes[family],blockSize=codebook.size;
  if(!(family==='Contestia'?contestiaProfiles:oliviaProfiles).includes(profile))throw new Error('Escolha um perfil '+family+' disponível.');
  const [tones,bandwidth]=profile.split('/').map(Number),lanes=Math.log2(tones);
  const spacing=bandwidth/tones,symbolSamples=rate/spacing,lowHz=centerHz-(tones-1)*spacing/2;
  if(!Number.isFinite(centerHz)||lowHz<100||lowHz+(tones-1)*spacing>3400)
    throw new Error('Ajuste o centro de áudio para manter todos os tons na faixa de 100 a 3.400 Hz.');
  if(samples.length<symbolSamples*blockSize)throw new Error('Selecione áudio que caiba pelo menos um bloco '+family+'.');
  const {phase,shift}=lineTiming(samples,symbolSamples,lowHz,spacing,tones);
  const {soft,trace,count}=oliviaSymbols(samples,phase,filterTones(lowHz+shift,spacing,tones),symbolSamples,lanes,reverse);
  const {first,score}=findBlockPhase(soft,count,lanes,codebook),blocks=[],characters=[];
  if(score){
    for(let position=first;position+blockSize<=count;position+=blockSize){
      const block=readOliviaBlock(soft,position,lanes,codebook),seconds=(phase+position*symbolSamples)/rate;
      const valid=block.mean>=.53&&block.weakest>=.42;
      let symbols='';
      if(valid){
        for(const entry of block.decoded){
          let code=entry.code;
          if(family==='Contestia'&&code)code=code===59?32:code===60?13:code===61?8:code+32;
          if(code===8)characters.pop();
          else if([9,10,13].includes(code)||code>=32&&code<127){
            const value=String.fromCharCode(code);
            characters.push(value);symbols+=value;
          }
        }
      }
      blocks.push({seconds,valid,mean:block.mean,weakest:block.weakest,symbols});
    }
  }
  return {family,profile,tones,spacing,centerHz,frequencyOffset:shift,reverse,phaseSeconds:phase/rate,blockPhase:first,
    trace,blocks,text:characters.join('').replace(/\r\n?/g,'\n')};
}

export function decodeOliviaWave(buffer,options={}){
  const sliced=options.duration!==undefined;
  const {start=0,duration=180}=options;
  if(!Number.isFinite(start)||start<0||!Number.isFinite(duration)||duration<1||duration>180)
    throw new Error('Selecione um início válido e uma duração de 1 a 180 segundos.');
  const pcm=openAudioPcm(buffer,sliced?Infinity:180,2,{allowUnsigned8:true});
  const first=Math.round(start*pcm.rate),last=Math.min(pcm.frames,first+Math.round(duration*pcm.rate));
  if(first>=last)throw new Error('Selecione um trecho dentro do WAV.');
  const result=decodeOlivia(audioPcmRange(pcm,rate,first,last).samples,options);
  return {...result,waveStart:first/pcm.rate,waveDuration:(last-first)/pcm.rate};
}
