const tau=2*Math.PI, subcarrier=9960, modulation=30;

function lowpass(rate,cutoff){
  const omega=tau*cutoff/rate,c=Math.cos(omega),s=Math.sin(omega);
  const filters=[.5411961,1.306563].map(q=>{
    const alpha=s/(2*q),a0=1+alpha,b0=(1-c)/(2*a0),a1=-2*c/a0,a2=(1-alpha)/a0;
    let prev=0,last=0;
    return value=>{
      const output=b0*value+prev;
      prev=2*b0*value-a1*output+last;
      last=b0*value-a2*output;
      return output;
    };
  });
  return value=>filters[1](filters[0](value));
}

export function navigationEnvelope({iq,rate,frequency},tunedHz,cutoff=15500){
  const offset=Math.round(tunedHz-frequency*1e6);
  if(!Number.isFinite(rate)||rate<40000||!Number.isFinite(offset)||Math.abs(offset)+cutoff>rate*.45)
    throw new Error('O canal precisa caber no trecho I/Q, com '+cutoff+' Hz livres de cada lado e taxa de pelo menos 40 kS/s.');
  const count=Math.min(iq.length/2,Math.floor(rate*2),8_000_000);
  if(count<rate*.35)throw new Error('Selecione pelo menos 0,35 s de I/Q.');
  const stride=Math.max(1,Math.floor(rate/48000));
  const output=new Float64Array(Math.floor(count/stride));
  const fi=lowpass(rate,cutoff),fq=lowpass(rate,cutoff);
  const angle=tau*offset/rate,c=Math.cos(angle),s=Math.sin(angle);
  let loI=1,loQ=0,rails=0;
  for(let n=0;n<count;n++){
    const i=iq[2*n],q=iq[2*n+1];
    if(i===127||i===-128||q===127||q===-128)rails++;
    const a=fi((i*loI+q*loQ)/128),b=fq((q*loI-i*loQ)/128);
    if((n+1)%stride===0)output[Math.floor(n/stride)]=Math.hypot(a,b);
    if(n%4096===0){loI=Math.cos(angle*(n+1));loQ=Math.sin(angle*(n+1));}
    else{const previous=loI;loI=loI*c-loQ*s;loQ=loQ*c+previous*s;}
  }
  if(rails/count>.01)throw new Error('O trecho chegou ao limite digital. Repita com menos ganho.');
  return {samples:output,rate:rate/stride,seconds:count/rate,tunedHz,railPercent:100*rails/count};
}

function subcarrierFrequency(samples,rate){
  const fi=lowpass(rate,850),fq=lowpass(rate,850),bi=lowpass(rate,850),bq=lowpass(rate,850);
  const i=new Float64Array(samples.length),q=new Float64Array(samples.length);
  const deviation=new Float64Array(samples.length),envelope=new Float64Array(samples.length);
  for(let n=0;n<samples.length;n++){
    const phase=tau*subcarrier*n/rate;
    i[n]=fi(samples[n]*Math.cos(phase));q[n]=fq(-samples[n]*Math.sin(phase));
  }
  for(let n=samples.length-1;n>=0;n--){i[n]=bi(i[n]);q[n]=bq(q[n]);}
  for(let n=1;n<samples.length;n++){
    deviation[n]=Math.atan2(q[n]*i[n-1]-i[n]*q[n-1],i[n]*i[n-1]+q[n]*q[n-1])*rate/tau;
    envelope[n]=2*Math.hypot(i[n],q[n]);
  }
  return {deviation,envelope};
}

export function toneWindow(samples,rate,frequencies,halfSample=0){
  const trim=Math.round(rate*.025),stop=samples.length-trim;
  const count=stop-trim,t0=trim/rate;
  const tones=frequencies.map(hz=>({hz,real:0,imag:0}));
  let weight=0,sum=0;
  for(let n=trim;n<stop;n++){
    const window=.5-.5*Math.cos(tau*(n-trim)/(count-1));
    const signal=window*samples[n];
    weight+=window;sum+=signal;
    const time=(n-halfSample)/rate-t0;
    for(const tone of tones){
      const angle=tau*tone.hz*time;
      tone.real+=signal*Math.cos(angle);tone.imag-=signal*Math.sin(angle);
    }
  }
  const mean=sum/weight;
  return {mean,tones:tones.map(({hz,real,imag})=>({hz,amplitude:2*Math.hypot(real,imag)/weight,phase:Math.atan2(imag,real)}))};
}

export function analyzeVor(input){
  const {samples,rate}=input;
  if(!Number.isFinite(rate)||rate<40000||samples.length<rate*.35)throw new Error('Selecione um trecho válido de pelo menos 0,35 s.');
  const {deviation,envelope}=subcarrierFrequency(samples,rate);
  const am=toneWindow(samples,rate,[modulation,19,41]);
  const fm=toneWindow(deviation,rate,[modulation,19,41],.5);
  const sub=toneWindow(envelope,rate,[]).mean;
  const [am30,amLow,amHigh]=am.tones,[fm30,fmLow,fmHigh]=fm.tones;
  const amDepth=am30.amplitude/Math.max(1e-10,am.mean),subDepth=sub/Math.max(1e-10,am.mean);
  const amMargin=20*Math.log10(Math.max(1e-10,am30.amplitude)/Math.max(amLow.amplitude,amHigh.amplitude,1e-10));
  const fmMargin=20*Math.log10(Math.max(1e-10,fm30.amplitude)/Math.max(fmLow.amplitude,fmHigh.amplitude,1e-10));
  const valid=am.mean>.012&&amDepth>=.05&&subDepth>=.07&&fm30.amplitude>=140&&fm30.amplitude<=800&&amMargin>=12&&fmMargin>=12;
  const degrees=radians=>(radians*360/tau+720)%360;
  return {valid,radial:valid?degrees(fm30.phase-am30.phase):null,
    amPhase:degrees(am30.phase),fmPhase:degrees(fm30.phase),amDepth,subDepth,amMargin,fmMargin,
    deviationHz:fm30.amplitude,subcarrierErrorHz:fm.mean,carrier:am.mean};
}

export function vorExample(degrees,variant='conventional'){
  const rate=192000,seconds=1.25,frequency=113.3,offset=18500,iq=new Int8Array(rate*seconds*2);
  const angle=degrees*tau/360;
  for(let i=0;i<iq.length/2;i++){
    const t=i/rate,p=tau*modulation*t,phase=tau*offset*t;
    const delay=variant==='doppler'?0:angle,advance=variant==='doppler'?angle:0;
    const envelope=.44*(1+.30*Math.cos(p-delay)+.29*Math.cos(tau*subcarrier*t+16*Math.sin(p+advance)));
    iq[2*i]=Math.round(128*envelope*Math.cos(phase));iq[2*i+1]=Math.round(128*envelope*Math.sin(phase));
  }
  return {iq,rate,frequency,source:'Simulação · VOR '+(variant==='doppler'?'Doppler':'convencional'),time:new Date().toISOString(),
    tunedHz:Math.round(frequency*1e6+offset)};
}
