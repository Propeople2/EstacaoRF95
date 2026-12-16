import {correctRs41} from './rs41-fec.js';

export const rs41AirHeader=Object.freeze([0x10,0xb6,0xca,0x11,0x22,0x96,0x12,0xf8]);
const packetHeader=Uint8Array.of(0x86,0x35,0xf4,0x40,0x93,0xdf,0x1a,0x60);
const whitening=Uint8Array.of(
  0x96,0x83,0x3e,0x51,0xb1,0x49,0x08,0x98,0x32,0x05,0x59,0x0e,0xf9,0x44,0xc6,0x26,
  0x21,0x60,0xc2,0xea,0x79,0x5d,0x6d,0xa1,0x54,0x69,0x47,0x0c,0xdc,0xe8,0x5c,0xf1,
  0xf7,0x76,0x82,0x7f,0x07,0x99,0xa2,0x2c,0x93,0x7c,0x30,0x63,0xf5,0x10,0x2e,0x61,
  0xd0,0xbc,0xb4,0xb6,0x06,0xaa,0xf4,0x23,0x78,0x6e,0x3b,0xae,0xbf,0x7b,0x4c,0xc1);
const gpsEpoch=Date.UTC(1980,0,6),weekMs=604800000;
const leapTable=[[Date.UTC(2017,0,1),18],[Date.UTC(2015,6,1),17],[Date.UTC(2012,6,1),16]];
const utcTableEnd=Date.UTC(2027,0,1);
const ascii=new TextDecoder();

export function rs41AirLength(type,recover=false){
  const format=type^whitening[56];
  if(recover&&format!==0x0f&&format!==0xf0){
    let changed=format^0x0f,distance=0;
    while(changed){distance++;changed&=changed-1;}
    return distance<4?320:distance>4?518:0;
  }
  return format===0x0f?320:format===0xf0?518:0;
}

export function rs41Crc16(bytes){
  let crc=0xffff;
  for(const byte of bytes){
    crc^=byte<<8;
    for(let bit=0;bit<8;bit++)crc=((crc<<1)^(crc&0x8000?0x1021:0))&0xffff;
  }
  return crc;
}

function gpsClock(view,offset){
  const week=view.getUint16(offset,true),milliseconds=view.getUint32(offset+2,true);
  return sondeGpsClock(week,milliseconds);
}

export function sondeGpsClock(week,milliseconds){
  if(milliseconds>=weekMs||week===0)return null;
  const instant=gpsEpoch+week*weekMs+milliseconds;
  const effective=leapTable.find(([start,delta])=>instant>=start+delta*1000);
  const leapSeconds=instant<utcTableEnd+18_000?effective?.[1]??null:null;
  const utc=leapSeconds===null?null:new Date(instant-leapSeconds*1000).toISOString();
  return {week,milliseconds,utc,leapSeconds};
}

function gpsPosition(view,offset){
  const semiMajor=6378137,flattening=1/298.257223563,e2=flattening*(2-flattening);
  const semiMinor=semiMajor*(1-flattening),degrees=180/Math.PI;
  const x=view.getInt32(offset,true)/100,y=view.getInt32(offset+4,true)/100;
  const z=view.getInt32(offset+8,true)/100,horizontal=Math.hypot(x,y);
  const radius=Math.hypot(horizontal,z),satellites=view.getUint8(offset+18);
  if(!satellites||radius<6_350_000||radius>6_480_000)return null;
  const longitude=Math.atan2(y,x);
  let latitude=Math.atan2(z,horizontal*(1-e2));
  for(let iteration=0;iteration<6;iteration++){
    const sin=Math.sin(latitude),prime=semiMajor/Math.sqrt(1-e2*sin*sin);
    latitude=Math.atan2(z+e2*prime*sin,horizontal);
  }
  const sin=Math.sin(latitude),cos=Math.cos(latitude);
  const sinLon=Math.sin(longitude),cosLon=Math.cos(longitude);
  const prime=semiMajor/Math.sqrt(1-e2*sin*sin);
  const altitude=horizontal>1?horizontal*cos+(z+e2*prime*sin)*sin-prime:Math.abs(z)-semiMinor;
  const vx=view.getInt16(offset+12,true)/100,vy=view.getInt16(offset+14,true)/100;
  const vz=view.getInt16(offset+16,true)/100;
  const equatorial=vx*cosLon+vy*sinLon,north=-sin*equatorial+vz*cos;
  const east=-vx*sinLon+vy*cosLon,rise=cos*equatorial+vz*sin;
  const speed=Math.hypot(east,north);
  return {latitude:latitude*degrees,longitude:longitude*degrees,altitude,satellites,
    speed,rise,course:speed<.05?null:(Math.atan2(east,north)*degrees+360)%360,
    pdop:view.getUint8(offset+20)===255?null:view.getUint8(offset+20)/10};
}

function decodePacket(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let status=null,clock=null,position=null,fixSatellites=null,environment=null,calibration=null;
  let battery=null,validBlocks=0,badBlocks=0,protectedBlocks=0;
  const seen=new Set();
  for(let offset=57;offset+4<=bytes.length;){
    const tag=bytes[offset],length=bytes[offset+1],start=offset+2,end=start+length;
    if(!tag)break;
    if(end+2>bytes.length){badBlocks++;break;}
    offset=end+2;
    if(rs41Crc16(bytes.subarray(start,end))!==view.getUint16(end,true)){badBlocks++;continue;}
    validBlocks++;
    if(seen.has(tag))continue;
    seen.add(tag);
    if(tag===0x79&&length===0x28){
      const id=ascii.decode(bytes.subarray(start+2,start+10));
      if(/^[A-Z0-9]{8}$/.test(id)){
        status={id,frame:view.getUint16(start,true)};
        const volts=bytes[start+10]/10,index=bytes[start+23];
        battery=volts>0&&volts<=8?volts:null;
        if(index<50)calibration={index,bytes:[...bytes.subarray(start+24,start+40)]};
      }
    }
    if((tag===0x7a&&length===42)||(tag===0x7f&&length===27)){
      const count=length===42?12:9;
      const oscillator=Array.from({length:count},(_,i)=>{
        const index=start+i*3;
        return view.getUint16(index,true)+65536*bytes[index+2];
      });
      environment={oscillator,pressureProbe:count===12?view.getInt16(start+38,true)/100:null};
    }
    if(tag===0x7c&&length===0x1e)clock=gpsClock(view,start);
    if(tag===0x7b&&length===0x15){
      fixSatellites=view.getUint8(start+18);
      position=gpsPosition(view,start);
    }
    if(tag===0x80)protectedBlocks++;
  }
  return {status,clock,position,fixSatellites,battery,calibration,environment,validBlocks,badBlocks,protectedBlocks};
}

export function parseRs41Hex(text){
  const compact=text.replace(/\s/g,'');
  if(!compact||compact.length%2||!/^[\da-f]+$/i.test(compact))throw new Error('Use apenas pares hexadecimais e espaços no arquivo RS41.');
  const bytes=new Uint8Array(compact.length/2);
  for(let i=0;i<bytes.length;i++)bytes[i]=parseInt(compact.slice(i*2,i*2+2),16);
  return bytes;
}

function readPacket(input,offset,length,onAir,fecEnabled){
  if(offset+length>input.length)return null;
  const bytes=new Uint8Array(input.subarray(offset,offset+length));
  if(onAir)for(let index=0;index<bytes.length;index++)bytes[index]^=whitening[index&63];
  const fec=fecEnabled?correctRs41(bytes):null;
  const expected=length===320?0x0f:0xf0;
  if(bytes[56]!==expected)return null;
  return {...decodePacket(bytes),fec};
}

export function decodeRs41(input,fecEnabled=false){
  const frames=[],telemetry=[];
  let badBlocks=0,rejected=0,truncated=0,protectedBlocks=0,offset=0,correctedBytes=0,unverifiedFec=0;
  for(;offset+8<=input.length&&frames.length<10_000;offset++){
    if(input[offset]!==rs41AirHeader[0]&&input[offset]!==packetHeader[0])continue;
    const onAir=input[offset]===rs41AirHeader[0],header=onAir?rs41AirHeader:packetHeader;
    if(!header.every((byte,index)=>input[offset+index]===byte))continue;
    const format=input[offset+56]^(onAir?whitening[56]:0);
    let length=format===0x0f?320:format===0xf0?518:0;
    if(offset+57>input.length||length&&offset+length>input.length){truncated++;continue;}
    let decoded=length?readPacket(input,offset,length,onAir,fecEnabled):null;
    if(!length&&fecEnabled){
      for(const candidate of [320,518]){
        const alternative=readPacket(input,offset,candidate,onAir,true);
        if(alternative?.fec.valid&&alternative.status){length=candidate;decoded=alternative;break;}
      }
    }
    if(!decoded){rejected++;continue;}
    badBlocks+=decoded.badBlocks;
    protectedBlocks+=decoded.protectedBlocks;
    if(!decoded.status){rejected++;continue;}
    if(decoded.fec){
      correctedBytes+=decoded.fec.corrected.length;
      if(!decoded.fec.valid)unverifiedFec++;
    }
    frames.push({...decoded,offset,length,encoding:onAir?'RF':'Dewhitened'});
    const {status,clock,position}=decoded;
    if(clock?.utc&&position)telemetry.push({...status,datetime:clock.utc,type:'RS41',
      lat:position.latitude,lon:position.longitude,alt:position.altitude,
      vel_v:position.rise,vel_h:position.speed,heading:position.course,gps_sats:position.satellites});
    offset+=length-1;
  }
  return {frames,telemetry,badBlocks,rejected,truncated,protectedBlocks,correctedBytes,unverifiedFec,
    fecEnabled,partial:offset+8<=input.length};
}

