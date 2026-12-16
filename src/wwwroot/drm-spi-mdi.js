import {readSpiMot} from './dab-spi.js';

export const maxDrmMdiBytes=16*1024*1024;
const uint=bytes=>bytes.reduce((n,b)=>n*256+b,0);
const ascii=bytes=>String.fromCharCode(...bytes);
const decoder=new TextDecoder('utf-8',{fatal:true});

function crc(bytes,degree,polynomial){
  const mask=(1<<degree)-1,top=1<<(degree-1);
  let value=mask;
  for(const byte of bytes){
    value^=byte<<(degree-8);
    for(let bit=0;bit<8;bit++)value=((value<<1)^(value&top?polynomial:0))&mask;
  }
  return value^mask;
}
const valid16=bytes=>crc(bytes.subarray(0,-2),16,0x1021)===uint(bytes.subarray(-2));

function tags(payload){
  const result=new Map();
  for(let p=0;p<payload.length;){
    if(p+8>payload.length)throw Error('Cabeçalho TAG MDI truncado.');
    const key=ascii(payload.subarray(p,p+4)),length=uint(payload.subarray(p+4,p+8));
    const size=Math.ceil(length/8);p+=8;
    if(p+size>payload.length||result.has(key)||result.size>64)throw Error('TAG MDI inválido.');
    const bytes=payload.subarray(p,p+size);
    if(length%8&&['*ptr','dlfc','fac_','sdc_','sdci','str0','str1','str2','str3'].includes(key))
      throw Error('TAG MDI de comprimento incompatível.');
    result.set(key,bytes);p+=size;
  }
  return result;
}

function sdcInfo(bytes,application){
  if(bytes.length<4||bytes.length>210||bytes[0]&240||!valid16(bytes))throw Error('CRC ou comprimento SDC inválido.');
  const apps=[],labels=new Map(),fec=new Set(),protectedIds=new Set();
  for(let p=1,end=bytes.length-2;p<end;){
    const header=bytes[p++];
    if(!header&&bytes.subarray(p,end).every(x=>x===0))break;
    const length=header>>1,stop=p+1+length,descriptor=bytes[p++];
    if(stop>end)throw Error('Entidade SDC truncada.');
    const type=descriptor>>4,body=descriptor&15,shortId=body>>2,stream=body&3;
    if(type===1&&length&&length<=64)labels.set(shortId,decoder.decode(bytes.subarray(p,stop)));
    if(!(header&1)&&type===2&&(body&1))protectedIds.add(shortId);
    if(!(header&1)&&type===14&&length===3)fec.add(shortId);
    if(!(header&1)&&type===5&&length>=4){
      const mode=bytes[p],packetLength=bytes[p+1],appId=uint(bytes.subarray(p+2,p+4));
      if((mode&0xc7)===0xc1&&appId===application&&packetLength)
        apps.push({shortId,stream,packetId:mode>>4&3,packetLength,appData:bytes.subarray(p+4,stop)});
    }
    p=stop;
  }
  return {apps,labels,fec,protectedIds};
}

function facService(bytes){
  if(bytes?.length!==9||bytes[0]&16||crc(bytes.subarray(0,8),8,0x1d)!==bytes[8])return null;
  const sid=uint(bytes.subarray(2,6))>>>4&0xffffff;
  return {shortId:bytes[5]>>2&3,id:'drm:'+sid.toString(16).padStart(6,'0'),protected:!!(bytes[7]&64)};
}

function streamBytes(sdci,stream){
  if(!sdci||sdci[0]>>4!==0||sdci.length<4||sdci.length>13||(sdci.length-1)%3)return null;
  const p=1+stream*3;
  if(p+3>sdci.length)return null;
  const pair=uint(sdci.subarray(p,p+3));
  return (pair>>12)+(pair&4095);
}

function addPackets(track,data,seconds){
  const length=track.packetLength+3;
  function lose(){
    if(track.unit)track.events.push({kind:'incomplete'});
    track.unit=null;
  }
  for(let p=0;p<data.length;p+=length){
    const packet=data.subarray(p,p+length),header=packet[0];
    if((header>>4&3)!==track.packetId)continue;
    if(!valid16(packet)){track.events.push({kind:'reject'});lose();continue;}
    track.targetPackets++;
    const padded=!!(header&8),first=!!(header&128),last=!!(header&64);
    const start=padded?2:1,size=padded?packet[1]:length-3;
    if(start+size>length-2){track.events.push({kind:'reject'});lose();continue;}
    if(size===0){lose();continue;}
    const index=header&7;
    if(first){lose();track.unit={parts:[],size:0,last:index};}
    else if(!track.unit||index!==((track.unit.last+1)&7)){lose();continue;}
    const unit=track.unit;
    unit.last=index;unit.size+=size;
    if(unit.size>8215){track.events.push({kind:'reject'});lose();continue;}
    unit.parts.push(packet.subarray(start,start+size));
    if(last){
      const body=new Uint8Array(unit.size);
      let at=0;
      for(const part of unit.parts){body.set(part,at);at+=part.length;}
      track.events.push({kind:'group',body,seconds});track.unit=null;
    }
  }
}

// Unwrapped DCP AF packets carrying DRM MDI A–D, TS 102 820/821 and ES 201 980.
export function readDrmMdiPackets(bytes,application){
  if(!bytes.length||bytes.length>maxDrmMdiBytes)throw Error('Arquivo MDI vazio ou acima de 16 MiB.');
  const tracks=new Map(),fac=new Map(),apps=new Map(),labels=new Map(),fec=new Set(),protectedIds=new Set();
  let firstFrame=null,previousFrame=null,frames=0,rejectedFrames=0,gaps=0;
  function gap(){
    for(const track of tracks.values()){
      if(track.unit)track.events.push({kind:'incomplete'});
      track.events.push({kind:'gap'});track.unit=null;
    }
    fac.clear();apps.clear();labels.clear();fec.clear();protectedIds.clear();
  }
  for(let p=0;p<bytes.length;){
    if(p+12>bytes.length||bytes[p]!==65||bytes[p+1]!==70)
      throw Error('Esperado MDI em pacotes AF completos, sem encapsulamento adicional.');
    const end=p+12+uint(bytes.subarray(p+2,p+6));
    if(end>bytes.length)throw Error('Pacote AF MDI truncado.');
    const packet=bytes.subarray(p,end);p=end;
    if(packet[8]!==0x90||packet[9]!==84)throw Error('Este leitor requer pacotes AF TAG 1.0 com CRC.');
    if(!valid16(packet)){rejectedFrames++;gap();previousFrame=null;continue;}
    const fields=tags(packet.subarray(10,-2)),ptr=fields.get('*ptr'),count=fields.get('dlfc');
    if(ptr?.length!==8||ascii(ptr.subarray(0,4))!=='DMDI'||uint(ptr.subarray(4,6))>1||count?.length!==4)
      throw Error('Identificação DMDI ou contador lógico inválido.');
    const frame=uint(count),facBytes=fields.get('fac_');
    if(facBytes?.length===15)throw Error('Este leitor MDI aceita modos DRM A–D.');
    if(previousFrame!==null&&frame!==((previousFrame+1)>>>0)){gaps++;gap();}
    previousFrame=frame;firstFrame??=frame;frames++;
    const service=facService(facBytes);
    if(!service){rejectedFrames++;gap();continue;}
    const previous=fac.get(service.shortId);
    if(previous&&(previous.id!==service.id||previous.protected!==service.protected))gap();
    fac.set(service.shortId,service);
    const sdc=fields.get('sdc_');
    if(sdc){
      let current;
      try{current=sdcInfo(sdc,application);}catch{rejectedFrames++;gap();continue;}
      for(const app of current.apps)apps.set(app.shortId+':'+app.stream+':'+app.packetId,app);
      for(const [short,label] of current.labels)labels.set(short,label);
      for(const stream of current.fec)fec.add(stream);
      for(const short of current.protectedIds)protectedIds.add(short);
    }
    for(const app of apps.values()){
      const identity=fac.get(app.shortId);
      if(!identity||identity.protected||protectedIds.has(app.shortId)||fec.has(app.stream)&&app.packetId===3)continue;
      const stream=fields.get('str'+app.stream),expected=streamBytes(fields.get('sdci'),app.stream);
      if(!stream?.length)continue;
      const key=identity.id+':'+app.stream+':'+app.packetId;
      if(!tracks.has(key))tracks.set(key,{...app,serviceId:identity.id,label:labels.get(app.shortId)||identity.id,
        unit:null,events:[],targetPackets:0});
      const track=tracks.get(key);
      if(stream.length!==expected||stream.length%(app.packetLength+3)||app.packetLength!==track.packetLength||
        application!==7&&(app.appData.length!==track.appData.length||!app.appData.every((v,i)=>v===track.appData[i]))){
        track.events.push({kind:'gap'});track.unit=null;rejectedFrames++;continue;
      }
      addPackets(track,stream,(((frame-firstFrame)>>>0)+1)*.4);
    }
  }
  return {frames,rejectedFrames,gaps,tracks:[...tracks.values()]};
}

export async function readDrmMdiSpi(bytes){
  const {tracks,...diagnostics}=readDrmMdiPackets(bytes,7),channels=[];
  for(const track of tracks){
    const {objects,...transport}=await readSpiMot(handlers=>{
      for(const event of track.events){
        if(event.kind==='group')handlers.group(event.body,event.seconds);else handlers[event.kind]();
      }
      if(track.unit)handlers.incomplete();
      return {targetPackets:track.targetPackets};
    });
    channels.push({objects,...transport,serviceId:track.serviceId,service:track.label,channel:track.stream,address:track.packetId});
  }
  return {...diagnostics,channels};
}
