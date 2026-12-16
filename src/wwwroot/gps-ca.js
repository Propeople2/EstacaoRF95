import {fftButterflies,fftTable} from './fft-kernel.js';

// GPS L1 C/A signal assignments, IS-GPS-200N, table 3-Ia.
const taps=[
  [2,6],[3,7],[4,8],[5,9],[1,9],[2,10],[1,8],[2,9],
  [3,10],[2,3],[3,4],[5,6],[6,7],[7,8],[8,9],[9,10],
  [1,4],[2,5],[3,6],[4,7],[5,8],[6,9],[1,3],[4,6],
  [5,7],[6,8],[7,9],[8,10],[1,6],[2,7],[3,8],[4,9]
];
export const gpsCaPrns=taps.map((_,index)=>index+1);
export function chips(prn){
  if(!Number.isInteger(prn)||!taps[prn-1])throw Error('Escolha PRN de 1 a 32.');
  let a=1023,b=1023;
  const seq=new Int8Array(1023),[i,j]=taps[prn-1];
  for(let n=0;n<seq.length;n++){
    seq[n]=1-2*(((a>>9)^(b>>(i-1))^(b>>(j-1)))&1);
    const x=(a>>2)^(a>>9),y=(b>>1)^(b>>2)^(b>>5)^(b>>7)^(b>>8)^(b>>9);
    a=((a<<1)&1023)|(x&1);b=((b<<1)&1023)|(y&1);
  }
  return seq;
}
export function acquireCa(iq,prn,offset,withProfile=false){
  if(!(iq instanceof Int8Array)||iq.length<2046||!Number.isFinite(offset)||Math.abs(offset)>10000)
    throw Error('Use pelo menos 1 ms de I/Q CI8 a 1,023 MS/s e desvio de até 10 kHz.');
  const seq=chips(prn),re=new Float64Array(1023),im=new Float64Array(1023);
  let energy=0;
  for(let n=0;n<1023;n++){
    const a=2*Math.PI*offset*n/1023000,c=Math.cos(a),s=Math.sin(a),i=iq[2*n],q=iq[2*n+1];
    re[n]=i*c+q*s;im[n]=q*c-i*s;energy+=i*i+q*q;
  }
  let peak=0,phase=0;
  const profile=withProfile?new Array(1023):null;
  for(let delay=0;delay<1023;delay++){
    let i=0,q=0,k=(1023-delay)%1023;
    for(let n=0;n<1023;n++){
      i+=re[n]*seq[k];q+=im[n]*seq[k];if(++k===1023)k=0;
    }
    const power=i*i+q*q;
    if(profile)profile[delay]=energy?power/(energy*1023):0;
    if(power>peak){peak=power;phase=delay;}
  }
  const score=energy?peak/(energy*1023):0;
  return {prn,offsetHz:offset,rate:1023000,samples:1023,normalizedPower:score,phaseChips:score>=0.04?phase:null,
    ...(profile?{profile}:{})};
}

export const gpsSearchRate=2048000;
const epochSamples=gpsSearchRate/1000;
const halfEpochs=10;
export const gpsSearchSamples=epochSamples*halfEpochs*2;
export const gpsL1Hz=1575420000;
export const gpsWindowCount=rate=>Math.round(rate/50);

export function gpsWindowFits(rate,loHz){
  return Number.isInteger(rate)&&rate>=gpsSearchRate&&rate<=20000000&&Number.isFinite(loHz)&&
    Math.abs(gpsL1Hz-loHz)<=rate/2-1014000;
}

function gpsBaseband(iq,rate,shiftHz){
  if(rate===gpsSearchRate&&shiftHz===0)return iq;
  const inputSamples=iq.length/2,r=new Float64Array(inputSamples),i=new Float64Array(inputSamples);
  let dcR=0,dcI=0;
  for(let n=0;n<inputSamples;n++){dcR+=iq[2*n];dcI+=iq[2*n+1];}
  dcR/=inputSamples;dcI/=inputSamples;
  for(let n=0;n<inputSamples;n++){
    const phase=2*Math.PI*shiftHz*n/rate,c=Math.cos(phase),s=Math.sin(phase);
    const x=iq[2*n]-dcR,y=iq[2*n+1]-dcI;
    r[n]=x*c+y*s;i[n]=y*c-x*s;
  }
  // Fractional-delay low-pass filter, centered on each output time.
  // Zero extension at either edge keeps samples outside the selected interval out.
  const radius=Math.ceil(rate/180000),phases=64,width=2*radius+1,bandwidth=2*940000/rate;
  const coefficients=Array.from({length:phases+1},(_,phase)=>{
    const taps=new Float64Array(width);
    let gain=0;
    for(let k=0;k<width;k++){
      const t=k-radius-phase/phases,angle=Math.PI*t/radius;
      if(Math.abs(t)>radius)continue;
      const x=Math.PI*bandwidth*t;
      taps[k]=bandwidth*(x===0?1:Math.sin(x)/x)*(.42+.5*Math.cos(angle)+.08*Math.cos(2*angle));
      gain+=taps[k];
    }
    return taps.map(value=>value/gain);
  });
  const out=new Float64Array(2*gpsSearchSamples);
  for(let n=0;n<gpsSearchSamples;n++){
    const position=n*rate/gpsSearchRate,base=Math.floor(position);
    const taps=coefficients[Math.round((position-base)*phases)];
    for(let k=Math.max(0,radius-base),end=Math.min(width,inputSamples+radius-base);k<end;k++){
      const index=base+k-radius;
      out[2*n]+=taps[k]*r[index];out[2*n+1]+=taps[k]*i[index];
    }
  }
  return out;
}

export function searchCa(input,prn,centerHz,rate=gpsSearchRate,loHz=gpsL1Hz,withProfile=false){
  if(!(input instanceof Int8Array)||!gpsWindowFits(rate,loHz)||input.length!==2*gpsWindowCount(rate)||
    !Number.isFinite(centerHz)||Math.abs(centerHz)>10000)
    throw Error('Use 20 ms de I/Q CI8, taxa de 2,048 a 20 MS/s, GPS L1 dentro da banda e referência de até 10 kHz.');
  const shiftHz=gpsL1Hz-loHz,iq=gpsBaseband(input,rate,shiftHz);
  const plan=fftTable(epochSamples),seq=chips(prn);
  const codeR=new Float64Array(epochSamples),codeI=new Float64Array(epochSamples);
  for(let n=0;n<epochSamples;n++)codeR[plan.reverse[n]]=seq[Math.floor(1023*n/epochSamples)];
  fftButterflies(codeR,codeI,plan);

  const r=new Float64Array(epochSamples),i=new Float64Array(epochSamples);
  const corrR=new Float64Array(epochSamples),corrI=new Float64Array(epochSamples);
  const mixR=new Float64Array(epochSamples),mixI=new Float64Array(epochSamples);
  const powerA=new Float64Array(epochSamples),powerB=new Float64Array(epochSamples);
  let iDc=0,qDc=0,energy=0;
  for(let n=0;n<iq.length;n+=2){iDc+=iq[n];qDc+=iq[n+1];}
  iDc/=gpsSearchSamples;qDc/=gpsSearchSamples;
  for(let n=0;n<iq.length;n+=2)energy+=(iq[n]-iDc)**2+(iq[n+1]-qDc)**2;

  let best=0,peak=0,offsetHz=centerHz,phase=0;
  const profile=withProfile?new Array(epochSamples).fill(0):null;
  const stepHz=500;
  // Sum power rather than phase across epochs so navigation-bit flips do not cancel it.
  // Require the same correlation cell in both halves of the selected window.
  for(let delta=-10000;energy&&delta<=10000;delta+=stepHz){
    const hz=centerHz+delta;
    for(let n=0;n<epochSamples;n++){
      const angle=2*Math.PI*hz*n/gpsSearchRate;
      mixR[n]=Math.cos(angle);mixI[n]=Math.sin(angle);
    }
    powerA.fill(0);powerB.fill(0);
    for(let epoch=0;epoch<2*halfEpochs;epoch++){
      const base=2*epoch*epochSamples;
      for(let n=0;n<epochSamples;n++){
        const x=iq[base+2*n]-iDc,y=iq[base+2*n+1]-qDc,k=plan.reverse[n];
        r[k]=x*mixR[n]+y*mixI[n];i[k]=y*mixR[n]-x*mixI[n];
      }
      fftButterflies(r,i,plan);
      for(let n=0;n<epochSamples;n++){
        const k=plan.reverse[n];
        corrR[k]=r[n]*codeR[n]+i[n]*codeI[n];
        corrI[k]=i[n]*codeR[n]-r[n]*codeI[n];
      }
      fftButterflies(corrR,corrI,plan,true);
      const power=epoch<halfEpochs?powerA:powerB;
      for(let n=0;n<epochSamples;n++)power[n]+=corrR[n]**2+corrI[n]**2;
    }
    const meanA=powerA.reduce((sum,value)=>sum+value,0)/epochSamples;
    const meanB=powerB.reduce((sum,value)=>sum+value,0)/epochSamples;
    if(!meanA||!meanB)continue;
    const previousBest=best;
    for(let n=0;n<epochSamples;n++){
      const score=Math.min(powerA[n]/meanA,powerB[n]/meanB);
      if(score<=best)continue;
      best=score;peak=powerA[n]+powerB[n];offsetHz=hz;phase=n;
    }
    if(profile&&best>previousBest){
      for(let n=0;n<epochSamples;n++)profile[n]=Math.min(powerA[n]/meanA,powerB[n]/meanB);
    }
  }
  const detected=best>=3.5;
  return {prn,offsetHz:detected?offsetHz:null,rate,samples:gpsWindowCount(rate),
    searchRate:gpsSearchRate,centerOffsetHz:shiftHz,
    normalizedPower:energy?peak/(energy*epochSamples**3):0,
    phaseChips:detected?phase*1023/epochSamples:null,peakToMean:best,stepHz,...(profile?{profile}:{})};
}
