import {repairColumn,ccsdsConventional} from './rs-column.js';

export const funcubeMissions={fc1:'FUNcube-1 FM',fc2:'FUNcube-2 · UKube-1'};

export function openFuncubeRs(bytes,profile='fc1'){
  if(!bytes.length||bytes.length%320||bytes.length>320*2048)
    throw Error('Use blocos AO-40 completos de 320 bytes após Viterbi e remoção da dispersão.');
  const payload=new Uint8Array(bytes.length/320*256),corrections=[];
  for(let start=0;start<bytes.length;start+=320){
    const pair=bytes.slice(start,start+320),counts=[];
    for(let col=0;col<2;col++)counts.push(repairColumn(pair,2,col,32,
      'Reed–Solomon irrecuperável no bloco '+(1+start/320)+', coluna '+(col+1)+'.',ccsdsConventional));
    payload.set(pair.subarray(0,256),start/320*256);corrections.push(counts);
  }
  return {frames:readFuncube(payload,null,profile),corrections,payload};
}

function bitReader(bytes,bit){
  return count=>{
    let value=0;
    for(let k=0;k<count;k++,bit++)value=value*2+((bytes[bit>>3]>>(7-(bit%8)))&1);
    return value;
  };
}

// Each orbit spans twelve 200-byte payloads; its last eight bytes are a trailer.
function orbitChunk(payload,slot,previous){
  const start=slot*200,end=Math.min(start+200,104*23);
  const base=previous?start-previous.length:start,aligned=Math.ceil(base/23)*23;
  const bytes=new Uint8Array(end-base);
  if(previous)bytes.set(previous);
  bytes.set(payload.subarray(0,end-start),start-base);
  const rows=[];
  let position=aligned;
  for(;position+23<=end;position+=23){
    const take=bitReader(bytes,(position-base)*8);
    const thermalRaw=Array.from({length:4},()=>take(12)),panelRaw=Array.from({length:4},()=>take(10));
    const thermalC=thermalRaw.map((value,i)=>[75.244,74.750,75.039,75.987][i]-.024*value);
    const panelC=panelRaw.map((value,i)=>[158.239,159.227,158.656,159.045][i]-[.2073,.2083,.2076,.2087][i]*value);
    rows.push({index:position/23,thermalRaw,panelRaw,thermalC,panelC,solarMv:Array.from({length:3},()=>take(16)),
      solarMa:take(16),batteryMv:take(16),systemMa:take(16)});
  }
  return {rows,skippedLeading:aligned-base,tail:bytes.slice(position-base)};
}

function fc2Battery(take){
  return {discharging:Boolean(take(1)),current:take(8),voltage:take(8),temperature:take(8)};
}

function fc2Realtime(bytes,offset){
  const take=bitReader(bytes,(offset+1)*8);
  const sunlight=Boolean(take(1));
  const solarCurrentsRaw=Array.from({length:12},()=>take(10));
  const solarTemperatureRaw=take(8);
  const batteriesRaw=Array.from({length:3},()=>fc2Battery(take));
  const batteryHeater=Boolean(take(1));
  // The final 36 bits of the realtime header are the software status.
  const software=bitReader(bytes,(offset+56)*8-36);
  return {sequence:software(24),
    eps:{sunlight,solarCurrentsRaw,solarTemperatureRaw,batteriesRaw,batteryHeater}};
}

// Input consists of aligned application frames after FEC.
export function readFuncube(bytes,continuation=null,profile='fc1'){
  if(!bytes.length||bytes.length%256||bytes.length>256*2048)
    throw Error('Use de 1 a 2.048 quadros FUNcube de 256 bytes após FEC.');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),frames=[];
  const mission=funcubeMissions[profile];
  if(!Object.hasOwn(funcubeMissions,profile))throw Error('Perfil de telemetria FUNcube incompatível.');
  let orbit=continuation?.orbit??null;
  for(let offset=0;offset<bytes.length;offset+=256){
    const header=bytes[offset],slot=header&63;
    if(header>>>6!==(profile==='fc2'?1:2)||slot>23)
      throw Error('Identificador ou tipo incompatível com '+mission+' no byte '+offset+'.');
    const word=i=>view.getUint16(offset+i);
    const frame=profile==='fc2'?{offset,slot,...fc2Realtime(bytes,offset)}:
      {offset,slot,solarMv:[word(1),word(3),word(5)],solarMa:word(7),batteryMv:word(9),
      systemMa:word(11),reboots:word(13),softwareErrors:word(15),batteryTemperatureRaw:bytes[offset+20],
      sequence:bytes[offset+50]*65536+word(51),eclipse:Boolean(bytes[offset+55]&16),safeMode:Boolean(bytes[offset+55]&8)};
    if(slot<12&&profile==='fc1'){
      const previous=orbit?.slot===slot-1&&orbit.sequence===frame.sequence?orbit.tail:null;
      const chunk=orbitChunk(bytes.subarray(offset+56,offset+256),slot,previous);
      frame.orbitHistory={rows:chunk.rows,skippedLeadingBytes:chunk.skippedLeading,pendingBytes:chunk.tail.length};
      orbit={slot,sequence:frame.sequence,tail:chunk.tail};
    }else orbit=null;
    if(profile==='fc1'&&[12,16,20].includes(slot)){
      const take=bitReader(bytes,(offset+56)*8);
      frame.highResolution=Array.from({length:20},()=>({sunSensor:Array.from({length:5},()=>take(10)),
        solarCurrentRaw:take(15),batteryVoltageRaw:take(15)}));
    }
    frames.push(frame);
  }
  if(continuation)continuation.orbit=orbit;
  return frames;
}
