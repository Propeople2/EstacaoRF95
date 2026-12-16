import {fftSpectrum} from './signal.js';

const tau=2*Math.PI;
export const maximumDopplerPairs=12_000_000;

export function correctOrbitalDoppler({iq,rate,frequency},{points,nominalHz,utc,centered=false}){
  const count=iq.length/2;
  const lastTime=utc+(count-1)*1000/rate;
  if(!Number.isInteger(rate)||rate<8000||rate>20e6||!Number.isInteger(count)||count<1024||count>maximumDopplerPairs||
    !Number.isFinite(frequency)||!Number.isFinite(nominalHz)||nominalHz<1e6||nominalHz>6e9||!Number.isFinite(utc))
    throw new Error('Informe o início UTC, a captura I/Q e uma frequência nominal válida.');
  if(!Array.isArray(points)||points.length<2||points.some((point,index)=>!Number.isFinite(point.time)||
    !Number.isFinite(point.doppler)||(index>0&&point.time<=points[index-1].time)))
    throw new Error('Selecione uma curva Doppler válida com tempos UTC crescentes.');
  if(utc<points[0].time||lastTime>points.at(-1).time+.00001)
    throw new Error('O trecho I/Q precisa estar inteiramente dentro da previsão da passagem. Revise o UTC.');
  const centerHz=Math.round(frequency*1e6),tune=nominalHz-centerHz;
  const at=(p,next,time)=>p.doppler+(next.doppler-p.doppler)*(time-p.time)/(next.time-p.time);
  const bounds=points.filter(point=>point.time>=utc&&point.time<=lastTime).map(point=>point.doppler);
  let segment=0;
  while(points[segment+1].time<utc)segment++;
  let lastSegment=segment;
  while(points[lastSegment+1].time<lastTime-.00001)lastSegment++;
  bounds.push(at(points[segment],points[segment+1],utc),at(points[lastSegment],points[lastSegment+1],lastTime));
  if(Math.abs(tune)>rate*.42||bounds.some(doppler=>Math.abs(tune+doppler)>rate*.42||Math.abs(doppler)>rate*.40))
    throw new Error('A portadora prevista se aproxima demais da borda do I/Q. Use uma captura centrada na frequência correta.');
  let peakSquared=0;
  for(let i=0;i<iq.length;i+=2)peakSquared=Math.max(peakSquared,iq[i]*iq[i]+iq[i+1]*iq[i+1]);
  const scale=peakSquared>127**2?127/Math.sqrt(peakSquared):1;
  const corrected=new Int8Array(iq.length);
  const relative=points.map(point=>({...point,time:point.time-utc}));
  let phase=0;
  for(let n=0;n<count;n++){
    const time=n*1000/rate;
    while(segment<lastSegment&&time>relative[segment+1].time)segment++;
    const step=at(relative[segment],relative[segment+1],time)+(centered?tune:0);
    const cosine=Math.cos(phase)*scale,sine=Math.sin(phase)*scale,i=iq[2*n],q=iq[2*n+1];
    corrected[2*n]=Math.round(i*cosine-q*sine);corrected[2*n+1]=Math.round(i*sine+q*cosine);
    phase-=tau*step/rate;
    if((n&8191)===8191)phase%=tau;
  }
  const size=Math.min(8192,2**Math.floor(Math.log2(count))),resultHz=centered?nominalHz:centerHz;
  const measurements=[0,.5,1].map(position=>{
    const start=Math.round((count-size)*position);
    const before=fftSpectrum(iq,size,start),after=fftSpectrum(corrected,size,start);
    const peak=(data,center)=>{
      let index=0;
      for(let n=1;n<data.length;n++)if(data[n]>data[index])index=n;
      return data[index]>-120?center+(index-size/2)*rate/size:null;
    };
    return {position,utc:new Date(utc+(start+size/2)*1000/rate).toISOString(),beforeHz:peak(before,centerHz),afterHz:peak(after,resultHz),
      ...(position===.5?{before,after}:{})};
  });
  return {iq:corrected,rate,frequency:resultHz/1e6,centerHz,nominalHz,utc:new Date(utc).toISOString(),
    spanMs:count*1000/rate,scale,dopplerMin:Math.min(...bounds),dopplerMax:Math.max(...bounds),measurements};
}

export function orbitalDriftExample(){
  const rate=192000,nominalHz=137100000,frequency=137.09,utc=Date.UTC(2025,0,7,8,20),duration=2;
  const points=[{time:utc,doppler:1850},{time:utc+duration*1000,doppler:-1650}];
  const count=rate*duration,iq=new Int8Array(count*2);
  for(let n=0;n<count;n++){
    const seconds=n/rate,phase=tau*((nominalHz-frequency*1e6+1850)*seconds-875*seconds*seconds);
    iq[2*n]=Math.round(75*Math.cos(phase));iq[2*n+1]=Math.round(75*Math.sin(phase));
  }
  const capture={iq,rate,frequency,time:new Date(utc).toISOString(),source:'Simulação · deriva orbital'};
  return {capture,points,nominalHz,utc};
}
