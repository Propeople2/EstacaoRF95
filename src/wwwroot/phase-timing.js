import {clamp,fftSpectrum} from './signal.js';

const cycle=2*Math.PI;
const wrap=(angle,period)=>((angle%period)+period)%period;

function timingLine(energy,rate,maximumBaud,limit=energy.length/16){
  const size=energy.length,center=size/2;
  const mean=energy.reduce((sum,value)=>sum+value,0)/size;
  if(mean<.00002)return null;
  const iq=new Float32Array(size*2);
  for(let i=0;i<size;i++)iq[i*2]=128*(energy[i]-mean);
  const fft=fftSpectrum(iq,size,0,true);
  const binHz=rate/size;
  const first=Math.max(10,Math.ceil(10/binHz)),last=Math.min(limit,Math.floor(maximumBaud/binHz));
  const powers=fft.slice(center+first,center+last+1).sort((a,b)=>a-b);
  if(powers.length<3)return null;
  const floor=Math.max(1e-14,powers[Math.floor(powers.length/2)]),peaks=[];
  for(let bin=first;bin<=last;bin++){
    const power=fft[center+bin];
    if(power>=floor*100&&power>fft[center+bin-1]&&power>=fft[center+bin+1])peaks.push({bin,power});
  }
  peaks.sort((a,b)=>b.power-a.power);
  const strongest=peaks[0];
  if(!strongest)return null;
  const fundamental=peaks.reduce((selected,peak)=>{
    const ratio=strongest.bin/peak.bin,multiple=Math.round(ratio);
    return peak.power>=strongest.power*.14&&multiple<=8&&Math.abs(ratio-multiple)<.065&&peak.bin<selected.bin?peak:selected;
  },strongest);
  const left=Math.log(Math.max(1e-14,fft[center+fundamental.bin-1]));
  const middle=Math.log(fundamental.power),right=Math.log(Math.max(1e-14,fft[center+fundamental.bin+1]));
  const curvature=left-2*middle+right;
  const fraction=curvature?clamp(.5*(left-right)/curvature,-.5,.5):0;
  return {baud:(fundamental.bin+fraction)*binHz,marginDb:10*Math.log10(fundamental.power/floor)};
}

function symbolCenters(energy,period,lag){
  let cosine=0,sine=0;
  for(let i=0;i<energy.length;i++){
    const phase=cycle*(i+lag/2)/period;
    cosine+=energy[i]*Math.cos(phase);
    sine+=energy[i]*Math.sin(phase);
  }
  const boundary=wrap(Math.atan2(sine,cosine)*period/cycle,period);
  const first=wrap(boundary+period/2,period);
  return {first,boundary};
}

function phaseMoments(symbols,correction){
  let x2=0,y2=0,x4=0,y4=0;
  for(const {time,angle} of symbols){
    const phase=angle-time*correction;
    x2+=Math.cos(2*phase);y2+=Math.sin(2*phase);
    x4+=Math.cos(4*phase);y4+=Math.sin(4*phase);
  }
  const count=symbols.length;
  return {strength2:Math.hypot(x2,y2)/count,angle2:Math.atan2(y2,x2)/2,
    strength4:Math.hypot(x4,y4)/count,angle4:Math.atan2(y4,x4)/4};
}

export function phaseTimingInput({iq,rate,firstSample=0},position,seconds){
  const total=iq.length/2,width=Math.min(total,Math.floor(rate*seconds));
  const stride=Math.max(1,Math.ceil(width/131072));
  const size=2**Math.floor(Math.log2((width-1)/stride));
  if(!Number.isFinite(size)||size<1024)return null;
  const start=Math.round((total-1-size*stride)*clamp(position,0,1));
  const data=new Int8Array((size+1)*4);
  for(let n=0;n<=size;n++){
    const index=2*(start+n*stride),target=n*4;
    data[target]=iq[index];data[target+1]=iq[index+1];
    data[target+2]=iq[index+2]??0;data[target+3]=iq[index+3]??0;
  }
  return {data,size,rate,stride,firstSample:firstSample+start};
}

function recoverPhaseSymbols(input,maximumBaud){
  if(!input||!Number.isFinite(maximumBaud))return null;
  const {data,size,rate,stride,firstSample}=input;
  let carrierI=0,carrierQ=0,meanPower=0;
  for(let n=0;n<size;n++){
    const index=n*4,i=data[index],q=data[index+1],ni=data[index+2],nq=data[index+3];
    carrierI+=i*ni+q*nq;carrierQ+=i*nq-q*ni;
    meanPower+=i*i+q*q;
  }
  if(meanPower/size<144)return null;
  const carrier=Math.atan2(carrierQ,carrierI);
  const reducedRate=rate/stride,lag=clamp(Math.floor(reducedRate/(maximumBaud*24)),1,64);
  const cos=Math.cos(carrier*stride*lag),sin=Math.sin(carrier*stride*lag),gate=meanPower/size*.15;
  const energy=new Float32Array(size);
  for(let n=0;n+lag<=size;n++){
    const index=n*4,next=index+4*lag;
    const i=data[index],q=data[index+1],ni=data[next],nq=data[next+1];
    const a=i*i+q*q,b=ni*ni+nq*nq;
    if(a<gate||b<gate)continue;
    const aligned=((i*ni+q*nq)*cos+(i*nq-q*ni)*sin)/Math.sqrt(a*b);
    energy[n]=Math.max(0,1-aligned);
  }
  const clock=timingLine(energy,reducedRate,maximumBaud);
  if(!clock)return null;
  const period=reducedRate/clock.baud;
  const {first,boundary}=symbolCenters(energy,period,lag);
  const rawSymbols=[];
  const plateau=Math.max(1,Math.floor(period*.14));
  let localI=0,localQ=0;
  for(let sample=first;sample<size;sample+=period){
    const time=Math.round(sample),at=time*4;
    const i=data[at],q=data[at+1],power=i*i+q*q;
    if(power<gate)continue;
    rawSymbols.push({time,angle:Math.atan2(q,i),amplitude:Math.sqrt(power)/128});
    for(let index=Math.max(0,time-plateau);index<Math.min(size,time+plateau);index++){
      const offset=index*4,a=data[offset],b=data[offset+1],c=data[offset+2],d=data[offset+3];
      localI+=a*c+b*d;localQ+=a*d-b*c;
    }
  }
  if(rawSymbols.length<18)return null;
  const centerCarrier=Math.atan2(localQ,localI)*stride;
  const symbols=rawSymbols.map(symbol=>({...symbol,angle:symbol.angle-centerCarrier*symbol.time}));
  return {symbols,clock,period,boundary,centerCarrier,reducedRate,firstSample,size,stride,rate};
}

export function analyzePhaseTiming(input,maximumBaud){
  const timing=recoverPhaseSymbols(input,maximumBaud);
  if(!timing)return null;
  const {symbols,clock,period,boundary,centerCarrier,reducedRate,firstSample,size,stride,rate}=timing;
  let driftI=0,driftQ=0;
  for(let n=1;n<symbols.length;n++){
    if(symbols[n].time-symbols[n-1].time>period*1.25)continue;
    const step=4*(symbols[n].angle-symbols[n-1].angle);
    driftI+=Math.cos(step);driftQ+=Math.sin(step);
  }
  const fine=Math.atan2(driftQ,driftI)/(4*period),moments=phaseMoments(symbols,fine);
  const family=moments.strength2>.85&&moments.strength4>.65?'BPSK':
    moments.strength2<.58&&moments.strength4>.76?'QPSK':null;
  if(!family)return null;
  const order=family==='BPSK'?2:4,rotation=order===2?moments.angle2:moments.angle4;
  const bins=new Array(order).fill(0),points=[];
  for(const {time,angle,amplitude} of symbols){
    const corrected=angle-time*fine-rotation;
    bins[Math.round(wrap(corrected,cycle)*order/cycle)%order]++;
    points.push([amplitude*Math.cos(corrected),amplitude*Math.sin(corrected)]);
  }
  if(bins.some(count=>count<Math.max(3,symbols.length*.06)))return null;
  const step=Math.max(1,Math.ceil(points.length/800));
  return {...clock,family,bins,firstSample,sampleCount:size*stride,seconds:size*stride/rate,
    baudPhase:boundary/period,carrierHz:(centerCarrier+fine)*reducedRate/cycle,
    strength2:moments.strength2,strength4:moments.strength4,points:points.filter((_,index)=>index%step===0)};
}

export function inspectPhaseTiming(capture,position=0,maximumBaud=12000,seconds=.45){
  return analyzePhaseTiming(phaseTimingInput(capture,position,seconds),maximumBaud);
}

export function inspectSquareQam(input,maximumBaud){
  const timing=recoverPhaseSymbols(input,maximumBaud);
  if(!timing||timing.symbols.length<96)return null;
  const {symbols,clock,period,centerCarrier,reducedRate}=timing;
  let best=null;
  // A square constellation has a fourth-order moment along its diagonals.
  // Search residual drift after removing the carrier measured inside symbols.
  const step=cycle/(symbols.length*period*16);
  for(let n=-32;n<=32;n++){
    const drift=n*step;
    let re=0,im=0;
    for(const {time,angle,amplitude} of symbols){
      const weight=amplitude**4, phase=4*(angle-drift*time);
      re+=weight*Math.cos(phase);im+=weight*Math.sin(phase);
    }
    const strength=Math.hypot(re,im);
    if(!best||strength>best.strength)best={drift,strength,rotation:(Math.atan2(im,re)-Math.PI)/4};
  }
  const coordinates=symbols.map(({angle,time,amplitude})=>{
    const phase=angle-best.drift*time-best.rotation;
    return [amplitude*Math.cos(phase),amplitude*Math.sin(phase)];
  });
  const fourth=symbols.reduce((sum,{amplitude})=>sum+amplitude**4,0);
  if(best.strength/fourth<.28)return null;
  const meanSquare=symbols.reduce((sum,{amplitude})=>sum+amplitude**2,0)/symbols.length;
  const fit=fitSquare16(coordinates,meanSquare);
  return fit?{...clock,...fit,carrierHz:(centerCarrier+best.drift)*reducedRate/cycle}:null;
}

function fitSquare16(points,power){
  let best=null;
  for(let n=18;n<=34;n++){
    const spacing=Math.sqrt(power/10)*n/26,counts=new Uint32Array(16);
    let error=0,near=0;
    for(const [i,q] of points){
      const x=clamp(Math.round((i/spacing+3)/2),0,3);
      const y=clamp(Math.round((q/spacing+3)/2),0,3);
      const distance=(i-spacing*(2*x-3))**2+(q-spacing*(2*y-3))**2;
      error+=distance;
      if(distance<(spacing*.72)**2){near++;counts[4*y+x]++;}
    }
    const occupied=counts.filter(count=>count>=Math.max(2,points.length*.012)).length;
    const evm=Math.sqrt(error/(points.length*power));
    if(occupied>=13&&near/points.length>=.77&&evm<=.19&&(!best||evm<best.evm))
      best={family:'16-QAM',evm,occupied,symbols:points.length};
  }
  return best;
}


// A pulse-shaped signal can cross zero at the very instant when its phase
// changes. Measure transition power without dividing by that envelope.
export function longConstellation(iq,rate){
  const n=2**Math.floor(Math.log2(iq.length/2));
  if(n<2048)return null;
  let x=0,y=0;
  for(let i=2;i<2*n;i+=2){
    x+=iq[i]*iq[i-2]+iq[i+1]*iq[i-1];
    y+=iq[i+1]*iq[i-2]-iq[i]*iq[i-1];
  }
  const carrier=Math.atan2(y,x),lag=2,c=Math.cos(lag*carrier),s=Math.sin(lag*carrier);
  const energy=new Float32Array(n);
  for(let j=0;j<n-lag;j++){
    const i=j*2,k=i+2*lag;
    energy[j]=(iq[k]-c*iq[i]+s*iq[i+1])**2+(iq[k+1]-s*iq[i]-c*iq[i+1])**2;
  }
  const clock=timingLine(energy,rate,Math.min(rate*.4,200000),Math.floor(n*.4));
  if(!clock||clock.marginDb<22)return null;
  const period=rate/clock.baud;
  if(n/period<258)return null;
  const {first}=symbolCenters(energy,period,lag);
  const count=Math.min(4096,Math.floor((n-first)/period)-1);
  const symbols=[];
  let power=0,mean=0;
  for(let k=1;k<=count;k++){
    const t=first+period*k;
    let a=0,b=0,w=0;
    for(let j=Math.ceil(t-.32*period);j<=t+.32*period;j++){
      const cos=Math.cos(j*carrier),sin=Math.sin(j*carrier);
      const weight=1-Math.abs(j-t)/(.45*period);
      a+=weight*(iq[2*j]*cos+iq[2*j+1]*sin);
      b+=weight*(iq[2*j+1]*cos-iq[2*j]*sin);w+=weight;
    }
    const amplitude=Math.hypot(a,b)/w;
    symbols.push({time:k,angle:Math.atan2(b,a),amplitude});
    mean+=amplitude/count;power+=amplitude**2/count;
  }
  if(power<49)return null;
  const cv=Math.sqrt(Math.max(0,power/mean**2-1));
  if(cv>.46)return null;
  // FFT of the powered symbols removes PSK data. Reject aliases far from
  // the coarse lag-one estimate. No oscillator correction is sent to hardware.
  const size=4*2**Math.ceil(Math.log2(count)),mid=size/2;
  for(const order of [2,4,8]){
    if(order===8&&cv>.16)continue;
    if(order===2&&cv>.25)continue;
    const z=new Float32Array(2*size);
    for(let i=0;i<count;i++){
      const {angle,amplitude}=symbols[i],weight=Math.min(2,amplitude**2/power);
      z[2*i]=weight*Math.cos(order*angle);z[2*i+1]=weight*Math.sin(order*angle);
    }
    const fft=fftSpectrum(z,size,0,true,'rectangular');
    let peak=mid;
    const radius=Math.floor(size*Math.min(.46,.08*order));
    for(let i=mid-radius;i<=mid+radius;i++)if(fft[i]>fft[peak])peak=i;
    const a=fft[peak-1],b=fft[peak],d=fft[peak+1];
    const drift=cycle*(peak-mid+.5*(a-d)/(a+d-2*b))/(size*order);
    if(!Number.isFinite(drift))continue;
    const details={...clock,carrierHz:carrier*rate/cycle+drift*clock.baud/cycle,symbols:count};
    const m=phaseMoments(symbols,drift);
    if(order===8){
      let x=0,y=0;
      for(const {angle,time} of symbols){
        x+=Math.cos(8*(angle-drift*time));y+=Math.sin(8*(angle-drift*time));
      }
      m.strength8=Math.hypot(x,y)/count;
      if(m.strength8<.7||m.strength4>.18||m.strength2>.18)continue;
      m.angle8=Math.atan2(y,x)/8;
    }
    if(cv<.25&&(order===2?m.strength2>.9&&m.strength4>.68:order===8||m.strength2<.25&&m.strength4>.78)){
      const bins=new Array(order).fill(0),rotation=m['angle'+order];
      let prev=-1,changes=0;
      for(const {angle,time} of symbols){
        const bin=Math.round(wrap(angle-time*drift-rotation,cycle)*order/cycle)%order;
        bins[bin]++;if(bin!==prev)changes++;prev=bin;
      }
      if(Math.min(...bins)>count*(order===8?.05:.1)&&changes>count*.18&&changes<count*.95)
        return {...details,family:order===2?'BPSK':order===4?'QPSK':'8PSK',bins,strength2:m.strength2,strength4:m.strength4,strength8:m.strength8};
    }
    if(order===4&&cv>.22){
      let re=0,im=0;
      for(const {time,angle,amplitude} of symbols){
        const theta=4*(angle-drift*time);
        re+=amplitude**4*Math.cos(theta);im+=amplitude**4*Math.sin(theta);
      }
      const rotation=(Math.atan2(im,re)-Math.PI)/4;
      const points=symbols.map(({angle,time,amplitude})=>{
        const theta=angle-time*drift-rotation;
        return [amplitude*Math.cos(theta),amplitude*Math.sin(theta)];
      });
      const fit=fitSquare16(points,power)??fitSquare64(points,power);
      if(fit)return {...details,...fit};
    }
  }
  return null;
}


// The 8 x 8 lattice needs much tighter error bounds than the 4 x 4 fit.
// Require repeated visits, including the four corners and inner points.
function fitSquare64(points,power){
  if(points.length<640)return null;
  const scale=Math.sqrt(power/42);
  let best=null;
  for(let k=-3;k<=3;k++){
    const spacing=scale*(1+k*.015),counts=new Uint32Array(64);
    let error=0,near=0;
    for(const [i,q] of points){
      const x=clamp(Math.round((i/spacing+7)/2),0,7);
      const y=clamp(Math.round((q/spacing+7)/2),0,7);
      const distance=(i-spacing*(2*x-7))**2+(q-spacing*(2*y-7))**2;
      error+=distance;
      if(distance<(spacing*.72)**2){near++;counts[8*y+x]++;}
    }
    const occupied=counts.filter(v=>v>=Math.max(3,points.length*.004)).length;
    const evm=Math.sqrt(error/(points.length*power));
    if(occupied>=60&&[0,7,56,63,27,28,35,36].every(i=>counts[i]>=3)&&
       near>points.length*.79&&evm<.093&&(!best||evm<best.evm))
      best={family:'64-QAM',evm,occupied,symbols:points.length};
  }
  return best;
}
