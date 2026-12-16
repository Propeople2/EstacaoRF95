import {fmDiscriminatorAudio} from './fm-baseband.js';
import {decodeMeteomodemAudio,meteomodemAudioRate} from './meteomodem.js';
import {inspectRs41Audio} from './rs41-audio.js';
import {isolate126} from './channel-slice126.js';

// Inspect a centred weather channel. A spectral resemblance or sync hit alone
// is insufficient. Keep the synchronous preview bounded on long recordings.
export function sondeEvidence127(c){
  const {iq,rate,frequency}=c??{};
  if(!(iq instanceof Int8Array)||iq.length%2||!Number.isFinite(frequency)||
     frequency<400.15||frequency>406||!Number.isFinite(rate)||rate<24000||rate>20e6||
     iq.length/2<rate*(32+68*16)/9600)return [];
  const pairs=Math.min(Math.floor(3*rate),4000000);
  let channel={iq:iq.subarray(0,2*pairs),rate,frequency};
  if(rate>120000)channel=isolate126(channel,frequency,24000);
  if(!channel)return [];
  const {audio}=fmDiscriminatorAudio({iq:channel.iq,rate:Math.round(channel.rate),
    center:Math.round(frequency*1e6)},0,meteomodemAudioRate);
  const results=[];
  // decodeMeteomodemAudio validates sync, type-specific length and checksum.
  const {frames}=decodeMeteomodemAudio(audio);
  for(const model of ['M10','M20']){
    const frame=frames.find(f=>f.model===model&&f.serial);
    if(frame)results.push({name:model,confirmed:true,
      detail:'Meteomodem '+frame.serial+' · checksum OK · '+frame.bytes+' bytes'});
  }
  if(audio.length>=320*8*10){
    const frame=inspectRs41Audio(audio,false).frames.find(f=>f.status?.id&&f.validBlocks>0);
    if(frame)results.push({name:'RS41',confirmed:true,
      detail:'Vaisala '+frame.status.id+' · CRC OK · ID #'+frame.status.frame});
  }
  return results;
}
