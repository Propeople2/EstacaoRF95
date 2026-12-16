import {readP25Tsdu,summarizeP25Tsdu} from './p25-tsdu.js';
import {readP25Hdu} from './p25-hdu.js';
import {readClearLdu} from './p25-voice.js';

const generator=0o6331141367235453n;
const syncHigh=0x5575,syncLow=0xf5ff77ff;
export const maximumP25Frames=512;
export const p25Sync=Uint8Array.from({length:24},(_,index)=>
  index<8?syncHigh>>>(14-index*2)&3:syncLow>>>(46-index*2)&3);
const units={
  0:'HDU · cabeçalho',3:'TDU · terminador',5:'LDU1 · voz',7:'TSDU · sinalização',
  10:'LDU2 · voz',12:'PDU · dados',15:'TDULC · terminador com controle de enlace'
};

function remainder(word){
  for(let bit=62n;bit>=47n;bit--){
    if(word&(1n<<bit))word^=generator<<(bit-47n);
  }
  return word;
}

let lowWeightErrors;
function errorPatterns(){
  if(lowWeightErrors)return lowWeightErrors;
  const values=Array.from({length:63},(_,index)=>{
    const mask=1n<<BigInt(index);
    return {mask,syndrome:remainder(mask),weight:1};
  });
  const pairs=new Map(values.map(entry=>[entry.syndrome,entry]));
  for(let a=0;a<values.length;a++){
    for(let b=a+1;b<values.length;b++){
      const first=values[a],second=values[b],syndrome=first.syndrome^second.syndrome;
      pairs.set(syndrome,{mask:first.mask^second.mask,syndrome,weight:2});
    }
  }
  return lowWeightErrors=pairs;
}

export function decodeP25Nid(code){
  const raw=code>>1n,parity=Number(code&1n);
  const syndrome=remainder(raw);
  let correctedWord=raw,corrections=0;
  if(syndrome){
    const patterns=errorPatterns(),single=patterns.get(syndrome);
    if(single){
      correctedWord^=single.mask;
      corrections=single.weight;
    }else{
      for(const first of patterns.values()){
        const second=patterns.get(syndrome^first.syndrome);
        if(!second||(first.mask&second.mask)!==0n)continue;
        correctedWord^=first.mask^second.mask;
        corrections=first.weight+second.weight;
        break;
      }
      if(!corrections)return {valid:false,reason:'BCH'};
    }
  }
  const data=Number(correctedWord>>47n),nac=data>>4,duid=data&15;
  if(correctedWord===0n||!Object.hasOwn(units,duid))return {valid:false,reason:'Tipo de unidade'};
  if(Number(duid===5||duid===10)!==parity)return {valid:false,reason:'Paridade do tipo'};
  return {valid:true,nac,duid,unit:units[duid],corrections,parity};
}

function countBits(value){
  value-=(value>>>1)&0x55555555;
  value=(value&0x33333333)+((value>>>2)&0x33333333);
  return ((((value+(value>>>4))&0x0f0f0f0f)*0x01010101)>>>24);
}

function readDibit(bytes,bit){
  const index=bit>>3,start=bit&7;
  return start===7?((bytes[index]&1)<<1)|(bytes[index+1]>>>7):bytes[index]>>>(6-start)&3;
}

export function inspectP25Packed(bytes,{aligned=false,statusSymbols=true}={}){
  if(aligned){
    if(bytes.length!==8)throw new Error('Um NID alinhado contém exatamente 8 bytes em ordem MSB.');
    let code=0n;
    for(const byte of bytes)code=(code<<8n)|BigInt(byte);
    const frame=decodeP25Nid(code);
    return {bits:64,checked:1,frames:frame.valid?[{...frame,offset:0,inverted:false,syncErrors:null,status:null}]:[],
      rejected:frame.valid?0:1,truncated:0,reason:frame.reason??null};
  }
  const bits=bytes.length*8,frames=[];
  let checked=0,rejected=0,truncated=0;
  for(let phase=0;phase<2&&frames.length<maximumP25Frames;phase++){
    let high=0,low=0;
    for(let position=phase;position+1<bits&&frames.length<maximumP25Frames;position+=2){
      high=((high<<2)|(low>>>30))&0xffff;
      low=(low<<2)|readDibit(bytes,position);
      if(position-phase<46)continue;
      const normal=countBits(high^syncHigh)+countBits(low^syncLow);
      const reverse=countBits(high^syncHigh^0xaaaa)+countBits(low^syncLow^0xaaaaaaaa);
      if(Math.min(normal,reverse)>2)continue;
      checked++;
      const offset=position-46,extra=statusSymbols?2:0,end=offset+112+extra;
      if(end>bits){truncated++;continue;}
      const inverted=reverse<normal;
      let code=0n,status=null;
      for(let i=position+2;i<end;i+=2){
        const value=readDibit(bytes,i)^(inverted?2:0);
        if(statusSymbols&&i===offset+70){status=value;continue;}
        code=(code<<2n)|BigInt(value);
      }
      const frame=decodeP25Nid(code);
      if(frame.valid)frames.push({...frame,offset,inverted,syncErrors:Math.min(normal,reverse),status});
      else rejected++;
    }
  }
  frames.sort((a,b)=>a.offset-b.offset);
  const units=frames.flatMap((frame,index)=>{
    const limit=frames[index+1]?.offset??bits;
    const dibit=symbol=>{
      const bit=frame.offset+2*symbol;
      return bit+1<limit?readDibit(bytes,bit)^(frame.inverted?2:0):null;
    };
    if(frame.duid===0)frame.hdu=readP25Hdu(dibit,statusSymbols);
    const previous=frames[index-1];
    if(statusSymbols&&previous&&(frame.duid===5||frame.duid===10)){
      frame.voice=readClearLdu(dibit,frame,previous,(frame.offset-previous.offset)/2);
    }
    if(frame.duid!==7)return [];
    const payload=readP25Tsdu(dibit,{statusSymbols});
    return [{payload,frame,origin:symbol=>({bitOffset:frame.offset+2*symbol})}];
  });
  return {bits,checked,rejected,truncated,frames,limited:frames.length>=maximumP25Frames,
    ...(units.length?{control:summarizeP25Tsdu(units)}:{})};
}
