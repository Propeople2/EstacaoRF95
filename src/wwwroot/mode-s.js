import {crcModeS,modeSParity,scanModeSIQ} from './signal.js';

const lengths={4:56,5:56,11:56,17:112,20:112,21:112};
export const modeSNames={4:'Altitude de vigilância',5:'Identidade de vigilância',11:'All-call',
  17:'ADS-B',20:'Altitude Comm-B',21:'Identidade Comm-B'};
const address=value=>value.toString(16).toUpperCase().padStart(6,'0');
const digitBits=[[11,9,7],[5,3,1],[12,10,8],[4,2,0]];
const validAddress=value=>value!==0&&value!==0xffffff;

function altitude(code){
  if((code&0x40)||!(code&0x10))return null;
  const digits=(code&15)+(code&32?16:0)+((code>>7)*32);
  return digits*25-1000;
}
function squawk(code){
  if(!code||(code&0x40))return null;
  return digitBits.map(bits=>bits.reduce((digit,bit,order)=>digit|((code>>bit&1)<<order),0)).join('');
}

function modeSReader(expiry){
  const known=new Map(),stats={received:0,accepted:0,rejected:0,unsupported:0,unconfirmed:0};
  function decode(bytes,position,seconds=null){
    stats.received++;
    const df=bytes[0]>>>3;
    if(lengths[df]!==bytes.length*8){stats.unsupported++;return null;}
    const syndrome=modeSParity(bytes),explicit=df===11||df===17;
    const id=explicit?bytes[1]*65536+bytes[2]*256+bytes[3]:syndrome;
    if(!validAddress(id)||(df===11&&syndrome>127)||(df===17&&syndrome!==0)){
      stats.rejected++;
      return null;
    }
    if(!explicit&&(!known.has(id)||position-known.get(id)>expiry)){
      stats.unconfirmed++;
      return null;
    }
    if(explicit&&syndrome===0){
      known.delete(id);known.set(id,position);
      if(known.size>1024)known.delete(known.keys().next().value);
    }
    const hex=Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('').toUpperCase();
    const code=((bytes[2]&31)<<8)|bytes[3],adsb=df===17?crcModeS(hex,(seconds??0)*1000):null;
    stats.accepted++;
    return {df,icao:address(id),hex,position,seconds,type:modeSNames[df],
      parity:explicit?(syndrome?'PI sobreposta':'CRC completo'):'AP com ICAO confirmado',
      interrogator:df===11?syndrome:null,flightStatus:explicit?null:bytes[0]&7,
      feet:adsb?.feet??((df===4||df===20)?altitude(code):null),
      squawk:(df===5||df===21)?squawk(code):null,adsb};
  }
  return {decode,stats};
}

export function inspectModeSText(text){
  const reader=modeSReader(2048),frames=[];
  let sources=0,invalid=0,limited=false;
  for(const line of text.split(/\r?\n/)){
    const value=line.trim().replace(/^\*/,'').replace(/;$/,'');
    if(!value)continue;
    sources++;
    if(!/^(?:[0-9a-f]{14}|[0-9a-f]{28})$/i.test(value)){invalid++;continue;}
    const bytes=Uint8Array.from(value.match(/../g),part=>parseInt(part,16));
    const result=reader.decode(bytes,sources);
    if(result)frames.push(result);
    if(frames.length>=1500){limited=true;break;}
  }
  return {format:'messages',frames,...reader.stats,invalid,limited};
}

export function inspectModeSIq(iq,rate,firstSample=0){
  const reader=modeSReader(rate*120);
  const frames=scanModeSIQ({iq,rate},(bytes,offset)=>reader.decode(bytes,offset+firstSample,offset/rate),lengths);
  return {format:'iq',frames,...reader.stats,invalid:0,limited:frames.length>=1500,pairs:iq.length/2,rate,firstSample};
}
