import {readAmbeChannelWord} from './ambe-channel.js';
const sync=Number.parseInt('113333131331',4);
const headerSync=[0x57,0xff,0x5f,0x75,0xd5,0x77];
const endSync=[0x7d,0xdf,0xf5];
const columns=[14,7,10,5,11,12,6,3,8,4,2,1];
const bit=(a,i)=>(a[i>>>3]>>>(7-i%8))&1;
function unpackControl(bytes,at,inverted,count,interleaved){
  const words=new Uint16Array(count),data=new Uint8Array(count);
  let lfsr=511,corrected=0;
  for(let i=0;i<12*count;i++){
    const lane=interleaved?i%count:Math.floor(i/12),value=bit(bytes,at+i)^(lfsr&1)^Number(inverted&&i%2===0);
    words[lane]=2*words[lane]+value;
    lfsr=(lfsr>>>1)|(((lfsr^(lfsr>>>4))&1)<<8);
  }
  for(let j=0;j<count;j++){
    let syndrome=0;
    for(let i=0;i<12;i++)if(words[j]&(1<<(11-i)))syndrome^=columns[i];
    if(syndrome){
      const position=columns.indexOf(syndrome);
      if(position<0)return {error:'hamming'};
      words[j]^=1<<(11-position);corrected++;
    }
    data[j]=words[j]>>>4;
  }
  return {data,corrected};
}
function field(data,start,length){
  let out=0;
  for(let i=start;i<start+length;i++)out=out*2+bit(data,i);
  return out;
}
function crcValid(data,length,width,polynomial){
  let crc=0;
  for(let i=0;i<length;i++)crc=((crc<<1)&((1<<width)-1))^(((crc>>>(width-1))^bit(data,i))?polynomial:0);
  return crc===field(data,length,width);
}
function readControl(bytes,at,inverted){
  const {data,corrected,error}=unpackControl(bytes,at,inverted,6,true);
  if(error)return {error};
  if(!crcValid(data,41,7,9))return {error:'crc'};
  return {frame:field(data,0,2),idFragment:field(data,2,12),mode:field(data,14,3),version:field(data,17,2),
    format:field(data,19,2),priority:Boolean(field(data,21,1)),slow:field(data,23,18),crc:field(data,41,7),corrected};
}

export function readDpmrBoundary(bytes,kind){
  const header=kind==='header';
  const marker=header?headerSync:endSync;
  if(bytes.length!==(header?39:12))return null;
  const inverted=bytes[0]===(marker[0]^0xaa);
  if(!marker.every((value,index)=>bytes[index]===(value^(inverted?0xaa:0))))return null;
  const copies=(header?[48,192]:[24,60]).map(at=>unpackControl(bytes,at,inverted,header?10:3,header))
    .filter(copy=>copy.data&&(header?crcValid(copy.data,72,8,7):crcValid(copy.data,17,7,9)));
  if(!copies.length)return null;
  const {data}=copies[0];
  if(copies.length===2&&data.some((value,index)=>value!==copies[1].data[index]))return null;
  const common={kind,copies:copies.length,corrected:Math.min(...copies.map(copy=>copy.corrected)),inverted};
  if(!header){
    const endType=field(data,0,2);
    if(endType>1||field(data,13,4)!==0)return null;
    return {...common,endType,status:endType===1?field(data,8,5):null};
  }
  if(field(data,59,2)!==0)return null;
  return {...common,headerType:field(data,0,4),destination:field(data,4,24),source:field(data,28,24),
    mode:field(data,52,3),version:field(data,55,2),format:field(data,57,2),callInformation:field(data,61,11)};
}
function readTraffic(bytes,start,inverted){
  const words=new Uint8Array(28);
  let corrections=0;
  for(let i=0;i<4;i++){
    const word=readAmbeChannelWord(k=>bit(bytes,start+i*72+k)^Number(inverted&&k%2===0));
    if(!word)return null;
    words.set(word.bytes,7*i);corrections+=word.corrections;
  }
  return {words,corrections};
}
export function readDpmr(bytes){
  if(!bytes.length||bytes.length%96||bytes.length>96*4096)
    throw Error('Escolha de 1 a 4096 quadros FS2 completos de 96 bytes, com bits de ar MSB primeiro.');
  const rows=[],rejected={sync:0,crc:0,hamming:0};
  for(let offset=0;offset<bytes.length;offset+=96){
    const prefix=bytes[offset]*65536+bytes[offset+1]*256+bytes[offset+2];
    const inverted=prefix===(sync^0xaaaaaa);
    if(!inverted&&prefix!==sync){rejected.sync++;continue;}
    for(const [index,byte] of [3,51].entries()){
      const result=readControl(bytes,(offset+byte)*8,inverted);
      if(result.error)rejected[result.error]++;
      else{
        const voice=result.version===0&&result.mode===0?readTraffic(bytes,(offset+byte+9)*8,inverted):null;
        rows.push({offset:offset+byte,frameOffset:offset,half:index+1,inverted,...result,...(voice?{voice}:{})});
      }
    }
  }
  return {frames:bytes.length/96,rows,rejected};
}
