// ASRI SELCAL designator table and ICAO Annex 10, Vol. III, Part II, chapter 3.
const tones=[
  ['A',312.6],['B',346.7],['C',384.6],['D',426.6],['E',473.2],['F',524.8],['G',582.1],['H',645.7],
  ['J',716.1],['K',794.3],['L',881],['M',977.2],['P',1083.9],['Q',1202.3],['R',1333.5],['S',1479.1],
  ['T',329.2],['U',365.2],['V',405],['W',449.3],['X',498.3],['Y',552.7],['Z',613.1],['1',680],
  ['2',754.2],['3',836.6],['4',927.9],['5',1029.2],['6',1141.6],['7',1266.2],['8',1404.4],['9',1557.8]
];

function tonePowers(window,bank){
  const scores=[];
  for(const tone of bank){
    let delay1=0,delay2=0;
    for(const sample of window){
      const next=sample+tone.coefficient*delay1-delay2;
      delay2=delay1;delay1=next;
    }
    scores.push({...tone,power:delay1*delay1+delay2*delay2-tone.coefficient*delay1*delay2});
  }
  return scores.sort((a,b)=>b.power-a.power);
}

export function decodeSelcal({samples,rate},extended=true){
  if(!(samples instanceof Float32Array)||!Number.isInteger(rate)||rate<6000||rate>96000||
    samples.length<rate*1.55||samples.length>rate*120)throw new Error('Abra WAV PCM com 1,55 a 120 s de áudio útil.');
  const size=Math.round(rate*.125),hop=Math.round(rate*.025);
  const bank=tones.slice(0,extended?32:16).map(([key,hz],index)=>({key,hz,index,
    coefficient:2*Math.cos(2*Math.PI*hz/rate)}));
  const weights=Float64Array.from({length:size},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/(size-1)));
  const weightSum=weights.reduce((total,value)=>total+value,0);
  const energyScale=2/(weightSum*weightSum);
  const window=new Float64Array(size);
  const pulses=[],powerTrace=[];
  let active=null;
  const finish=()=>{
    if(!active)return;
    const {first,last,tones,frames,clarity,balance}=active;
    pulses.push({start:Math.max(0,(first-hop/2)/rate),end:Math.min(samples.length/rate,(last+hop/2)/rate),
      tones,clarity:clarity/frames,balanceDb:balance/frames});
    active=null;
  };
  for(let start=0;start+size<=samples.length;start+=hop){
    let sum=0,squared=0;
    for(let i=0;i<size;i++){
      const sample=samples[start+i],weight=weights[i];
      sum+=sample*weight;squared+=sample*sample*weight;
      window[i]=sample*weight;
    }
    const energy=Math.max(0,squared/weightSum-(sum/weightSum)**2);
    const at=start+Math.floor(size/2);
    powerTrace.push({seconds:at/rate,rms:Math.sqrt(energy)});
    if(energy<.000005){if(active&&at-active.last>hop)finish();continue;}
    const [first,next,third]=tonePowers(window,bank);
    const clarity=(first.power+next.power)*energyScale/energy;
    if(clarity<.70||next.power<first.power*.1||next.power<third.power*3.2){
      if(active&&at-active.last>hop)finish();
      continue;
    }
    const pair=[first,next].sort((a,b)=>a.index-b.index).map(({key,hz})=>({key,hz}));
    const key=pair.map(tone=>tone.key).join('');
    if(active&&(active.key!==key||at-active.last>2*hop))finish();
    if(!active)active={key,first:at,last:at,tones:pair,frames:0,clarity:0,balance:0};
    active.last=at;
    active.frames++;
    active.clarity+=Math.min(1,clarity);
    active.balance+=10*Math.log10(first.power/next.power);
  }
  finish();
  const candidates=pulses.filter(pulse=>pulse.end-pulse.start>=.68&&pulse.end-pulse.start<=1.33);
  const calls=[];
  for(let i=0;i+1<candidates.length;i++){
    const first=candidates[i],second=candidates[i+1],gap=second.start-first.end;
    const letters=[...first.tones,...second.tones].map(tone=>tone.key);
    if(gap<.07||gap>.35||new Set(letters).size!==4)continue;
    calls.push({code:letters.slice(0,2).join('')+'-'+letters.slice(2).join(''),start:first.start,end:second.end,
      gap,first,second,extended:[...first.tones,...second.tones].some(tone=>tones.findIndex(([key])=>key===tone.key)>=16)});
    i++;
  }
  return {rate,duration:samples.length/rate,extended,frameMs:hop*1000/rate,calls,candidates,powerTrace};
}
