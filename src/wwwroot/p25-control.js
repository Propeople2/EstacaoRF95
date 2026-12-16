const blockBytes=12;
const controlLimit=4096;
const u16=(bytes,first)=>(bytes[first]<<8)|bytes[first+1];
const u24=(bytes,first)=>(bytes[first]<<16)|u16(bytes,first+1);
const hex=bytes=>Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('').toUpperCase();

function controlCrc(payload){
  let register=0;
  for(const byte of payload){
    register^=byte<<8;
    for(let bit=0;bit<8;bit++)
      register=((register<<1)^((register&0x8000)?0x1021:0))&65535;
  }
  return register^65535;
}

export function p25ControlValid(bytes){
  return bytes.length===blockBytes&&controlCrc(bytes.subarray(0,10))===u16(bytes,10);
}

function readIdentifier(opcode,bytes){
  const ident=bytes[2]>>4,counts=bytes[4]>>2;
  const wide=(bytes[3]<<6)|counts;
  const legacy=(bytes[3]&7)<<6|counts;
  const displacement=opcode===0x3d?legacy:wide;
  const signBit=opcode===0x3d?0x100:0x2000;
  const stepHz=(u16(bytes,4)&1023)*125,baseHz=((bytes[6]*256+bytes[7])*65536+u16(bytes,8))*5;
  const offsetHz=(displacement&signBit?1:-1)*(displacement&(signBit-1))*(opcode===0x3d?250000:stepHz);
  const channelType=opcode===0x33?bytes[2]&15:null;
  const slots=channelType===null?1:[1,1,1,2,4,2][channelType]??null;
  return {ident,baseHz,stepHz,offsetHz,slots,channelType,usable:slots!==null&&stepHz>0&&baseHz>0};
}
function resolveChannel(value,table){
  const ident=value>>12,number=value&4095,plan=table.get(ident);
  if(!plan?.usable)return {ident,number,downlinkHz:null,slot:null};
  return {ident,number,downlinkHz:plan.baseHz+Math.floor(number/plan.slots)*plan.stepHz,
    slot:plan.slots>1?number%plan.slots:null};
}
export function controlFields(opcode,bytes,table){
  if([0x33,0x34,0x3d].includes(opcode)){
    const identifier=readIdentifier(opcode,bytes);
    table.set(identifier.ident,identifier);
    return {kind:'identifier',identifier};
  }
  if(opcode===0){
    return {kind:'grant',calls:[{channel:resolveChannel(u16(bytes,3),table),group:u16(bytes,5),source:u24(bytes,7),
      protectedService:!!(bytes[2]&64)}]};
  }
  if(opcode===2)return {kind:'update',calls:[2,6].map(index=>({
    channel:resolveChannel(u16(bytes,index),table),group:u16(bytes,index+2)}))};
  if(opcode===3)return {kind:'explicit',calls:[{
    channel:resolveChannel(u16(bytes,4),table),uplink:resolveChannel(u16(bytes,6),table),group:u16(bytes,8),
    protectedService:!!(bytes[2]&64)}]};
  if(opcode===0x3a||opcode===0x3c)return {kind:opcode===0x3a?'site':'adjacent',system:u16(bytes,3)&4095,
    rfss:bytes[5],site:bytes[6],channel:resolveChannel(u16(bytes,7),table)};
  if(opcode===0x3b)return {kind:'network',system:u16(bytes,5)&4095,wacn:u24(bytes,3)>>4,
    channel:resolveChannel(u16(bytes,7),table)};
  if(opcode===0x39)return {kind:'secondary',rfss:bytes[2],site:bytes[3],
    channels:[resolveChannel(u16(bytes,4),table),resolveChannel(u16(bytes,7),table)]};
  return {kind:'unknown'};
}

export function summarizeP25Control(blocks,{rejected=0,truncated=0,omitted=0}={}){
  const rows=[],tables=new Map();
  for(const block of blocks){
    const {bytes,nac=null,...origin}=block;
    if(!p25ControlValid(bytes)){rejected++;continue;}
    const opcode=bytes[0]&63,manufacturer=bytes[1],protectedBlock=!!(bytes[0]&64);
    if(!tables.has(nac))tables.set(nac,new Map());
    const fields=protectedBlock||manufacturer!==0?{kind:protectedBlock?'protected':'vendor'}:
      controlFields(opcode,bytes,tables.get(nac));
    rows.push({...origin,nac,opcode,manufacturer,protectedBlock,last:!!(bytes[0]&128),hex:hex(bytes),...fields});
  }
  return {rows,rejected,truncated,omitted,
    identifiers:[...tables].flatMap(([nac,table])=>[...table.values()].map(identifier=>({nac,...identifier})))};
}
export function readP25Control(bytes){
  const count=Math.floor(bytes.length/blockBytes),length=Math.min(controlLimit,count);
  return summarizeP25Control(Array.from({length},(_,index)=>({index,offset:index*blockBytes,
    bytes:bytes.subarray(index*blockBytes,(index+1)*blockBytes)})),
  {omitted:count-length,truncated:bytes.length%blockBytes});
}
