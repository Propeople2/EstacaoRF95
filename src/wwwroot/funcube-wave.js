import {readFuncubeIq} from './ao40.js';
import {funcubeMissions} from './funcube.js';
import {openAudioPcm} from './sstv.js';

// The energy envelope of pulse-shaped BPSK carries a line at the symbol clock.
function estimateClock(pcm){
  const count=Math.min(pcm.frames,8*pcm.rate),energy=new Float64Array(count);
  let mean=0;
  for(let index=0;index<count;index++){
    energy[index]=pcm.sample(index)**2;
    mean+=energy[index]/count;
  }
  if(mean===0)return null;
  for(let index=0;index<count;index++)energy[index]=(energy[index]-mean)*(.5-.5*Math.cos(2*Math.PI*index/(count-1)));
  function power(hz){
    const coeff=2*Math.cos(2*Math.PI*hz/pcm.rate);
    let prev=0,older=0;
    for(const value of energy){const next=value+coeff*prev-older;older=prev;prev=next;}
    return prev*prev+older*older-coeff*prev*older;
  }
  const candidates=[];
  for(let hz=1188;hz<=1212;hz+=.25)candidates.push({hz,power:power(hz)});
  candidates.sort((a,b)=>b.power-a.power);
  const best=candidates[0],median=candidates[Math.floor(candidates.length/2)].power;
  return best.power>6*median?best.hz:null;
}

export function readFuncubeWave(buffer,carrierHz,profile='fc1'){
  const pcm=openAudioPcm(buffer,60,1);
  const mission=profile==='fc1'?'FUNcube-1':funcubeMissions[profile];
  if(pcm.rate<9600||pcm.frames<Math.ceil(5200*pcm.rate/1212))
    throw Error('Use WAV mono de pelo menos 9,6 kHz com um quadro '+mission+' completo.');
  if(!Number.isFinite(carrierHz)||carrierHz<650||carrierHz+650>=pcm.rate/2)
    throw Error('Informe uma portadora de áudio compatível com a taxa do WAV.');
  // The existing channel integrator mixes real audio to baseband. No resampling of source indices.
  const iq=new Int8Array(pcm.frames*2);
  let peak=0;
  for(let index=0;index<pcm.frames;index++)peak=Math.max(peak,Math.abs(pcm.sample(index)));
  if(peak===0)throw Error('Nenhum quadro '+mission+' com sincronismo e Reed–Solomon válidos.');
  for(let index=0;index<pcm.frames;index++)iq[index*2]=Math.round(120*pcm.sample(index)/peak);
  let symbolRate=1200;
  let result=pcm.frames>=Math.ceil(5200*pcm.rate/symbolRate)?readFuncubeIq(iq,pcm.rate,carrierHz,true,symbolRate,profile):null;
  if(!result?.frames.length){
    symbolRate=estimateClock(pcm);
    if(symbolRate===null||pcm.frames<Math.ceil(5200*pcm.rate/symbolRate))
      throw Error('Nenhum quadro '+mission+' com sincronismo e Reed–Solomon válidos. Confira o tom de áudio.');
    result=readFuncubeIq(iq,pcm.rate,carrierHz,false,symbolRate,profile);
  }
  return {...result,rate:pcm.rate,symbolRate,carrierHz};
}
