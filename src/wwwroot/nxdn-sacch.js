import {readAmbeChannelWord} from './ambe-channel.js';
import {viterbi} from './m17.js';

// Fixed air-interface whitening mask for one aligned NXDN frame.
const whitening=[
  0x00,0x00,0x00,0x82,0xA0,0x88,0x8A,0x00,0xA2,0xA8,0x82,0x8A,
  0x82,0x02,0x20,0x08,0x8A,0x20,0xAA,0xA2,0x82,0x08,0x22,0x8A,
  0xAA,0x08,0x28,0x88,0x28,0x28,0x00,0x0A,0x02,0x82,0x20,0x28,
  0x82,0x2A,0xAA,0x20,0x22,0x80,0xA8,0x8A,0x08,0xA0,0xAA,0x02];
// Internal frame material is omitted by JSON and structured clone.
const payload=Symbol('voice channel');
const control=Symbol('frame control');
function usableSteal(part,vcall){
  const option=(part.lich>>>2)&3,frames=part[control];
  const expected=option===0?2:1;
  return option===3||frames.length===expected&&frames.every(frame=>frame.messageType===1?
    frame.hex.slice(0,18)===vcall:[0x10,0x32,0x33].includes(frame.messageType));
}
function readClearVoice(parts,baud,vcall,voiceMode){
  // At 9,600 bit/s EHR, the even frames carry FACCH1 instead of audio.
  const alternate=baud===4800||voiceMode===2;
  const data=new Uint8Array((alternate?8:16)*7);
  const occupied=[];
  let offset=0,corrections=0;
  for(const [index,part] of parts.entries()){
    const option=(part.lich>>>2)&3;
    if(alternate&&index%2===1){
      const frames=part[control];
      if(option!==0||frames.length!==2||frames.some(frame=>frame.messageType===3||frame.messageType===8||
        (frame.messageType===1&&frame.hex.slice(0,18)!==vcall)))return null;
      continue;
    }
    if(!part[payload]||(alternate&&option!==3))return null;
    // Only a verified clear call refresh or status/idle control may replace audio.
    if(!usableSteal(part,vcall))return null;
    for(let frame=0;frame<4;frame++){
      if(option===0||(option===1&&frame<2)||(option===2&&frame>=2))continue;
      const word=readAmbeChannelWord(i=>bit(part[payload],frame*72+i));
      if(!word)return null;
      occupied.push(index*4+frame);
      data.set(word.bytes,offset);offset+=7;corrections+=word.corrections;
    }
  }
  if(!offset)return null;
  return offset===data.length?{data,corrections}:{data:data.slice(0,offset),corrections,occupied,slotCount:16};
}
function readClearEfr(parts,vcall){
  const units=[];
  for(const [index,part] of parts.entries()){
    if(!part[payload]||!usableSteal(part,vcall))return null;
    const option=(part.lich>>>2)&3;
    for(const half of [1,2]){
      if(option===0||option===half)continue;
      const bytes=part[payload].subarray((half-1)*18,half*18);
      units.push({slot:index*2+half-1,half,hex:toHex(bytes)});
    }
  }
  return units.length?{units,slotCount:8,unitBits:144,slotMilliseconds:20}:null;
}
const toHex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('').toUpperCase();
const bit=(bytes,i)=>(bytes[i>>3]>>(7-i%8))&1;

function readFacchHalf(frame,startBit){
  const encoded=new Int8Array(192).fill(-1);
  for(let pos=0,j=0;pos<192;pos++){
    if(pos%4===1)continue;
    encoded[pos]=bit(frame,startBit+9*(j%16)+Math.floor(j/16));j++;
  }
  const {bytes,corrections}=viterbi(encoded);
  let crc=0xfff;
  for(let i=0;i<80;i++){
    const feedback=(crc>>>11)^bit(bytes,i);
    crc=((crc<<1)&0xfff)^(feedback?0x80f:0);
  }
  if(crc!==((bytes[10]<<4)|(bytes[11]>>4)))return null;
  return {messageType:bytes[0]&63,crc,distance:corrections,
    hex:Array.from(bytes.subarray(0,10),byte=>byte.toString(16).padStart(2,'0')).join('').toUpperCase()};
}

export function assembleNxdnSacch(rows,baud=null){
  const messages=[];
  let parts=[];
  for(const row of rows){
    const previous=parts.at(-1),type=(row.lich>>4)&3;
    if(type!==2){parts=[];continue;}
    if(row.structure===3){parts=[row];continue;}
    if(!previous)continue;
    const contiguous=baud?Math.abs((row.seconds-previous.seconds)*baud-192)<=2:
      row.offset===previous.offset+48;
    if(!contiguous||row.ran!==previous.ran||((row.lich^previous.lich)&0xc2)||
       row.inverted!==previous.inverted||row.structure!==previous.structure-1){parts=[];continue;}
    parts.push(row);
    if(row.structure!==0)continue;
    const bytes=new Uint8Array(9);
    let pos=0;
    for(const part of parts)for(let shift=17;shift>=0;shift--,pos++)
      bytes[pos>>3]|=((part.fragment>>shift)&1)<<(7-pos%8);
    const start=parts[0],messageType=bytes[0]&63;
    const cipher=bytes[7]>>>6,callType=bytes[2]>>>5,voiceMode=bytes[2]&31;
    const hex=toHex(bytes),clearGroup=messageType===1&&cipher===0&&callType<=1;
    const voice=clearGroup&&(voiceMode===0||voiceMode===2&&baud!==2400)?readClearVoice(parts,baud,hex,voiceMode):null;
    const efr=clearGroup&&voiceMode===3&&baud!==2400?readClearEfr(parts,hex):null;
    messages.push({...(voice?{voice}:{}),...(efr?{efr}:{}),ran:row.ran,direction:row.direction,rfFamily:row.lich>>>6,inverted:row.inverted,messageType,
      hex,
      ...(baud?{seconds:start.seconds,lastFrameSeconds:row.seconds}:{offset:start.offset,endOffsetExclusive:row.offset+48}),
      ...(messageType===1?{sourceUnit:bytes[3]*256+bytes[4],destination:bytes[5]*256+bytes[6],
        group:callType<=1,callType,cipher,voiceMode}:{})});
    parts=[];
  }
  return messages;
}

export function readNxdnFrames(bytes){
  if(!bytes.length||bytes.length%48)throw Error('Use quadros NXDN alinhados de 48 bytes, com sincronismo e embaralhamento de ar.');
  if(bytes.length>48*4096)throw Error('O limite é 4096 quadros NXDN.');
  const rows=[],facch=[],rejected={sync:0,lich:0,unsupported:0,crc:0};
  for(let offset=0;offset<bytes.length;offset+=48){
    const raw=bytes.subarray(offset,offset+48);
    if(raw[0]!==0xcd||raw[1]!==0xf5||raw[2]>>4!==9){rejected.sync++;continue;}
    const head=Uint8Array.from(raw,(x,i)=>x^whitening[i]);
    let lich=0,fill=1;
    for(let i=20;i<36;i+=2){lich=(lich<<1)|bit(head,i);fill&=bit(head,i+1);}
    const family=lich>>6,type=(lich>>4)&3;
    if(!fill||(lich&1)!==Number([8,11].includes(lich>>4))){rejected.lich++;continue;}
    if((family!==1&&family!==2)||type===1){rejected.unsupported++;continue;}
    const option=(lich>>2)&3;
    const frameControl=[];
    for(const half of [1,2]){
      if(type!==0&&(type!==2||(option!==0&&option!==half)))continue;
      const value=readFacchHalf(head,96+144*(half-1));
      if(value){frameControl.push(value);facch.push({offset,half,...value});}
    }
    const encoded=new Int8Array(72).fill(-1);
    for(let pos=0,j=0;pos<72;pos++){
      if(pos%6===5)continue;
      encoded[pos]=bit(head,36+5*(j%12)+Math.floor(j/12));j++;
    }
    const {bytes:data,corrections}=viterbi(encoded);
    let crc=63;
    for(let i=0;i<26;i++){
      const feedback=(crc>>5)^bit(data,i);
      crc=((crc<<1)&63)^(feedback?0x27:0);
    }
    if(crc!==(data[3]&63)){rejected.crc++;continue;}
    rows.push({[payload]:head.subarray(12),[control]:frameControl,offset,lich,ran:data[0]&63,structure:data[0]>>6,fragment:(data[1]<<10)|(data[2]<<2)|(data[3]>>6),
      crc,distance:corrections,direction:lich&2?'Saída':'Entrada'});
  }
  return {frames:bytes.length/48,rows,facch,messages:assembleNxdnSacch(rows),rejected};
}

// Grow a clip forward from the selected, independently validated VCALL.
export function nxdnVoiceClip(report,index){
  const first=report?.messages[index];
  if(!first?.voice)return [];
  const parts=[first.voice];
  let previous=first;
  for(const next of report.messages.slice(index+1)){
    if(!next.voice||next.ran!==first.ran||next.rfFamily!==first.rfFamily||
       next.direction!==first.direction||next.inverted!==first.inverted||
       next.sourceUnit!==first.sourceUnit||next.destination!==first.destination||
       next.callType!==first.callType)break;
    const contiguous=report.baud?Math.abs((next.seconds-previous.lastFrameSeconds)*report.baud-192)<=2:
      next.offset===previous.endOffsetExclusive;
    if(!contiguous||parts.length===375)break; // 6,000 AMBE words per codec request.
    parts.push(next.voice);
    previous=next;
  }
  return parts;
}

export function nxdnWavWithGaps(wave,parts){
  const samplesPerWord=160,bytesPerWord=2*samplesPerWord;
  const occupied=[];
  let slots=0;
  for(const {data,occupied:positions,slotCount} of parts){
    const count=data.length/7;
    for(let i=0;i<count;i++)occupied.push(slots+(positions?.[i]??i));
    slots+=slotCount??count;
  }
  const header=44;
  if(wave.length!==header+occupied.length*bytesPerWord)
    throw Error('O codec NXDN retornou duração incompatível com os quadros.');
  const restored=new Uint8Array(header+slots*bytesPerWord);
  restored.set(wave.subarray(0,header));
  const view=new DataView(restored.buffer);
  view.setUint32(4,restored.length-8,true);view.setUint32(40,restored.length-header,true);
  occupied.forEach((at,i)=>restored.set(wave.subarray(header+i*bytesPerWord,header+(i+1)*bytesPerWord),header+at*bytesPerWord));
  return restored;
}
