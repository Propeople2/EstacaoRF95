import {toneWindow} from './vor.js';

export const ilsChannels={
  loc:{name:'Localizador',min:108.1,max:111.95,tuned:110.3,nominalSum:.40},
  gs:{name:'Glide slope',min:329.15,max:335,tuned:332.1,nominalSum:.80}
};

export function analyzeIls({samples,rate}){
  if(!Number.isFinite(rate)||rate<40000||samples.length<rate*.35)throw new Error('Selecione um trecho válido de pelo menos 0,35 s.');
  const {mean,tones}=toneWindow(samples,rate,[90,150,78,102,138,162]);
  const [low,high,lowGuardA,lowGuardB,highGuardA,highGuardB]=tones;
  const depth=tone=>tone.amplitude/Math.max(1e-10,mean);
  const margin=(signal,a,b)=>20*Math.log10(Math.max(signal.amplitude,1e-10)/Math.max(a.amplitude,b.amplitude,1e-10));
  const m90=depth(low),m150=depth(high),margin90=margin(low,lowGuardA,lowGuardB),margin150=margin(high,highGuardA,highGuardB);
  const sdm=m90+m150;
  const valid=mean>.012&&m90>=.03&&m150>=.03&&sdm>=.12&&sdm<=1.1&&margin90>=12&&margin150>=12;
  return {valid,ddm:valid?m90-m150:null,sdm,m90,m150,phase90:low.phase,phase150:high.phase,margin90,margin150,carrier:mean};
}

export function ilsExample(kind,ddm){
  const {name,tuned,nominalSum}=ilsChannels[kind];
  const rate=192000,frequency=tuned-.019,tunedHz=Math.round(tuned*1e6),seconds=1.25;
  const m90=(nominalSum+ddm)/2,m150=(nominalSum-ddm)/2;
  const iq=new Int8Array(rate*seconds*2);
  for(let n=0;n<iq.length/2;n++){
    const t=n/rate,p=2*Math.PI*t,phase=p*19000;
    const amplitude=.44*(1+m90*Math.cos(p*90)+m150*Math.cos(p*150+.31));
    iq[2*n]=Math.round(amplitude*128*Math.cos(phase));iq[2*n+1]=Math.round(amplitude*128*Math.sin(phase));
  }
  return {iq,rate,frequency,source:'Simulação · ILS '+name,time:new Date().toISOString(),tunedHz};
}
