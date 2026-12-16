import {pcm16} from './signal.js';

const blockSize=4096;
const codeWidths=[7,11,16,21,26,31];
const crc8Table=crcTable(8,0x07);
const crc16Table=crcTable(16,0x8005);

function crcTable(width,polynomial){
  const high=1<<(width-1),mask=(1<<width)-1;
  return Uint16Array.from({length:256},(_,value)=>{
    let crc=value<<(width-8);
    for(let bit=0;bit<8;bit++)crc=((crc<<1)^((crc&high)?polynomial:0))&mask;
    return crc;
  });
}
function crc(bytes,table,width){
  let checksum=0;
  const mask=(1<<width)-1;
  for(const byte of bytes)checksum=((checksum<<8)&mask)^table[(checksum>>>(width-8))^byte];
  return checksum;
}

function frameNumber(number){
  const length=codeWidths.findIndex(width=>number<2**width)+1;
  if(length===1)return [number];
  const encoded=new Array(length);
  for(let index=length-1;index>0;index--){
    encoded[index]=0x80|(number&63);
    number>>>=6;
  }
  encoded[0]=((0xff<<(8-length))&255)|number;
  return encoded;
}

class BitWriter {
  constructor(bytes,offset){
    this.bytes=bytes;
    this.bit=offset*8;
  }
  write(value,width){
    while(width){
      const free=8-(this.bit&7),count=Math.min(free,width);
      width-=count;
      this.bytes[this.bit>>>3]|=((value>>>width)&((1<<count)-1))<<(free-count);
      this.bit+=count;
    }
  }
  get end(){return Math.ceil(this.bit/8);}
}

function subframe(writer,channel,start,count){
  const samples=Int16Array.from(channel.subarray(start,start+count),pcm16);
  if(samples.every(value=>value===samples[0])){
    writer.write(0,8);
    writer.write(samples[0],16);
    return;
  }
  const folded=new Uint32Array(count-1);
  let sum=0;
  for(let index=1;index<count;index++){
    const delta=samples[index]-samples[index-1];
    const unsigned=delta<0?-2*delta-1:2*delta;
    folded[index-1]=unsigned;
    sum+=unsigned;
  }
  const estimate=Math.floor(Math.log2(Math.max(1,sum/folded.length)));
  let parameter=0,best=count*16;
  for(let k=Math.max(0,estimate-2);k<=Math.min(14,estimate+1);k++){
    let bits=26+(1+k)*folded.length;
    for(const value of folded)bits+=value>>>k;
    if(bits<best){best=bits;parameter=k;}
  }
  if(best===count*16){
    writer.write(2,8);
    for(const sample of samples)writer.write(sample,16);
    return;
  }
  writer.write(18,8); // Fixed predictor of order one.
  writer.write(samples[0],16);
  writer.write(0,6); // Four-bit Rice parameters, one partition.
  writer.write(parameter,4);
  for(const value of folded){
    writer.bit+=value>>>parameter;
    writer.write(1,1);
    writer.write(value&((1<<parameter)-1),parameter);
  }
}

function frame(channels,sampleRate,start,count,number){
  const bytes=new Uint8Array(16+channels.length*(1+count*2));
  const length=count-1;
  const head=[0xff,0xf8,0x7d,((channels.length-1)<<4)|8,...frameNumber(number),
    length>>>8,length&255,sampleRate>>>8,sampleRate&255];
  bytes.set(head);
  bytes[head.length]=crc(head,crc8Table,8);
  const writer=new BitWriter(bytes,head.length+1);
  for(const channel of channels)subframe(writer,channel,start,count);
  const stop=writer.end,checksum=crc(bytes.subarray(0,stop),crc16Table,16);
  bytes[stop]=checksum>>>8;
  bytes[stop+1]=checksum&255;
  return bytes.slice(0,stop+2);
}

export function encodeFlac({audio,sampleRate,right}){
  if(!(audio instanceof Float32Array)||!audio.length||!Number.isInteger(sampleRate)||
    sampleRate<1||sampleRate>65535||
    (right&&(!(right instanceof Float32Array)||right.length!==audio.length)))
    throw new Error('O FLAC precisa de áudio mono ou estéreo à mesma taxa.');
  const channels=right?[audio,right]:[audio];
  const metadata=new Uint8Array(42);
  metadata.set([0x66,0x4c,0x61,0x43,0x80,0,0,34]);
  const view=new DataView(metadata.buffer);
  view.setUint16(8,blockSize);
  view.setUint16(10,blockSize);
  const sampleInfo=(BigInt(sampleRate)<<44n)|(BigInt(channels.length-1)<<41n)|(15n<<36n)|BigInt(audio.length);
  view.setBigUint64(18,sampleInfo);
  const parts=[metadata];
  for(let start=0;start<audio.length;start+=blockSize)
    parts.push(frame(channels,sampleRate,start,Math.min(blockSize,audio.length-start),start/blockSize));
  return new Blob(parts,{type:'audio/flac'});
}
