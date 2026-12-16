import {decodeDfmAudio,dfmAudioRate,dfmStandardPressure} from './dfm.js';
import {readEgm96Grid,egm96Sha256} from './egm96.js';
import {readAudioPcm} from './sstv.js';
import {fmDiscriminatorAudio} from './fm-baseband.js';
import {inspectWavIQ,wavIQ} from './signal.js';
import {offlineFmInputLimit} from './dsp-studio.js';

async function addEgm96Height(result){
  const fixes=result.fixes.filter(fix=>fix.altitudeReference==='GPS-ellipsoid');
  if(!fixes.length)return result;
  try{
    const response=await fetch(new URL('./assets/egm96_15.gtx.bin',import.meta.url));
    if(!response.ok)throw Error('Grade EGM96 ausente no portátil.');
    const height=await readEgm96Grid(await response.arrayBuffer());
    for(const fix of fixes){
      const undulation=height(fix.latitude,fix.longitude);
      if(undulation===null)continue;
      fix.egm96UndulationMeters=undulation;
      fix.egm96HeightMeters=fix.altitude-undulation;
      fix.standardAtmospherePressureHpa=dfmStandardPressure(fix.egm96HeightMeters,'MSL');
    }
    result.geoid={model:'EGM96',gridArcMinutes:15,sha256:egm96Sha256};
  }catch(error){result.geoidError=error.message;}
  return result;
}

import {sessionSondeAudio} from './rs92-session.js';
let stream;
self.onmessage=async({data:{buffer,selection,wavIq,format}})=>{
  if(format==='session-start'||format==='session-push'){
    try{
      if(format==='session-start')stream=sessionSondeAudio(selection,dfmAudioRate);
      else stream.push(new Int8Array(buffer));
      self.postMessage({ack:true});
    }catch(error){self.postMessage({error:error.message});}
    return;
  }
  const segmented=format==='session-end';
  try{
    const digest=segmented?null:await crypto.subtle.digest('SHA-256',buffer);
    const sourceSha256=segmented?null:Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
    let iq;
    if(wavIq){
      const {rate,format,dataBytes,frequency,localTime}=inspectWavIQ(buffer);
      const {source,offsetHz}=wavIq;
      if(Math.abs(offsetHz)+7500>rate*.45)
        throw Error('Ajuste o canal DFM dentro da faixa útil do I/Q.');
      const bytesPerPair={cu8:2,ci16_le:4,ci24_le:6,ci32_le:8,cf32_le:8,cf64_le:16}[format];
      const samples=dataBytes/bytesPerPair;
      if(!Number.isInteger(samples)||samples<1||samples>Math.min(90*rate,offlineFmInputLimit))
        throw Error('Use um WAV I/Q com pares completos e até 90 segundos dentro do limite de amostras.');
      ({iq}=wavIQ(buffer));
      selection={source,origin:'WAV I/Q',archiveId:null,firstSample:0,endSampleExclusive:samples,samples,
        rate,format,offsetHz,frequencyHz:Number.isFinite(frequency)?Math.round(frequency*1e6):null,
        captureUtc:null,windowUtc:null,localTime:localTime??null,
        sha256:sourceSha256};
    }
    if(!selection){
      const {samples}=readAudioPcm(buffer,90,dfmAudioRate);
      const result=await addEgm96Height(decodeDfmAudio(samples));
      self.postMessage({result:{...result,format:'wav',sourceSha256}});
      return;
    }
    const {rate,offsetHz,frequencyHz,firstSample}=selection;
    // With no RF center in the file, use a reference solely for the relative DSP shift.
    const {audio,delaySeconds}=segmented?{audio:stream.finish(),delaySeconds:0}:fmDiscriminatorAudio(
      {iq:iq??new Int8Array(buffer),rate,center:frequencyHz??100_000_000},offsetHz,dfmAudioRate);
    if(segmented){
      stream=null;
      selection={...selection,sourceSampleEstimated:true,audioSamples:audio.length};
    }
    const result=decodeDfmAudio(audio);
    const fromAudio=index=>firstSample+Math.round((index/dfmAudioRate+delaySeconds)*rate);
    for(const word of result.configurationWords)word.sourceIqSample=fromAudio(word.audioSample);
    for(const identity of result.identities)
      identity.sourceIqSamples=identity.fragments.map(fragment=>fromAudio(fragment.sample));
    result.fixes=result.fixes.map(fix=>{
      const sensors=fix.sensors;
      if(sensors)sensors.sourceIqSamples=Object.fromEntries(Object.entries(sensors.sourceAudioSamples).map(
        ([key,value])=>[key,Array.isArray(value)?value.map(fromAudio):fromAudio(value)]));
      return {...fix,sourceFirstSample:fromAudio(fix.firstSample),sourceLastSample:fromAudio(fix.lastSample),
        ...(fix.identityConfirmedAt!=null?{identityConfirmedAtIqSample:fromAudio(fix.identityConfirmedAt)}:{})};
    });
    self.postMessage({result:{...await addEgm96Height(result),format:'iq',selection,sourceSha256}});
  }catch(error){self.postMessage({error:error.message});}
};
