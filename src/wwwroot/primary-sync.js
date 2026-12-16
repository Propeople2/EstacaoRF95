import {fftTable,fftButterflies} from './fft-kernel.js';

const length=128,plan=fftTable(length);
function reference(mode,id){
  const real=new Float64Array(length),imag=new Float64Array(length);
  function bin(k,re,im){
    const j=plan.reverse[(k+length)%length];
    real[j]=re;imag[j]=-im;
  }
  if(mode==='LTE'){
    const root=[25,29,34][id];
    for(let k=-31;k<=31;k++){
      if(!k)continue;
      const n=k+31;
      const phase=-Math.PI*root*n*(n+1)/63;
      bin(k,Math.cos(phase),Math.sin(phase));
    }
  }else{
    // TS 38.211 7.4.2.2, tuned to the middle subcarrier of the PSS.
    const x=[0,1,1,0,1,1,1];
    for(let n=0;n<120;n++)x.push(x[n]^x[n+4]);
    for(let n=0;n<127;n++)bin(n-63,1-2*x[(n+43*id)%127],0);
  }
  fftButterflies(real,imag,plan);
  let energy=0;
  for(let n=0;n<length;n++){imag[n]=-imag[n];energy+=real[n]**2+imag[n]**2;}
  return {real,imag,energy};
}

export function findPrimarySync(capture,mode,withCandidates=false){
  if(!['LTE','NR'].includes(mode)||capture.rate!==1920000)throw Error('Use I/Q centrado no PSS a 1,92 MS/s, com espaçamento de 15 kHz.');
  const iq=capture.iq,count=Math.min(iq.length>>1,9600);
  if(count<length)throw Error('O trecho precisa ter pelo menos 128 amostras complexas.');
  const energy=new Float64Array(count+1);
  for(let n=0;n<count;n++)energy[n+1]=energy[n]+iq[n*2]**2+iq[n*2+1]**2;
  let score=0,id=null,start=null;
  const candidates=withCandidates?[0,0,0]:null;
  for(let candidate=0;candidate<3;candidate++){
    const wave=reference(mode,candidate);
    for(let at=0;at<=count-length;at++){
      const power=energy[at+length]-energy[at];
      if(!power)continue;
      let re=0,im=0;
      for(let n=0;n<length;n++){
        const j=2*(at+n),i=iq[j],q=iq[j+1];
        re+=i*wave.real[n]+q*wave.imag[n];im+=q*wave.real[n]-i*wave.imag[n];
      }
      const correlation=(re*re+im*im)/(power*wave.energy);
      if(candidates&&correlation>candidates[candidate])candidates[candidate]=correlation;
      if(correlation>score){score=correlation;id=candidate;start=at;}
    }
  }
  const detected=score>=0.65;
  return {mode,spacingHz:15000,count,threshold:0.65,score,detected,nid2:detected?id:null,
    sample:detected?(capture.firstSample??0)+start:null,source:capture.source,rate:capture.rate,frequencyMHz:capture.frequency,time:capture.time,
    ...(candidates?{candidates}:{})};
}
