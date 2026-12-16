import {demodulate} from './signal.js';
import {rfMetrics,rfMetricFftSize} from './measurements.js';

export const comparisonModes=['AM','FM','WFM','USB','LSB','CW'];

export function matchListeningLevels(tracks){
  const levels=tracks.map(track=>{
    let sum=0,peak=0;
    for(const value of track){sum+=value*value;peak=Math.max(peak,Math.abs(value));}
    return {rms:Math.sqrt(sum/track.length),peak};
  });
  if(levels.some(({rms,peak})=>!Number.isFinite(rms)||!Number.isFinite(peak)||rms<1/32768))
    throw Error('As duas vias precisam ter áudio mensurável para igualar o ganho.');
  // Match to the quieter track and attenuate both further if peaks require headroom.
  const target=Math.min(...levels.flatMap(({rms,peak})=>[rms,.98*rms/peak]));
  const db=value=>20*Math.log10(value);
  return {rmsDbfs:levels.map(({rms})=>db(rms)),targetDbfs:db(target),gains:levels.map(({rms})=>target/rms)};
}

export function comparisonProfiles(profiles,rate){
  if(!Array.isArray(profiles)||profiles.length!==2)throw Error('Informe os dois perfis de escuta.');
  return profiles.map(({mode,offsetHz,channelWidth,bandwidth},index)=>{
    const label=index?'B':'A';
    if(!comparisonModes.includes(mode)||!Number.isSafeInteger(offsetHz)||
      !Number.isSafeInteger(channelWidth)||channelWidth<1000||channelWidth>240000||
      !Number.isSafeInteger(bandwidth)||bandwidth<250||bandwidth>16000||bandwidth>channelWidth/2)
      throw Error('Confira modo, deslocamento e filtros da via '+label+'.');
    if(rate<(mode==='WFM'?240000:48000)||Math.abs(offsetHz)+channelWidth/2>rate*.45)
      throw Error('A via '+label+' fica fora da janela útil ou exige taxa I/Q maior.');
    return {mode,offsetHz,channelWidth,bandwidth};
  });
}

export function compareListening(capture,profiles){
  const pairs=capture.iq.length/2;
  if(!Number.isInteger(pairs)||pairs<rfMetricFftSize||pairs>Math.min(4000000,3*capture.rate))
    throw Error('Selecione de 2.048 pares até 3 segundos, com limite de 4 milhões de pares.');
  const settings=comparisonProfiles(profiles,capture.rate);
  const routes=settings.map(({mode,...options})=>demodulate(capture,mode,{...options,stereo:false}));
  const sampleRate=48000;
  if(routes.some(route=>!route.sampleRate||!route.audio.length))
    throw Error('Os perfis não produziram áudio em uma base comum.');
  const frames=Math.floor(sampleRate*Math.min(...routes.map(route=>route.audio.length/route.sampleRate)));
  const tracks=routes.map(route=>{
    const step=route.sampleRate/sampleRate;
    return Float32Array.from({length:frames},(_,index)=>{
      const position=index*step,first=Math.floor(position),mix=position-first;
      return route.audio[first]*(1-mix)+(route.audio[first+1]??route.audio[first])*mix;
    });
  });
  const rf=rfMetrics(capture,.5);
  return {sampleRate,frames,settings,tracks,
    spectrum:{relativeHz:rf.offsetHz,peakDbfs:rf.peak,offsetPairs:rf.firstSample,pairs:rf.samples}};
}
