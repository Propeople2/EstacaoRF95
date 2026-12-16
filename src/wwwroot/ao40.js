import {funcubeMissions,openFuncubeRs,readFuncube} from './funcube.js';

const parity=new Uint8Array(256);
for(let n=1;n<256;n++)parity[n]=parity[n>>1]^(n&1);
const branches=Array.from({length:128},(_,reg)=>(parity[reg&79]<<1)|(1^parity[reg&109]));
const sync=[];
for(let sr=127,i=0;i<65;i++){
  sync.push((sr>>6)&1);
  sr=((sr<<1)|parity[sr&72])&127;
}

function channelBytes(symbols,polarity){
  const history=new Uint8Array(2566*64),out=new Uint8Array(320);
  let previous=new Int32Array(64),next=new Int32Array(64);
  previous.fill(0x3fffffff);previous[0]=0;
  const symbol=i=>{
    const n=i+65,value=symbols[80*(n%65)+Math.floor(n/65)];
    return polarity?255-value:value;
  };
  for(let t=0;t<2566;t++){
    const x=symbol(2*t),y=symbol(2*t+1);
    const cost=[x+y,x+255-y,255-x+y,510-x-y];
    for(let state=0;state<64;state++){
      const a=state>>1,b=a+32;
      const left=previous[a]+cost[branches[state]],right=previous[b]+cost[branches[state+64]];
      next[state]=Math.min(left,right);history[t*64+state]=left<=right?a:b;
    }
    [previous,next]=[next,previous];
  }
  let state=0;
  for(let t=2565;t>=0;t--){
    if(t<2560)out[t>>3]|=(state&1)<<(7-(t%8));
    state=history[t*64+state];
  }
  let sr=255;
  for(let i=0;i<2560;i++){
    out[i>>3]^=(sr&1)<<(7-(i%8));
    sr=(sr>>1)|(parity[sr&169]<<7);
  }
  return out;
}

export function openAo40(symbols,profile='fc1'){
  if(!symbols.length||symbols.length%5200||symbols.length>5200*32)
    throw Error('Use de 1 a 32 quadros alinhados de 5.200 símbolos suaves U8.');
  const words=new Uint8Array(symbols.length/5200*320),synchronization=[];
  for(let i=0;i<symbols.length;i+=5200){
    const block=symbols.subarray(i,i+5200);
    const errors=sync.reduce((n,bit,k)=>n+((block[k*80]>>7)^bit),0);
    const inverted=errors>32,syncErrors=inverted?65-errors:errors;
    if(syncErrors>8)throw Error('Sincronismo AO-40 inválido no símbolo '+i+'.');
    words.set(channelBytes(block,inverted),i/5200*320);
    synchronization.push({firstSymbol:i,inverted,syncErrors});
  }
  return {...openFuncubeRs(words,profile),synchronization};
}

// Integrate into eight bins per symbol and compare adjacent symbol phasors.
// Each timing hypothesis shares the same downconversion and prefix sums.
export function readFuncubeIq(iq,rate,offsetHz=0,allowEmpty=false,symbolRate=1200,profile='fc1'){
  const count=iq.length/2;
  if(!Number.isFinite(symbolRate)||symbolRate<1188||symbolRate>1212)throw Error('Relógio DBPSK fora da faixa de 1.188 a 1.212 Bd.');
  if(!Number.isInteger(rate)||rate<9600||rate>384000||!Number.isInteger(count)||
    count<Math.ceil(rate*5200/symbolRate)||count>Math.min(8000000,rate*120))
    throw Error('Use um canal I/Q de 9,6 a 384 kS/s com um quadro completo, até 120 s e 8 milhões de pares.');
  if(!Number.isFinite(offsetHz)||Math.abs(offsetHz)+1200>rate/2)throw Error('O canal FUNcube sai da janela de I/Q.');
  const binRate=8*symbolRate;
  const bins=Math.floor(count*binRate/rate),re=new Float64Array(bins+1),im=new Float64Array(bins+1);
  const step=-2*Math.PI*offsetHz/rate,c=Math.cos(step),s=Math.sin(step);
  let n=0,loI=1,loQ=0,x=0,y=0;
  for(let b=1;b<=bins;b++){
    const end=Math.round(b*rate/binRate);
    while(n<end){
      const i=iq[2*n],q=iq[2*n+1];x+=i*loI-q*loQ;y+=i*loQ+q*loI;
      const old=loI;loI=loI*c-loQ*s;loQ=old*s+loQ*c;n++;
    }
    re[b]=x;im[b]=y;
  }
  const phases=[];
  for(let phase=0;phase<8;phase++){
    let power=0;
    for(let b=phase;b+8<=bins;b+=8)power+=(re[b+8]-re[b])**2+(im[b+8]-im[b])**2;
    phases.push({phase,power});
  }
  const hits=[],occupied=new Set();let attempts=0;
  for(const {phase,power} of phases.sort((a,b)=>b.power-a.power)){
    if(!power)break;
    const symbols=new Uint8Array(Math.floor((bins-phase)/8));let prevI=0,prevQ=0;
    for(let b=phase,j=0;j<symbols.length;b+=8,j++){
      const i=re[b+8]-re[b],q=im[b+8]-im[b],scale=Math.hypot(i,q)*Math.hypot(prevI,prevQ);
      symbols[j]=scale?Math.max(0,Math.min(255,Math.round(127.5*(1+(i*prevI+q*prevQ)/scale)))):128;
      prevI=i;prevQ=q;
    }
    for(let j=0;j+5200<=symbols.length;j++){
      if(occupied.has(j)){j+=5198;continue;}
      let errors=0,k=0;
      for(;k<65;k++){
        errors+=(symbols[j+k*80]>>7)^sync[k];
        if(errors>8&&k+1-errors>8)break;
      }
      if(k!==65)continue;
      if(++attempts>160)throw Error('Excesso de candidatos ao sincronismo AO-40. Recorte o canal.');
      const inverted=errors>32,word=channelBytes(symbols.subarray(j,j+5200),inverted);
      try{openFuncubeRs(word,profile);}catch{continue;}
      hits.push({j,word,firstSample:Math.round((8*j+phase)*rate/binRate),inverted,syncErrors:Math.min(errors,65-errors)});
      for(const start of [j-1,j,j+1])occupied.add(start);
      j+=5199;
    }
  }
  if(!hits.length&&!allowEmpty)throw Error('Nenhum quadro '+(profile==='fc1'?'FUNcube-1':funcubeMissions[profile])+
    ' com sincronismo e Reed–Solomon válidos.');
  hits.sort((a,b)=>a.firstSample-b.firstSample);
  const frames=[],corrections=[],synchronization=[],payload=new Uint8Array(hits.length*256);
  for(let first=0;first<hits.length;){
    let end=first+1;
    while(end<hits.length&&Math.abs(hits[end].firstSample-hits[end-1].firstSample-5200*rate/symbolRate)<=rate/symbolRate)end++;
    const joined=new Uint8Array((end-first)*320);
    for(let i=first;i<end;i++)joined.set(hits[i].word,320*(i-first));
    const decoded=openFuncubeRs(joined,profile);
    payload.set(decoded.payload,first*256);
    decoded.frames.forEach((frame,i)=>frames.push({...frame,offset:(first+i)*256}));
    corrections.push(...decoded.corrections);
    for(const hit of hits.slice(first,end))synchronization.push({firstSample:hit.firstSample,inverted:hit.inverted,syncErrors:hit.syncErrors});
    first=end;
  }
  return {frames,corrections,synchronization,payload};
}

export function readAo73Block(previous,{iq,rate,frequencyHz,first,end,mode,segment}){
  const contiguous=previous?.end===first&&previous.segment===segment&&previous.rate===rate&&previous.frequencyHz===frequencyHz;
  const retained=contiguous?previous.tail:new Int8Array();
  const joined=new Int8Array(retained.length+iq.length);
  joined.set(retained);joined.set(iq,retained.length);
  const base=first-retained.length/2,frameSize=rate*5200/1200,tolerance=rate/600;
  let last=contiguous?previous.last:-Infinity,history=contiguous?previous.history:{};
  const frames=[];
  if(joined.length/2>=Math.ceil(frameSize)){
    const result=readFuncubeIq(joined,rate,0,true);
    result.synchronization.forEach((sync,index)=>{
      const firstSample=base+sync.firstSample;
      if(firstSample<=last+tolerance)return;
      if(Math.abs(firstSample-last-frameSize)>tolerance)history={};
      const [frame]=readFuncube(result.payload.subarray(index*256,(index+1)*256),history);
      frames.push({firstSample,slot:frame.slot,sequence:frame.sequence,telemetry:frame,corrections:result.corrections[index],
        inverted:sync.inverted,syncErrors:sync.syncErrors,label:'AO-73 · slot '+frame.slot+' · '+frame.batteryMv+' mV'});
      last=firstSample;
    });
  }
  return {state:{end,rate,frequencyHz,segment,history,last,tail:joined.slice(-2*Math.ceil(frameSize+tolerance))},
    result:{mode,segment,first,end,analysisFirst:base,missingBefore:previous?Math.max(0,first-previous.end):0,
      frames,accepted:frames.length,text:frames.map(f=>f.label).join(' · ')}};
}
