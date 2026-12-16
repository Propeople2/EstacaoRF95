import {sondeGpsClock} from './rs41.js';
import {readMeteomodemSensors} from './meteomodem-sensors.js';

export const meteomodemAudioRate=48000;
const sync=0x99994c99,syncChips=32;
// Parity masks for the low byte of the Meteomodem linear checksum update,
// using the previous checksum in bits 23–8 and the incoming byte in bits 7–0.
const checksumMasks=[0x402a01,0x201580,0x502041,0x2810a0,0x140850,0x0a0428,0x050214,0x02810a];
const profiles={
  M10:{chipRate:9615,type:0x9f,minSize:101,maxSize:165},
  M20:{chipRate:9600,type:0x20,minSize:68,maxSize:134}
};

function checksum(bytes){
  let state=0;
  for(const byte of bytes){
    const word=(state<<8)|byte;
    let low=0;
    for(const mask of checksumMasks){
      let bits=(word&mask)>>>0;
      bits^=bits>>>16;
      bits^=bits>>>8;
      bits^=bits>>>4;
      low=(low<<1)|((0x6996>>>(bits&15))&1);
    }
    state=((state&255)<<8)|low;
  }
  return state;
}

function u24(view,offset){
  return view.getUint8(offset)*65536+view.getUint16(offset+1);
}

function serialNumber(view,model){
  if(model==='M20'){
    const key=view.getUint8(0x12)|(view.getUint8(0x13)<<8)|(view.getUint8(0x14)<<16);
    if(!key)return null;
    const yearMonth=key&127;
    return `${Math.floor(yearMonth/12)}${String(yearMonth%12+1).padStart(2,'0')}-${((key>>7)&7)+1}-${key>>23}${String((key>>10)&8191).padStart(4,'0')}`;
  }
  if(!view.getUint32(0x5d)&&!view.getUint8(0x61))return null;
  const date=view.getUint8(0x5f),unit=view.getUint16(0x60,true);
  return `${(date>>4).toString(16).toUpperCase()}${String(date&15).padStart(2,'0')} ${(view.getUint8(0x5d)&15).toString(16).toUpperCase()} ${unit>>13}${String(unit&8191).padStart(4,'0')}`;
}

function readTelemetry(bytes,model){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const m20=model==='M20',scale=m20?1e6:2**32/360;
  const rawWeek=view.getUint16(m20?0x1a:0x20);
  const towMs=m20?u24(view,0x0f)*1000:view.getUint32(0x0a);
  const satellites=m20?null:view.getUint8(0x1e);
  const fixStatus=m20?null:bytes[0x1d];
  const gpsFix=m20?null:bytes[2]!==0x20||satellites===0||(fixStatus&1)!==0?'none':
    (fixStatus&4)!==0?'2d':'3d';
  const navTime=gpsFix!=='none'&&rawWeek>=1304&&rawWeek<=4000?sondeGpsClock(rawWeek,towMs):null;
  const utcOffset=m20?navTime?.leapSeconds:view.getUint8(0x1f);
  const utc=navTime&&utcOffset>=13&&utcOffset<=32
    ?new Date(Date.UTC(1980,0,6)+rawWeek*604800000+towMs-utcOffset*1000).toISOString():null;
  const latitude=view.getInt32(m20?0x1c:0x0e)/scale,longitude=view.getInt32(m20?0x20:0x12)/scale;
  const altitude=m20?u24(view,0x08)/100:view.getInt32(0x16)/1000;
  const divisor=m20?100:200;
  const east=view.getInt16(m20?0x0b:0x04)/divisor,north=view.getInt16(m20?0x0d:0x06)/divisor;
  const rise=view.getInt16(m20?0x18:0x08)/divisor;
  const position=navTime&&gpsFix!=='2d'&&(latitude!==0||longitude!==0||altitude!==0)&&
    Math.abs(latitude)<=90&&Math.abs(longitude)<=180&&altitude>=-1000&&altitude<=60000
    ?{latitude,longitude,altitude,east,north,rise,speed:Math.hypot(east,north),
      course:east||north?(Math.atan2(east,north)*180/Math.PI+360)%360:null}:null;
  return {model,serial:serialNumber(view,model),sequence:bytes[m20?0x15:0x62],
    gpsWeek:rawWeek,gpsTimeOfWeekMs:towMs,utc,satellites,gpsFix,position,bytes:bytes.length,
    sensors:readMeteomodemSensors(view,model)};
}

function unpack(samples,sample,step,model,profile){
  const bytes=new Uint8Array(profile.maxSize);
  let previous=null,size=2;
  for(let offset=0;offset<size;offset++){
    for(let bit=0;bit<8;bit++){
      const first=Math.round(sample+(syncChips+offset*16+bit*2)*step);
      const second=Math.round(first+step);
      if(second+1>=samples.length)return {state:'truncated'};
      const level=(samples[second-1]+samples[second]+samples[second+1])>=
        (samples[first-1]+samples[first]+samples[first+1]);
      bytes[offset]=(bytes[offset]<<1)|Number(level===previous);
      previous=level;
    }
    if(offset===1){
      size=bytes[0]+1;
      if(bytes[1]!==profile.type||size<profile.minSize||size>profile.maxSize)return {state:'unrelated'};
    }
  }
  const expected=bytes[size-2]*256+bytes[size-1];
  if(checksum(bytes.subarray(0,size-2))!==expected)return {state:'rejected'};
  return {state:'accepted',frame:{...readTelemetry(bytes.subarray(0,size),model),sample}};
}

export function decodeMeteomodemAudio(samples){
  const accepted=[],failures=[];
  for(const [model,profile] of Object.entries(profiles)){
    const step=meteomodemAudioRate/profile.chipRate;
    for(let start=0;start<samples.length;start+=meteomodemAudioRate){
      const limit=Math.min(samples.length,start+meteomodemAudioRate+Math.ceil(syncChips*step));
      const levels=[];
      for(let i=start;i<limit;i+=11)levels.push(samples[i]);
      levels.sort((a,b)=>a-b);
      const low=levels[Math.floor(levels.length*.02)],high=levels[Math.floor(levels.length*.98)];
      if(!(high-low>.001))continue;
      const center=(high+low)/2;
      for(let phase=0;phase<Math.ceil(step);phase++){
        let history=0;
        for(let chip=0;;chip++){
          const at=Math.round(start+phase+chip*step);
          if(at>=limit)break;
          history=((history<<1)|Number(samples[at]>center))>>>0;
          if(chip<syncChips-1||(history!==sync&&history!==(~sync>>>0)))continue;
          const sample=start+phase+(chip-syncChips+1)*step;
          if(sample>=start+meteomodemAudioRate)continue;
          const result=unpack(samples,sample,step,model,profile);
          if(result.state==='accepted')accepted.push(result.frame);
          else if(result.state!=='unrelated')failures.push({sample,state:result.state});
        }
      }
    }
  }
  const frames=[];
  for(const frame of accepted.sort((a,b)=>a.sample-b.sample)){
    if(!frames.length||frame.sample-frames.at(-1).sample>12)
      frames.push({...frame,sample:Math.round(frame.sample)});
  }
  const counts={rejected:0,truncated:0};
  let previous=-Infinity;
  let acceptedIndex=0;
  for(const {sample,state} of failures.sort((a,b)=>a.sample-b.sample)){
    while(acceptedIndex<frames.length&&frames[acceptedIndex].sample<sample-12)acceptedIndex++;
    if(sample-previous<=12||Math.abs((frames[acceptedIndex]?.sample??Infinity)-sample)<=12)continue;
    counts[state]++;
    previous=sample;
  }
  return {frames,...counts};
}
