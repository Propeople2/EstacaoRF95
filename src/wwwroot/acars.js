import {openAudioPcm} from './sstv.js';

const rate=24000, baud=2400, samplesPerBit=rate/baud;
const frameSync=0x011616; // Two SYN characters followed by SOH, least significant bit first.
const endText=0x83,endBlock=0x97,maximumBlock=240;
const reference=tone=>Float64Array.from({length:samplesPerBit},(_,index)=>
  Math.sin(2*Math.PI*tone*(index+.5)/rate));
const lowTone=reference(1200),highTone=reference(2400);
const printable=value=>value>=32&&value<=126?String.fromCharCode(value):null;

function blockCheck(bytes){
  let crc=0;
  for(const byte of bytes){
    crc^=byte;
    for(let bit=0;bit<8;bit++)crc=crc&1?(crc>>>1)^0x8408:crc>>>1;
  }
  return crc;
}

function oddParity(byte){
  byte^=byte>>>4;
  byte^=byte>>>2;
  return (byte^(byte>>>1))&1;
}

function readBlock(bits,start,inverted){
  const bytes=[];
  for(let cursor=start;cursor+8<=bits.length&&bytes.length<maximumBlock+2;cursor+=8){
    let value=0;
    for(let index=0;index<8;index++)value|=(bits[cursor+index]^inverted)<<index;
    bytes.push(value);
    if(bytes.length<13||value!==endText&&value!==endBlock)continue;
    if(cursor+24>bits.length||bytes.length>maximumBlock)return null;
    const dataEnd=bytes.length;
    for(let offset=8;offset<=16;offset+=8){
      let check=0;
      for(let index=0;index<8;index++)check|=(bits[cursor+offset+index]^inverted)<<index;
      bytes.push(check);
    }
    if(blockCheck(bytes)!==0||bytes.slice(0,dataEnd).some(byte=>!oddParity(byte)))return null;
    const payload=bytes.slice(0,dataEnd).map(byte=>byte&0x7f);
    const separator=payload[12];
    if(separator!==2&&(separator!==3||dataEnd!==13))return null;
    const ascii=payload.slice(13,-1).map(byte=>printable(byte)??(byte===10||byte===13?'\n':'·')).join('');
    const header=payload.slice(0,12).map(byte=>printable(byte)??'·');
    return {mode:header[0],address:header.slice(1,8).join('').trim(),acknowledgement:printable(payload[8]),
      label:header.slice(9,11).join(''),block:printable(payload[11]),text:ascii,
      final:value===endText,bcs:bytes.slice(-2).map(byte=>byte.toString(16).toUpperCase().padStart(2,'0')).join(''),
      length:bytes.length,rawHeader:payload.slice(0,12)};
  }
  return null;
}

function prepareChannel(pcm,channel){
  const step=pcm.rate/rate;
  const samples=new Float32Array(Math.max(0,Math.floor(pcm.frames/step)-1));
  const bins=360;
  const levels=new Float32Array(bins);
  let dc=0;
  for(let i=0;i<samples.length;i++){
    const position=i*step,index=Math.floor(position),fraction=position-index;
    const sample=pcm.sample(index,channel)*(1-fraction)+pcm.sample(index+1,channel)*fraction;
    dc+=.03*(sample-dc);
    samples[i]=sample-dc;
    const bin=Math.floor(i*bins/samples.length);
    levels[bin]=Math.max(levels[bin],Math.abs(samples[i]));
  }
  return {samples,levels};
}

function readChannel(samples,channel){
  const rows=[];
  const limit=1000;
  const bits=new Uint8Array(Math.floor(samples.length/samplesPerBit));
  for(let phase=0;phase<samplesPerBit;phase++){
    let bit=0,count=0;
    for(let begin=phase;begin+samplesPerBit<=samples.length;begin+=samplesPerBit){
      let low=0,high=0;
      for(let i=0;i<samplesPerBit;i++){
        low+=samples[begin+i]*lowTone[i];
        high+=samples[begin+i]*highTone[i];
      }
      if(Math.abs(low)>Math.abs(high))bit^=1;
      bits[count++]=bit;
    }
    const selected=bits.subarray(0,count);
    let sync=0;
    for(let i=0;i<count;i++){
      sync=(sync>>>1|bits[i]<<23)&0xffffff;
      if(sync!==frameSync&&sync!==(frameSync^0xffffff))continue;
      const start=(i-23)*samplesPerBit+phase;
      if(start<0||rows.some(row=>Math.abs(row.firstSample-start)<samplesPerBit))continue;
      const block=readBlock(selected,i+1,sync!==frameSync?1:0);
      if(!block)continue;
      const end=start+(24+block.length*8)*samplesPerBit;
      rows.push({...block,channel:channel+1,firstSample:start,start:start/rate,end:end/rate});
      if(rows.length>=limit)break;
    }
    if(rows.length>=limit)break;
  }
  return rows.sort((a,b)=>a.start-b.start);
}

export function decodeAcarsWave(buffer){
  const pcm=openAudioPcm(buffer,120,8);
  const channels=[],blocks=[];
  for(let channel=0;channel<pcm.channels;channel++){
    const {samples,levels}=prepareChannel(pcm,channel);
    const rows=readChannel(samples,channel);
    channels.push({id:channel+1,blocks:rows.length,levels:Array.from(levels)});
    blocks.push(...rows);
  }
  return {rate:pcm.rate,duration:pcm.frames/pcm.rate,channels,
    blocks:blocks.sort((a,b)=>a.start-b.start||a.channel-b.channel)};
}
