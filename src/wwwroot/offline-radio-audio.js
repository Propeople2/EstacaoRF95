import {openAudioPcm,audioPcmRange} from './sstv.js';
import {wav} from './signal.js';

export const offlineAudioProfiles={
  wspr:{label:'WSJT-X · WSPR',rate:12000,minSeconds:114,maxSeconds:120},
  fldigi:{label:'Fldigi · áudio HF',rate:8000,minSeconds:1,maxSeconds:120}
};

export async function prepareOfflineAudio(buffer,{name,profile,start,duration,originUtc='',dialMHz=null}){
  const target=offlineAudioProfiles[profile];
  if(!target)throw new Error('Selecione um perfil de intercâmbio.');
  if(!Number.isFinite(start)||start<0||!Number.isFinite(duration)||duration<target.minSeconds||duration>target.maxSeconds)
    throw new Error('Use um início válido e uma duração de '+target.minSeconds+' a '+target.maxSeconds+' s.');
  const stamp=originUtc?Date.parse(originUtc):NaN;
  if((originUtc||profile==='wspr')&&!Number.isFinite(stamp))throw new Error('Informe o início UTC do arquivo.');
  if(dialMHz!==null&&(!Number.isFinite(dialMHz)||dialMHz<.001||dialMHz>6000))
    throw new Error('Informe a sintonia entre 0,001 e 6.000 MHz, ou deixe em branco.');
  const pcm=openAudioPcm(buffer,Infinity,2,{allowUnsigned8:true});
  const firstSample=Math.round(start*pcm.rate),pairs=Math.round(duration*pcm.rate),endSampleExclusive=firstSample+pairs;
  if(endSampleExclusive>pcm.frames)throw new Error('O WAV não contém todo o intervalo selecionado.');
  const windowStamp=Number.isFinite(stamp)?stamp+firstSample*1000/pcm.rate:null;
  const windowUtc=windowStamp===null?null:new Date(windowStamp).toISOString();
  if(profile==='wspr'&&windowStamp%120000!==0)
    throw new Error('Para WSPR, alinhe o início do trecho ao minuto par em UTC.');
  const filename=profile==='wspr'?windowUtc.slice(2,10).replaceAll('-','')+'_'+windowUtc.slice(11,16).replace(':','')+'.wav':
    'rf95-fldigi-audio.wav';
  const {samples}=audioPcmRange(pcm,target.rate,firstSample,endSampleExclusive);
  const audio=wav({audio:samples,sampleRate:target.rate});
  const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
    byte=>byte.toString(16).padStart(2,'0')).join('');
  const [sourceHash,outputHash]=await Promise.all([digest(buffer),digest(audio)]);
  return {audio,facts:{format:'estacao-rf95-intercambio-wav',profile,
    source:{name,bytes:buffer.byteLength,sha256:sourceHash,rate:pcm.rate,channels:pcm.channels,
      channel:pcm.channels===2?'esquerdo':'mono',originUtc:Number.isFinite(stamp)?new Date(stamp).toISOString():null,
      firstSample,endSampleExclusive,windowUtc,dialHz:dialMHz===null?null:Math.round(dialMHz*1e6)},
    output:{file:filename,sha256:outputHash,channels:1,rate:target.rate,bits:16,frames:samples.length}}};
}
