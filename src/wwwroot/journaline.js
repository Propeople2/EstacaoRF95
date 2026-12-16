import {readDabPacketGroups,readDabMp2PadGroups,readDabPlusPadGroups} from './dab-slideshow.js';
import {unpackPlus} from './dab-plus.js';
import {readDrmMdiPackets} from './drm-spi-mdi.js';

const read16=(bytes,p)=>bytes[p]*256+bytes[p+1];
const utf8=new TextDecoder('utf-8',{fatal:true});
const maxBytes=4092;

function hasCrc(bytes){
  let crc=65535;
  for(const byte of bytes.subarray(0,-2)){
    crc^=byte<<8;
    for(let i=0;i<8;i++)crc=((crc<<1)^(crc&32768?0x1021:0))&65535;
  }
  return (crc^65535)===read16(bytes,bytes.length-2);
}

async function inflate(bytes,limit){
  const reader=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const result=new Uint8Array(limit);
  let length=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)return result.subarray(0,length);
      if(length+value.length>limit){await reader.cancel();throw Error('Objeto JML acima do limite.');}
      result.set(value,length);length+=value.length;
    }
  }finally{reader.releaseLock();}
}

// ETSI TS 102 979 clauses 5 and 8. Rendering is limited to visual text.
async function object(bytes,extra){
  const id=read16(bytes,0),flags=bytes[2],type=flags>>5,header=3+extra;
  if(id>=0xf000||type<1||type>4||bytes.length<=header)throw Error('Cabeçalho JML inválido.');
  let content=bytes.subarray(header);
  if(flags&8){
    if(content[0]!==8)throw Error('Compressão JML desconhecida.');
    content=await inflate(content.subarray(1),maxBytes-header);
  }
  if(content[0]!==1)throw Error('Título obrigatório ausente.');
  const sections=[];
  let current;
  for(let p=0;p<content.length;){
    const byte=content[p++];
    if(byte<16&&byte!==5){
      if(byte===0){current=undefined;continue;}
      current={code:byte,bytes:[]};
      if(byte===2){
        if(p+2>content.length)throw Error('Destino JML truncado.');
        current.target=read16(content,p);p+=2;
      }
      sections.push(current);
    }else if(byte===0x1a||byte===0x1b){
      const length=content[p++]+1;
      if(!Number.isFinite(length)||p+length>content.length)throw Error('Escape JML truncado.');
      p+=length;
    }else if(byte===0x1c||byte===0x1d){
      if(p===content.length)throw Error('Escape JML estendido truncado.');
      p++;
    }else if(current&&byte>=32)current.bytes.push(byte);
    else if(current&&byte===0x10)current.bytes.push(current.code===3?10:32);
    else if(current&&current.code===4&&byte===5)current.bytes.push(32);
  }
  const texts=sections.map(({bytes,...section})=>({...section,text:utf8.decode(Uint8Array.from(bytes))}));
  const titles=texts.filter(s=>s.code===1),known=texts.filter(s=>s.code>=2&&s.code<=4);
  if(titles.length!==1||!titles[0].text.trim()||known.some(s=>s.code!==[0,2,3,0,4][type]||!s.text.trim())||
    (type===1&&(!known.length||known.length>32))||(type===2&&known.length!==1)||(type===4&&!known.length))
    throw Error('Campos JML incompatíveis com o tipo.');
  return {id,type,revision:flags&7,title:titles[0].text,items:known.map(({code,...item})=>item)};
}

async function readJournaline(appData,events){
  if(appData.length<2||appData.length===3)throw Error('Sinalização Journaline incompleta.');
  const extra=appData[1],entry=appData.length>=4?read16(appData,2):0,objects=new Map();
  let rejected=0,incomplete=0,management=0;
  for(const event of events){
    if(event.kind==='reject'){rejected++;continue;}
    if(event.kind==='incomplete'){incomplete++;continue;}
    if(event.kind!=='group')continue;
    const data=event.body;
    if(data.length<5||data.length>maxBytes+4||![0x40,0x46].includes(data[0])||!hasCrc(data)){
      rejected++;continue;
    }
    if(data[0]===0x46){management++;continue;}
    try{
      const page=await object(data.subarray(2,-2),extra);
      objects.set(page.id,{...page,seconds:event.seconds});
    }catch{rejected++;}
  }
  return {entry,objects:[...objects.values()],rejected,incomplete,management};
}

export async function readDabPacketJournaline(data,size,service){
  const events=[];
  readDabPacketGroups(data,size,service.address,service.scheme,{
    group:(body,seconds)=>events.push({kind:'group',body,seconds}),
    reject:()=>events.push({kind:'reject'}),
    incomplete:()=>events.push({kind:'incomplete'}),
    gap:()=>{}
  });
  return readJournaline(service.appData,events);
}

export async function readDabPadJournaline(data,size,service){
  const events=[],{type,appData}=service.journalinePad;
  const handlers={
    group:(body,seconds)=>events.push({kind:'group',body,seconds}),
    reject:()=>events.push({kind:'reject'}),
    incomplete:()=>events.push({kind:'incomplete'}),
    minSize:7,
    maxSize:maxBytes+4
  };
  if(service.plus)readDabPlusPadGroups(unpackPlus(data,size,true),type,handlers);
  else readDabMp2PadGroups(data,size,type,handlers);
  return readJournaline(appData,events);
}

export async function readDrmJournaline(bytes){
  const {tracks,...diagnostics}=readDrmMdiPackets(bytes,0x44a),services=[];
  for(const track of tracks){
    const result=await readJournaline(track.appData,track.events);
    if(track.unit)result.incomplete++;
    services.push({...result,label:track.label,id:track.serviceId,channel:track.stream,address:track.packetId});
  }
  return {...diagnostics,services};
}
