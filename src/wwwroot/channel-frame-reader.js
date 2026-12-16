import {fmDiscriminatorAudio} from './fm-baseband.js';
import {dmrAudioRate,inspectDmrAudio} from './dmr.js';
import {dstarAudioRate,inspectDstarAudio} from './dstar.js';
import {p25AudioRate,inspectP25Audio} from './p25-audio.js';
import {m17AudioRate,inspectM17Baseband} from './m17-baseband.js';
import {ysfAudioRate,inspectYsfAudio} from './ysf.js';
import {nxdnAudioRate,readNxdnAudio} from './nxdn-iq.js';
import {controlFields} from './p25-control.js';
import {readDpmrIq} from './dpmr-iq.js';
import {readTdmaIq} from './p25-tdma-iq.js';
import {decodeG3ruhIq} from './g3ruh.js';
import {readBschIq} from './tetra-iq.js';
import {rs41AudioRate,inspectRs41Audio} from './rs41-audio.js';

const formats={
  RS41:{rate:rs41AudioRate,overlap:1,read:audio=>audio.length<25600?[]:
    inspectRs41Audio(audio,true).frames.filter(frame=>frame.status),
    time:r=>r.audioSeconds,label:r=>r.status.id+' · quadro '+r.status.frame},
  'TETRA BSCH':{readIq:input=>readBschIq(input).rows,label:r=>'BSCH '+r.mcc+' / '+r.mnc+' · slot '+r.slot},
  'AX.25 G3RUH':{readIq:input=>{
    if(input.iq.length/2<input.rate*.04)return [];
    return decodeG3ruhIq(input,0).packets.map(packet=>({...packet,sampleOffset:Math.round(packet.time*input.rate)}));
  },label:r=>r.source+' → '+r.destination+' · FCS '+r.fcs.toString(16).toUpperCase().padStart(4,'0')},
  'dPMR CCH':{readIq:input=>readDpmrIq(input).rows.map(({voice,frameSampleOffset,sampleOffset,seconds,...control})=>({
    ...control,sampleOffset
  })),label:r=>'CCH '+r.frame+' · CRC válido'},
  'P25-II MAC':{readIq:input=>readTdmaIq(input).rows,label:r=>'MAC '+r.duid+' · CRC válido'},
  YSF:{rate:ysfAudioRate,read:audio=>inspectYsfAudio(audio).rows,time:r=>r.seconds,
    label:r=>'FICH '+r.informationHex+' · DG-ID '+r.dgId},
  M17:{rate:m17AudioRate,read:audio=>inspectM17Baseband(audio).rows.filter(r=>r.protectedCode===0),
    time:r=>r.seconds,label:r=>r.source+' → '+r.destination+' · CRC válido'},
  DMR:{rate:dmrAudioRate,read:audio=>inspectDmrAudio(audio,false).rows,time:r=>r.offsetSeconds,
    label:r=>r.origin+' · '+r.kind},
  'D-STAR':{rate:dstarAudioRate,read:audio=>inspectDstarAudio(audio).headers.filter(r=>r.valid),time:r=>r.audioSeconds,
    label:r=>r.polarity+' · FCS válido'},
  P25:{rate:p25AudioRate,read:audio=>inspectP25Audio(audio).frames,time:r=>r.seconds,label:r=>'NAC '+r.nac.toString(16).toUpperCase()},
  'P25 TSBK':{rate:p25AudioRate,read:audio=>(inspectP25Audio(audio).control?.rows??[]).filter(r=>!r.protectedBlock&&!r.manufacturer),
    time:r=>r.seconds,label:r=>'TSBK '+r.kind+' · NAC '+r.nac.toString(16).toUpperCase()}
};
for(const baud of [2400,4800]){
  formats['NXDN '+baud]={rate:nxdnAudioRate,read:audio=>readNxdnAudio(audio,baud).rows,time:r=>r.seconds,
    label:r=>'SACCH · RAN '+r.ran+' · '+r.fragment.toString(16).toUpperCase().padStart(5,'0')};
}
export const channelFrameModes=Object.keys(formats);
export function readChannelFrames(previous,{iq,rate,frequencyHz,first,end,mode,segment}){
  const format=formats[mode];
  const tail=previous?.end===first&&previous.mode===mode&&previous.segment===segment&&
    previous.rate===rate&&previous.frequencyHz===frequencyHz?previous.tail:null;
  const tables=mode==='P25 TSBK'?(tail?previous.tables:new Map()):null;
  const analysisFirst=first-(tail?.length??0)/2;
  const missingBefore=previous?.mode===mode?Math.max(0,first-previous.end):0;
  const joined=new Int8Array((tail?.length??0)+iq.length);
  if(tail)joined.set(tail);
  joined.set(iq,tail?.length??0);
  const keep=Math.ceil(rate*(format.overlap??.5));
  const seen=tail?previous.seen.filter(n=>n>=analysisFirst-rate*.002):[];
  const frames=[];
  if(joined.length>=128){
    const input={iq:joined,rate,center:frequencyHz,offsetHz:0};
    const demod=format.readIq?null:fmDiscriminatorAudio(input,0,format.rate);
    const rows=demod?format.read(demod.audio):format.readIq(input);
    for(const row of rows){
      const offset=demod?Math.round((format.time(row)+demod.delaySeconds)*rate):row.sampleOffset;
      const firstSample=analysisFirst+offset;
      if(seen.some(n=>Math.abs(firstSample-n)<rate*.002))continue;
      seen.push(firstSample);
      if(tables){
        if(!tables.has(row.nac))tables.set(row.nac,new Map());
        const bytes=Uint8Array.from(row.hex.match(/../g),v=>parseInt(v,16));
        Object.assign(row,controlFields(row.opcode,bytes,tables.get(row.nac)));
      }
      frames.push({...row,firstSample,label:format.label(row)});
    }
  }
  return {state:{end,mode,segment,rate,frequencyHz,tables,seen,tail:joined.slice(-keep*2)},result:{first,end,mode,segment,analysisFirst,missingBefore,
    accepted:frames.length,frames,text:frames.map(f=>f.label).join(' · ')}};
}
