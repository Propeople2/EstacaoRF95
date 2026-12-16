import {fftTable,fftButterflies} from './fft-kernel.js';

// Printable US-ASCII Varicode assignments, with LF and CR.
const printable=(
  '1 111111111 101011111 111110101 111011011 1011010101 1010111011 101111111 '+
  '11111011 11110111 101101111 111011111 1110101 110101 1010111 110101111 '+
  '10110111 10111101 11101101 11111111 101110111 101011011 101101011 110101101 '+
  '110101011 110110111 11110101 110111101 111101101 1010101 111010111 1010101111 '+
  '1010111101 1111101 11101011 10101101 10110101 1110111 11011011 11111101 '+
  '101010101 1111111 111111101 101111101 11010111 10111011 11011101 10101011 '+
  '11010101 111011101 10101111 1101111 1101101 101010111 110110101 101011101 '+
  '101110101 101111011 1010101101 111110111 111101111 111111011 1010111111 101101101 '+
  '1011011111 1011 1011111 101111 101101 11 111101 1011011 101011 1101 '+
  '111101011 10111111 11011 111011 1111 111 111111 110111111 10101 10111 101 '+
  '110111 1111011 1101011 11011111 1011101 111010101 1010110111 110111011 1010110101 1011010111'
).split(' ');
const symbols=new Map(printable.map((bits,index)=>[bits,String.fromCharCode(32+index)]));
symbols.set('11101','\n');symbols.set('11111','\n');
export const pskModes=Object.freeze({PSK31:31.25,PSK63:62.5,PSK125:125});
export const qpskModes=Object.freeze({QPSK31:31.25,QPSK63:62.5,QPSK125:125});
export const teleprinterPskModes=Object.freeze({...pskModes,...qpskModes});
const workingRate=1000;

function channel(capture,offset,baud){
  const {rate,iq}=capture;
  const angle=-2*Math.PI*offset/rate;
  const stepI=Math.cos(angle),stepQ=Math.sin(angle);
  const cutoff=65*(baud/pskModes.PSK31);
  const poles=1-Math.exp(-2*Math.PI*cutoff/workingRate);
  const length=Math.floor(iq.length/2*workingRate/rate);
  const real=new Float64Array(length),imag=new Float64Array(length);
  let time=0,index=0,number=0,phaseI=1,phaseQ=0,accI=0,accQ=0;
  let highI=0,highQ=0,lowI=0,lowQ=0;
  for(let at=0;at<iq.length;at+=2){
    accI+=iq[at]*phaseI-iq[at+1]*phaseQ;
    accQ+=iq[at]*phaseQ+iq[at+1]*phaseI;
    number++;
    const next=phaseI*stepI-phaseQ*stepQ;
    phaseQ=phaseI*stepQ+phaseQ*stepI;phaseI=next;
    if((at&8191)===8190){
      const norm=Math.hypot(phaseI,phaseQ);phaseI/=norm;phaseQ/=norm;
    }
    time+=workingRate;
    if(time<rate)continue;
    time-=rate;
    highI+=poles*(accI/(128*number)-highI);highQ+=poles*(accQ/(128*number)-highQ);
    lowI+=poles*(highI-lowI);lowQ+=poles*(highQ-lowQ);
    real[index]=lowI;imag[index++]=lowQ;
    number=0;accI=accQ=0;
  }
  return {real,imag};
}

function recoverClock(real,imag,rotation,perSymbol){
  const sumI=new Float64Array(real.length+1),sumQ=new Float64Array(real.length+1);
  for(let i=0;i<real.length;i++){
    const cosine=Math.cos(i*rotation),sine=Math.sin(i*rotation);
    sumI[i+1]=sumI[i]+real[i]*cosine+imag[i]*sine;
    sumQ[i+1]=sumQ[i]+imag[i]*cosine-real[i]*sine;
  }
  let best=[],strength=0,bestPhase=0;
  const integrate=perSymbol/2;
  for(let phase=0;phase<perSymbol;phase++){
    let energy=0;
    const pairs=[];
    for(let i=phase;i+integrate<real.length;i+=perSymbol){
      const x=(sumI[i+integrate]-sumI[i])/integrate,y=(sumQ[i+integrate]-sumQ[i])/integrate;
      pairs.push([x,y]);energy+=x*x+y*y;
    }
    const mean=pairs.length?energy/pairs.length:0;
    if(mean>strength){strength=mean;best=pairs;bestPhase=phase;}
  }
  return {pairs:best,strength:Math.sqrt(strength),phase:bestPhase};
}

// Differential quarter-turns for the five-bit encoder register (G3PLX QPSK31).
const qpskTurns=[2,1,3,0,3,0,2,1,0,3,1,2,1,2,0,3,1,2,0,3,0,3,1,2,3,0,2,1,2,1,3,0];

function differentialPhases(pairs){
  const phases=[];
  for(let i=1;i<pairs.length;i++){
    const [a,b]=pairs[i-1],[x,y]=pairs[i];
    const magnitude=Math.hypot(a,b)*Math.hypot(x,y);
    if(magnitude)phases.push([(a*x+b*y)/magnitude,(a*y-b*x)/magnitude]);
    else phases.push([0,0]);
  }
  return phases;
}

function fourthPowerAngle(phases){
  let real=0,imag=0;
  for(const [x,y] of phases){
    const a=x*x-y*y,b=2*x*y;
    real+=a*a-b*b;imag+=2*a*b;
  }
  return Math.atan2(imag,real)/4;
}

function decodeQpskTrellis(phases,reverse){
  let costs=new Float64Array(16);
  const previousStates=new Uint8Array(phases.length*16);
  for(let i=0;i<phases.length;i++){
    const [x,y]=phases[i],q=reverse?-y:y;
    const observations=[x,q,-x,-q];
    const next=new Float64Array(16).fill(Infinity);
    for(let register=0;register<32;register++){
      const previous=register>>1,state=register&15;
      const cost=costs[previous]+1-observations[qpskTurns[register]];
      if(cost<next[state]){
        next[state]=cost;
        previousStates[i*16+state]=previous;
      }
    }
    costs=next;
  }
  let state=costs.indexOf(Math.min(...costs));
  const coherence=phases.length?1-costs[state]/phases.length:0;
  const bits=new Array(phases.length);
  for(let i=bits.length-1;i>=0;i--){
    bits[i]=String(state&1);
    state=previousStates[i*16+state];
  }
  return {binary:bits.join(''),coherence};
}

function readQpsk({real,imag},perSymbol,afc,reverse,{timed,rate}){
  const samples=Array.from(real,(value,i)=>[value,imag[i]]);
  let rotation=fourthPowerAngle(differentialPhases(samples));
  const initial=recoverClock(real,imag,rotation,perSymbol);
  rotation+=fourthPowerAngle(differentialPhases(initial.pairs))/perSymbol;
  const baud=workingRate/perSymbol,estimatedHz=rotation*workingRate/(2*Math.PI);
  const off=afc===pskAfcOff;
  const empty={text:'',accepted:0,residualHz:estimatedHz,coherence:0,decisions:[],rate:baud};
  if(initial.strength<.008)return empty;
  if(off&&Math.abs(estimatedHz)>baud/16)return {...empty,fixedAfc:true};
  // A fourth-power symbol phase folds at a quarter of the baud rate. Check
  // other plausible frequencies before accepting a Varicode result or its AFC limit.
  const aliases=off?[0]:[0,1,-1,2,-2,3,-3,4,-4].map(k=>rotation+k*Math.PI/(2*perSymbol));
  let best=null,conflict=false,primary=empty;
  for(const phaseStep of aliases){
    const residualHz=off?estimatedHz:phaseStep*workingRate/(2*Math.PI);
    if(Math.abs(residualHz)>baud*.96)continue;
    const {pairs,strength,phase}=recoverClock(real,imag,phaseStep,perSymbol);
    if(strength<.008)continue;
    const phases=differentialPhases(pairs);
    if(phases.filter(([x,y])=>Math.abs(y)>Math.abs(x)).length<2)continue;
    const {binary,coherence}=decodeQpskTrellis(phases,reverse);
    const result={...empty,residualHz,coherence,decisions:Array.from(binary,bit=>bit==='1'?1:-1)};
    if(phaseStep===aliases[0])primary=result;
    if(coherence<.92)continue;
    const decoded=decodeVaricodeBits(binary,result,{timed,phase,perSymbol,rate,quadrature:true});
    if(!decoded.text)continue;
    if(best&&best.decoded.text!==decoded.text&&Math.abs(best.strength-strength)<.04*Math.max(best.strength,strength))
      conflict=true;
    if(!best||strength>best.strength)best={decoded,strength};
  }
  if(!best||conflict)return primary;
  if(afc>0&&Math.abs(best.decoded.residualHz)>afc)
    return {...empty,residualHz:best.decoded.residualHz,coherence:best.decoded.coherence,
      decisions:best.decoded.decisions,outsideAfc:true};
  return best.decoded;
}

export const pskAfcOff=-1;
export const pskAfcLimits=[pskAfcOff,0,8,15,30];
export function decodePskVaricode(capture,{offset=0,mode='PSK31',timed=false,afc=0,reverse=false}={}){
  if(!pskAfcLimits.includes(afc))throw Error('Escolha um limite de AFC válido.');
  if(!Object.hasOwn(teleprinterPskModes,mode))throw new Error('Escolha um modo PSK suportado.');
  const baud=teleprinterPskModes[mode],perSymbol=workingRate/baud;
  const seconds=capture.iq.length/2/capture.rate;
  if(seconds>30||capture.iq.length>16_000_000)
    throw new Error('Use até 30 s e 16 MB de I/Q. Recorte o trecho ou reduza a taxa no Estúdio DSP.');
  const baseband=channel(capture,offset,baud);
  if(Object.hasOwn(qpskModes,mode))
    return readQpsk(baseband,perSymbol,afc,reverse,{timed,rate:capture.rate});
  const {real,imag}=baseband;
  let sumI=0,sumQ=0;
  for(let i=1;i<real.length;i++){
    const x=real[i-1]*real[i]+imag[i-1]*imag[i];
    const y=real[i-1]*imag[i]-imag[i-1]*real[i];
    sumI+=x*x-y*y;sumQ+=2*x*y;
  }
  const rotation=Math.atan2(sumQ,sumI)/2;
  const residualHz=rotation*workingRate/(2*Math.PI);
  const {pairs,strength,phase}=recoverClock(real,imag,afc===pskAfcOff?0:rotation,perSymbol);
  const decisions=[];
  let coherence=0;
  for(let i=1;i<pairs.length;i++){
    const [x,y]=pairs[i],[a,b]=pairs[i-1];
    const divisor=Math.hypot(x,y)*Math.hypot(a,b);
    const value=divisor?(x*a+y*b)/divisor:0;
    decisions.push(value);coherence+=Math.abs(value);
  }
  const score=decisions.length?coherence/decisions.length:0;
  const result={text:'',accepted:0,decisions,rate:baud,residualHz,coherence:score};
  if(afc===pskAfcOff&&strength>=.008&&Math.abs(residualHz)>baud/16)return {...result,fixedAfc:true};
  if(strength<.008||score<.70)return result;
  if(afc>0&&Math.abs(residualHz)>afc)return {...result,outsideAfc:true};
  if(Math.abs(residualHz)>baud*.96)return result;
  const binary=decisions.map(value=>value>=0?'1':'0').join('');
  return decodeVaricodeBits(binary,result,{timed,phase,perSymbol,rate:capture.rate});
}

function decodeVaricodeBits(binary,result,{timed,phase,perSymbol,rate,quadrature=false}){
  const decoded=[],characters=[];
  let previous=null,accepted=0;
  for(const separator of binary.matchAll(/0{2,}/g)){
    if(previous!==null){
      const value=symbols.get(binary.slice(previous,separator.index));
      if(value)accepted++;
      decoded.push(value??'�');
      if(timed)characters.push({value:value??'�',sample:Math.round((phase+(separator.index+1)*perSymbol)*rate/workingRate)});
    }
    previous=separator.index+separator[0].length;
  }
  if(accepted<(quadrature?3:2)||accepted<decoded.length*(quadrature?.85:.65))return result;
  return {...result,accepted,text:decoded.join('').replace(/\n{2,}/g,'\n').trim(),...(timed?{characters}:{})};
}

export function decodePSK31(capture,{offset=0}={}){
  return decodePskVaricode(capture,{offset});
}

export function decodePskAudio({samples,rate},{tone,mode,afc=0,reverse=false}){
  if(!Number.isFinite(tone)||tone<500||tone>3500||tone>=rate/2||samples.length/rate>30)
    throw new Error('Informe um tom de 500 a 3.500 Hz dentro da faixa do WAV de até 30 s.');
  const iq=new Float32Array(samples.length*2);
  for(let i=0;i<samples.length;i++)iq[2*i]=samples[i]*256;
  return decodePskVaricode({iq,rate},{offset:tone,mode,afc,reverse});
}

export function tunePskAudio(pcm,mode,afc=0){
  const {samples,rate}=pcm;
  const size=2**Math.floor(Math.log2(Math.min(8192,samples.length)));
  if(size<2048)throw Error('Abra um WAV mais longo para medir o tom PSK.');
  const plan=fftTable(size),re=new Float64Array(size),im=new Float64Array(size);
  const taper=Float64Array.from({length:size},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/size));
  const powers=new Float64Array(size/2);
  const frames=Math.min(8,Math.floor(samples.length/size));
  for(let frame=0;frame<frames;frame++){
    const start=frames===1?0:Math.round(frame*(samples.length-size)/(frames-1));
    // Squaring removes ideal BPSK phase reversals and exposes twice the carrier.
    for(let i=0;i<size;i++)re[plan.reverse[i]]=samples[start+i]**2*taper[i];
    im.fill(0);fftButterflies(re,im,plan);
    for(let k=1;k<powers.length;k++)powers[k]+=re[k]**2+im[k]**2;
  }
  const first=Math.ceil(1000*size/rate),peaks=[];
  for(let k=first;k<powers.length-1;k++){
    const power=powers[k];
    if(power<=.001||power<=powers[k-1]||power<=powers[k+1])continue;
    const a=Math.log(Math.max(1e-20,powers[k-1])),b=Math.log(power),c=Math.log(Math.max(1e-20,powers[k+1]));
    peaks.push({frequency:(k+(a-c)/(2*(a-2*b+c)))*rate/size,power});
  }
  peaks.sort((a,b)=>b.power-a.power);
  for(const peak of peaks.slice(0,5)){
    const candidates=[peak.frequency/2,(rate-peak.frequency)/2];
    for(const candidate of candidates){
      if(candidate<500||candidate>3500)continue;
      const tone=Math.round(candidate*10)/10,result=decodePskAudio(pcm,{tone,mode,afc});
      if(result.accepted>=2&&result.text)return {tone,result};
    }
  }
  return null;
}

export function pskVaricodeExample(frequency,{offset=0,mode='PSK31',message='sdr 95 '+mode.toLowerCase(),lead=0}={}){
  if(!Object.hasOwn(pskModes,mode))throw new Error('Escolha uma taxa BPSK suportada.');
  const baud=pskModes[mode];
  const rate=24000,length=rate/baud;
  const bits='0'.repeat(20)+[...message].map(char=>printable[char.charCodeAt(0)-32]??'1').join('00')+'0'.repeat(20);
  const iq=new Int8Array((lead+length*bits.length)*2);
  let previous=1;
  for(let bit=0;bit<bits.length;bit++){
    const target=bits[bit]==='0'?-previous:previous;
    for(let i=0;i<length;i++){
      const blend=i<length/2?(1-Math.cos(2*Math.PI*i/length))/2:1;
      const value=75*(previous+(target-previous)*blend);
      const sample=lead+bit*length+i,angle=2*Math.PI*offset*sample/rate;
      iq[2*sample]=Math.round(value*Math.cos(angle));iq[2*sample+1]=Math.round(value*Math.sin(angle));
    }
    previous=target;
  }
  return {iq,rate,frequency,source:'Exemplo sintético '+mode,time:new Date().toISOString()};
}
export function psk31Example(frequency,{offset=0,message='sdr 95 psk31',lead=0}={}){
  return pskVaricodeExample(frequency,{offset,message,lead});
}
