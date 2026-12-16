import {p25Field,repairColumn} from './rs-column.js';
import {readAmbeChannelWord} from './ambe-channel.js';

// The ESS in a 2V burst applies to the following voice group.
export function clearVoiceGroups(rows){
  const pending=[null,null],groups=[];
  let previous=null,offset=-45;
  for(const row of rows){
    if(previous===null||row.position!==(previous+1)%12||row.offset!==offset+45)
      pending.fill(null);
    previous=row.position;offset=row.offset;
    if(row.slot===null)continue;
    const group=pending[row.slot];
    if(group && (row.duid===6 || (row.duid===0 && group.length<4))){
      if(!group.length)groups.push(group);
      group.push(row);
      if(row.duid===6)pending[row.slot]=null;
    }else{
      pending[row.slot]=row.mac?.call?.protection==='clear'?[]:null;
    }
  }
  return groups;
}

function nextEssClear(group,bitAt){
  if(group.length!==5||group[4].duid!==6)return false;
  const code=new Uint8Array(44);
  for(let i=0;i<44;i++){
    const parity=i>=16,row=group[parity?4:Math.floor(i/4)];
    const symbol=parity?i-16:i%4;
    const start=94+3*symbol+(parity&&symbol>=16?1:0);
    for(let bit=0;bit<6;bit++)code[i]=(code[i]<<1)|bitAt(row,2*start+bit);
  }
  try{
    const corrected=repairColumn(code,1,0,28,'ESS inválida',p25Field);
    return corrected<=13 && ((code[0]<<2)|(code[1]>>4))===0x80;
  }catch{return false;}
}

export function tdmaScrambler(seedHex){
  if(!seedHex)return null;
  if(!/^[\da-f]{11}$/i.test(seedHex)||/^0+$/.test(seedHex))
    throw Error('Informe WACN, SYSID e NAC como 5 + 3 + 3 dígitos hexadecimais, sem usar uma sequência nula.');
  const sequence=new Uint8Array(4320);
  const seed=BigInt('0x'+seedHex);
  for(let i=0;i<44;i++)sequence[i]=Number(seed>>BigInt(43-i)&1n);
  for(let i=44;i<sequence.length;i++)sequence[i]=sequence[i-44]^sequence[i-34]^sequence[i-20]^sequence[i-15]^sequence[i-9]^sequence[i-4];
  return sequence;
}
export function recoverVoiceGroup(bytes,rows,offset,seedHex){
  const sequence=tdmaScrambler(seedHex);
  if(!sequence)throw Error('Informe WACN, SYSID e NAC para ler a sequência de voz.');
  const group=clearVoiceGroups(rows).find(items=>items[0].offset===offset);
  if(!group)throw Error('A sequência precisa de início de chamada aberta confirmado no mesmo slot.');
  const bitAt=(row,n)=>((bytes[row.offset+(n>>>3)]>>(7-n%8))&1)^sequence[360*row.position+n-20];
  const selected=group.slice();
  let last=group.at(-1),current=group;
  let index=rows.indexOf(last)+1;
  while(nextEssClear(current,bitAt)){
    current=[];
    for(;index<rows.length;index++){
      const row=rows[index];
      if(row.position!==(last.position+1)%12||row.offset!==last.offset+45)break;
      last=row;
      if(row.slot!==group[0].slot)continue;
      if(row.duid!==(current.length<4?0:6))break;
      current.push(row);selected.push(row);
      if(current.length===5){index++;break;}
    }
  }
  const words=[];
  for(const row of selected){
   for(const start of (row.duid===0?[21,58,106,143]:[21,58])){
    const result=readAmbeChannelWord(bit=>bitAt(row,start*2+bit));
    if(!result)throw Error('Palavra de voz incompatível com o código de canal.');
    words.push(...result.bytes);
   }
  }
  return Uint8Array.from(words);
}
const basis=[0x343d8597n,0x58cbaa4en,0x9da3a171n,0x9048d9b72n,0x20807f7ffn,0xc00ded18en,0x100f4b1758n];
const isch=Array.from({length:128},(_,value)=>{
  let word=0x184229d461n;
  for(let i=0;i<7;i++)if(value&(1<<i))word^=basis[i];
  return word;
});
isch.push(0x575d57f7ffn);
export const ischPrefixes=new Set(isch.flatMap(word=>{
  const prefix=Number(word>>20n);
  return [prefix,...Array.from({length:20},(_,i)=>prefix^(1<<i))];
}));
const duid=[0,23,46,57,75,92,101,114,141,154,163,180,198,209,232,255];
const types={0:'4V',3:'SACCH',4:'LCCH',6:'2V',9:'FACCH',12:'SACCH',13:'LCCH',15:'FACCH'};
const positions=[0,1,-1,-1,4,5,-1,-1,8,9,-1,-1];
const slots=[0,1,0,1,0,1,0,1,0,1,1,0];
const pop=Uint8Array.from({length:256},(_,n)=>n.toString(2).replaceAll('0','').length);
const codeBytes=isch.map(w=>Array.from({length:5},(_,i)=>Number((w>>BigInt(32-8*i))&255n)));
function matchIsch(bytes,start){
  let value=null,best=8;
  for(let k=0;k<codeBytes.length;k++){
    let d=0;
    for(let i=0;i<5&&d<=best;i++)d+=pop[bytes[start+i]^codeBytes[k][i]];
    if(d<best){best=d;value=k;}
    else if(d===best)value=null;
  }
  return value===null?null:{value,distance:best};
}
function readMac(bytes,at,id,position,sequence){
  const scrambled=id===3||id===4||id===9;
  if(scrambled&&(!sequence||position===null))return {valid:false,scrambled,reason:sequence?'Sem posição ISCH':'Informe WACN, SYSID e NAC'};
  const fast=id===9||id===15,logical=id===4||id===13,first=fast?9:5,missing=fast?9:6;
  const symbols=new Uint8Array(63);
  const ranges=fast?[[21,36],[58,31],[110,32],[143,36]]:[[21,36],[58,84],[143,36]];
  let count=0;
  for(const [start,length] of ranges)for(let n=start;n<start+length;n++){
    const i=first+Math.floor(count/3);
    let dibit=(bytes[at+(n>>2)]>>(6-2*(n%4)))&3;
    if(scrambled){
      const offset=360*position+2*n-20;
      dibit^=sequence[offset]*2+sequence[offset+1];
    }
    symbols[i]=(symbols[i]<<2)|dibit;count++;
  }
  let corrected;
  try{corrected=repairColumn(symbols,1,0,28,'RS divergente',p25Field,
    Array.from({length:missing},(_,i)=>i));}
  catch{return {valid:false,scrambled,reason:'RS'};}
  if(symbols.subarray(0,first).some(Boolean))return {valid:false,scrambled,reason:'RS'};
  const bits=Array.from({length:fast?156:180},(_,i)=>(symbols[first+Math.floor(i/6)]>>(5-i%6))&1);
  const width=logical?16:12,size=bits.length-width,mask=(1<<width)-1,poly=logical?0x1021:0x897;
  let crc=0,stored=0;
  for(let i=0;i<size;i++)crc=((crc<<1)&mask)^(((crc>>(width-1))^bits[i])?poly:0);
  for(let i=size;i<bits.length;i++)stored=stored*2+bits[i];
  if((crc^mask)!==stored)return {valid:false,scrambled,reason:'CRC'};
  const payload=new Uint8Array(Math.ceil(size/8));
  for(let i=0;i<size;i++)payload[i>>3]|=bits[i]<<(7-i%8);
  const opcode=payload[0]>>5;
  const call=opcode===1?{event:'start',algorithmId:payload[10],
    protection:payload[10]===0x80?'clear':payload[10]===0?'unknown':'protected'}:
    opcode===2?{event:'end'}:null;
  return {valid:true,scrambled,corrected,crc:stored,payloadBits:size,opcode,call,
    hex:Array.from(payload,b=>b.toString(16).padStart(2,'0')).join('').toUpperCase()};
}

export function readP25Tdma(bytes,sequence=null){
  if(!bytes.length||bytes.length%45||bytes.length>45*4096)throw Error('Escolha de 1 a 4096 rajadas alinhadas de 45 bytes, em ordem MSB.');
  const rows=[],rejected={isch:0,duid:0};
  let position=null;
  for(let at=0;at<bytes.length;at+=45){
    const match=matchIsch(bytes,at);
    if(!match){position=null;rejected.isch++;continue;}
    const {value,distance}=match,sync=value===128;
    const expected=position===null?null:(position+1)%12;
    const channel=sync?null:value>>>5,location=sync?null:(value>>>3)&3;
    const announced=sync?null:location*4+channel;
    position=sync?(expected!==null&&positions[expected]===-1?expected:null):
      (positions[announced]===announced?announced:null);
    let word=0;
    for(const n of [20,57,142,179])word=4*word+((bytes[at+(n>>2)]>>(6-2*(n%4)))&3);
    const id=duid.findIndex(code=>pop[code^word]<=1);
    if(id<0)rejected.duid++;
    rows.push({offset:at,kind:sync?'S-ISCH':'I-ISCH',value:sync?null:value,ischErrors:distance,channel,location,
      frameFlag:sync?null:(value>>>2)&1,count:sync?null:value&3,position,slot:position===null?null:slots[position],
      ...([3,4,9,12,13,15].includes(id)?{mac:readMac(bytes,at,id,position,sequence)}:{}),duid:id<0?null:id,duidErrors:id<0?null:pop[word^duid[id]],type:id<0?'Inválido':types[id]??'Reservado'});
  }
  return {bursts:bytes.length/45,rows,rejected};
}
