// BSCH type-2 block after convolutional decoding: 60 MAC-SYNC bits, CRC16 and four tail bits.
export function readBsch(bytes){
  if(!bytes.length||bytes.length%10||bytes.length>40960)throw Error('Escolha de 1 a 4096 blocos BSCH pós-FEC de 10 bytes, MSB primeiro.');
  const rows=[],rejected={crc:0,tail:0,time:0};
  for(let offset=0;offset<bytes.length;offset+=10){
    const bit=i=>(bytes[offset+(i>>3)]>>(7-i%8))&1;
    const field=(at,size)=>{
      let value=0;
      for(let i=0;i<size;i++)value=value*2+bit(at+i);
      return value;
    };
    if(field(76,4)){rejected.tail++;continue;}
    let crc=65535;
    for(let i=0;i<60;i++)crc=((crc<<1)&65535)^(((crc>>>15)^bit(i))?0x1021:0);
    if((crc^65535)!==field(60,16)){rejected.crc++;continue;}
    const slot=field(10,2)+1,frame=field(12,5),multiframe=field(17,6);
    if(frame<1||frame>18||multiframe<1||multiframe>60){rejected.time++;continue;}
    rows.push({offset,slot,frame,multiframe,colour:field(4,6),mcc:field(31,10),mnc:field(41,14)});
  }
  return {rows,rejected};
}

const parity=value=>{
  value^=value>>>16;value^=value>>>8;value^=value>>>4;
  return (0x6996>>>(value&15))&1;
};
const taps=[32,26,23,22,16,12,11,10,8,7,5,4,2,1].reduce((mask,t)=>mask|(1<<(32-t)),0);
export function tetraWhitening(length,seed){
  const sequence=new Uint8Array(length);
  for(let i=0;i<length;i++){
    sequence[i]=parity(seed&taps);seed=(seed>>>1)|(sequence[i]<<31);
  }
  return sequence;
}
const whitening=tetraWhitening(120,3);
function decodeSyncBlock(air){
  const path=new Uint8Array(80*16);
  let scores=new Uint8Array(16).fill(200);scores[0]=0;
  let n=0;
  const receive=()=>{
    const index=(11*(++n))%120;
    return air[index]^whitening[index];
  };
  for(let i=0;i<80;i++){
    const g1=receive(),g2=i%2===0?receive():null;
    const next=new Uint8Array(16).fill(200);
    for(let s=0;s<16;s++)for(let bit=0;bit<2;bit++){
      const reg=2*s+bit,dest=reg&15;
      const cost=scores[s]+(parity(reg&19)^g1)+(g2===null?0:parity(reg&29)^g2);
      if(cost<next[dest]){next[dest]=cost;path[16*i+dest]=s;}
    }
    scores=next;
  }
  const bytes=new Uint8Array(10);
  let state=0;
  for(let i=79;i>=0;i--){
    bytes[i>>3]|=(state&1)<<(7-i%8);state=path[i*16+state];
  }
  return {bytes,distance:scores[0]};
}
// Only the broadcast SYNC block is read. Bit positions follow EN 300 392-2, synchronization burst.
const training='11000001100111001110100111000001100111';
export function readBschAir(bytes){
  if(!bytes.length||bytes.length>256*1024)throw Error('Escolha um arquivo de bits de ar TETRA de até 256 KiB.');
  const bit=i=>(bytes[i>>3]>>(7-i%8))&1;
  const rows=[],rejected={crc:0,tail:0,time:0},bits=bytes.length*8;
  let candidates=0;
  for(let start=0;start+510<=bits;start++){
    if(!bit(start+214)||!bit(start+215))continue;
    let i=0;
    while(i<38&&bit(start+214+i)===Number(training[i]))i++;
    if(i!==38)continue;
    let errors=0;
    for(let j=0;j<80;j++)errors+=bit(start+14+j)^Number(j<8||j>=72);
    if(errors>3)continue;
    candidates++;
    const air=Uint8Array.from({length:120},(_,k)=>bit(start+94+k));
    const {bytes:decoded,distance}=decodeSyncBlock(air),checked=readBsch(decoded);
    if(checked.rows.length){
      const {offset,...fields}=checked.rows[0];
      rows.push({...fields,offset:Math.floor(start/8),bitOffset:start,distance});start+=509;
    }else for(const reason of Object.keys(rejected))rejected[reason]+=checked.rejected[reason];
  }
  return {rows,rejected,candidates};
}
