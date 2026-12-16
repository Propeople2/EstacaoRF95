const bit=(value,index)=>(value>>>index)&1;
const wrap=(value,period)=>((value%period)+period)%period;

function bitCount(value){
  let count=0;
  while(value){value&=value-1;count++;}
  return count;
}

const wordbooks=Array.from({length:4},(_,index)=>{
  const cr=index+1;
  return Array.from({length:16},(_,nibble)=>{
    const data=8*bit(nibble,0)+4*bit(nibble,1)+2*bit(nibble,2)+bit(nibble,3);
    if(cr===1)return 2*data+(bitCount(nibble)&1);
    const parity=[0b0111,0b1110,0b1011,0b1101].reduce((word,mask)=>2*word+(bitCount(nibble&mask)&1),0);
    return (16*data+parity)>>>(4-cr);
  });
});

function decodeWord(value,cr){
  const book=wordbooks[cr-1];
  const exact=book.indexOf(value);
  if(exact>=0)return {value:exact,corrected:0};
  if(cr<=2)return null;
  const candidates=book.flatMap((word,index)=>bitCount(word^value)===1?[index]:[]);
  return candidates.length===1?{value:candidates[0],corrected:1}:null;
}

function readGroup(symbolAt,from,sf,depth,cr){
  const count=cr+4,n=2**sf,words=new Uint8Array(depth);
  for(let column=0;column<count;column++){
    const observed=symbolAt(from+column);
    if(!Number.isInteger(observed)||observed<0||observed>=n)return null;
    const bin=wrap(observed-1,n)>>>(sf-depth),gray=bin^(bin>>>1);
    for(let row=0;row<depth;row++){
      const word=wrap(column-row-1,depth);
      words[word]|=bit(gray,depth-1-row)<<(count-1-column);
    }
  }
  return Array.from(words,word=>decodeWord(word,cr));
}

function headerChecksum(nibbles){
  const word=(nibbles[0]<<8)|(nibbles[1]<<4)|nibbles[2];
  return [0xf00,0x8e1,0x49a,0x257,0x12f].reduce((value,mask)=>2*value+(bitCount(mask&word)&1),0);
}

function payloadCrc(bytes){
  let crc=0;
  for(let index=0;index+2<bytes.length;index++){
    crc^=bytes[index]<<8;
    for(let bit=0;bit<8;bit++)crc=((crc<<1)^((crc&0x8000)?0x1021:0))&0xffff;
  }
  return crc^((bytes.at(-2)<<8)|bytes.at(-1));
}

export function validateImplicitFrame(settings){
  if(!Number.isInteger(settings?.length)||settings.length<1||settings.length>255||
    !Number.isInteger(settings.cr)||settings.cr<1||settings.cr>4||typeof settings.hasCrc!=='boolean')
    throw new Error('No quadro implícito, informe o comprimento de 1 a 255 bytes, o CR e a presença de CRC.');
}

export function readLoraFrame(symbolAt,{sf,lowDataRate,implicit=null}){
  if(!Number.isInteger(sf)||sf<7||sf>12||typeof lowDataRate!=='boolean')
    throw new Error('Parâmetros do quadro LoRa inválidos.');
  if(implicit)validateImplicitFrame(implicit);
  const headerMode=implicit?'implicit':'explicit';
  const initial=readGroup(symbolAt,0,sf,sf-2,4);
  if(!initial)return {status:implicit?'payload-incomplete':'header-incomplete',headerMode,expectedSymbols:8};
  const header=implicit?[]:initial.slice(0,5);
  let parameters=implicit;
  if(!parameters){
    if(header.some(word=>!word))return {status:'header-parity',headerMode};
    const fields=header.map(word=>word.value);
    parameters={length:fields[0]*16+fields[1],cr:fields[2]>>>1,hasCrc:Boolean(fields[2]&1)};
    const receivedChecksum=(fields[3]&1)*16+fields[4];
    if(!parameters.length||parameters.cr<1||parameters.cr>4||headerChecksum(fields)!==receivedChecksum)
      return {status:'header-checksum',headerMode};
  }
  const {length,cr,hasCrc}=parameters;
  const needed=length*2+(hasCrc?4:0),body=initial.slice(header.length),depth=sf-(lowDataRate?2:0);
  const expectedSymbols=8+Math.ceil(Math.max(0,needed-body.length)/depth)*(cr+4);
  const detail={headerMode,length,cr,hasCrc,lowDataRate,expectedSymbols};
  for(let position=8;position<expectedSymbols;position+=cr+4){
    const group=readGroup(symbolAt,position,sf,depth,cr);
    if(!group)return {status:'payload-incomplete',...detail};
    body.push(...group);
  }
  body.length=needed;
  if(body.some(word=>!word))return {status:'payload-parity',...detail};
  const corrected=[...header,...body].reduce((sum,word)=>sum+word.corrected,0);
  const bytes=new Uint8Array(length);
  let whitener=255;
  for(let index=0;index<length;index++){
    bytes[index]=(body[index*2].value|(body[index*2+1].value<<4))^whitener;
    whitener=((whitener<<1)|(bitCount(whitener&0xb8)&1))&255;
  }
  const payloadHex=Array.from(bytes,byte=>byte.toString(16).toUpperCase().padStart(2,'0')).join('');
  if(!hasCrc)return {status:'no-crc',...detail,corrected,payloadHex};
  if(length<2)return {status:'crc-unsupported',...detail,corrected};
  const received=body.slice(length*2).reduce((word,nibble,index)=>word|(nibble.value<<(index*4)),0);
  const calculated=payloadCrc(bytes);
  return {status:calculated===received?'valid':'crc-mismatch',...detail,corrected,received,calculated,
    ...(calculated===received?{payloadHex}:{})};
}
