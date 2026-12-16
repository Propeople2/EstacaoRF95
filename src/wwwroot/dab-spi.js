import {maxSpiBytes,readBroadcastSpi} from './broadcast-spi.js';
import {readDabPacketGroups,readDabMp2PadGroups,readDabPlusPadGroups,readMotGroup} from './dab-slideshow.js';
import {readDabLabel} from './dab-fib.js';
import {unpackPlus} from './dab-plus.js';

const u16=(b,p)=>b[p]*256+b[p+1];
const equal=(a,b)=>a.length===b.length&&a.every((value,i)=>value===b[i]);
const series=()=>({parts:new Map(),size:0,last:null,failed:false});
const directoryLimit=64*1024,bufferLimit=1024*1024,groupLimit=32768;

function collect(state,part,limit){
  if(state.failed)return null;
  const {index,bytes,last}=part,previous=state.parts.get(index);
  if(index>1023||(previous&&(!equal(previous,bytes)||Boolean(last)!==(state.last===index)))||(!previous&&state.size+bytes.length>limit)||
    (state.last!==null&&(index>state.last||last&&index!==state.last))||
    (last&&[...state.parts.keys()].some(key=>key>index))){
    state.failed=true;throw Error('Segmentos MOT incompatíveis.');
  }
  if(last)state.last=index;
  if(!previous){state.parts.set(index,bytes);state.size+=bytes.length;}
  if(state.last===null||state.parts.size!==state.last+1)return null;
  const assembled=new Uint8Array(state.size);
  let offset=0;
  for(let i=0;i<=state.last;i++){
    const fragment=state.parts.get(i);
    assembled.set(fragment,offset);offset+=fragment.length;
  }
  return assembled;
}

function parameters(bytes){
  const result=new Map();
  for(let offset=0;offset<bytes.length;){
    const descriptor=bytes[offset++],format=descriptor>>6,id=descriptor&63;
    let length=[0,1,4,0][format];
    if(format===3){
      if(offset>=bytes.length)throw Error('Parâmetro MOT truncado.');
      length=bytes[offset++];
      if(length&128){
        if(offset>=bytes.length)throw Error('Parâmetro MOT truncado.');
        length=(length&127)*256+bytes[offset++];
      }
    }
    if(offset+length>bytes.length)throw Error('Conteúdo de parâmetro MOT truncado.');
    if([12,17,33,35].includes(id)&&result.has(id))throw Error('Parâmetro MOT repetido.');
    result.set(id,bytes.subarray(offset,offset+length));offset+=length;
  }
  return result;
}

function contentName(title){
  if(!title||title.length<2)return null;
  const charset=title[0]>>4,bytes=title.subarray(1);
  // ETSI TS 101 756, Table 19. Decode ISO-8859-1 directly to avoid the Windows-1252 alias.
  if(charset===4)return bytes.every(byte=>byte>=32&&(byte<127||byte>=160))?String.fromCharCode(...bytes):null;
  return readDabLabel(bytes,charset,false);
}

function directory(bytes){
  if(bytes.length<13||new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(0)!==bytes.length||
    bytes[9]&224)throw Error('Diretório MOT inválido ou comprimido.');
  const extensionLength=u16(bytes,11),entries=u16(bytes,4),objects=new Map(),ids=new Set();
  let p=13+extensionLength;
  if(p>bytes.length||entries>256)throw Error('Limite do diretório MOT excedido.');
  parameters(bytes.subarray(13,p));
  for(let i=0;i<entries;i++){
    if(p+9>bytes.length)throw Error('Entrada MOT truncada.');
    const id=u16(bytes,p),b=bytes.subarray(p+2),length=(b[3]&15)*512+b[4]*2+(b[5]>>7);
    if(length<7||length>b.length||ids.has(id))throw Error('Entrada MOT incompatível ou repetida.');
    ids.add(id);p+=2+length;
    const type=b[5]>>1&63,subtype=((b[5]&1)<<8)|b[6];
    if(type!==7||(subtype!==0&&subtype!==1))continue;
    const params=parameters(b.subarray(7,length)),title=params.get(12);
    const size=b[0]*2**20+b[1]*4096+b[2]*16+(b[3]>>4);
    const name=contentName(title);
    const compression=params.get(17),profiles=params.get(33);
    const gzip=compression?.length===1&&compression[0]===1;
    const supported=!!name?.trim()&&!params.has(35)&&size>0&&size<=maxSpiBytes&&
      (!compression||gzip&&(!profiles||profiles.includes(2)&&!profiles.includes(1)));
    objects.set(id,{name,charset:title?.length?title[0]>>4:null,type:subtype===0?'SI':'PI',size,gzip,supported,
      descriptor:b.subarray(0,length),body:series()});
  }
  if(p!==bytes.length)throw Error('Tamanho das entradas MOT não corresponde ao diretório.');
  return {objects,ids};
}

async function inflateMot(body,limit){
  const stream=new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'));
  const reader=stream.getReader(),chunks=[];
  let length=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      length+=value.length;
      if(length>limit){await reader.cancel();throw RangeError('Limite de descompressão MOT excedido.');}
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  const decoded=new Uint8Array(length);
  let start=0;
  for(const chunk of chunks){decoded.set(chunk,start);start+=chunk.length;}
  return decoded;
}

async function decodeDirectory(bytes,type){
  if(type===6)return directory(bytes);
  if(bytes.length<10||bytes[0]>>>6!==2||bytes[4]!==1||bytes[5]&192)
    throw Error('Cabeçalho do diretório MOT comprimido inválido.');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const length=view.getUint32(5);
  if((view.getUint32(0)&0x3fffffff)!==bytes.length||length<13||length>directoryLimit)
    throw Error('Tamanho do diretório MOT comprimido inválido.');
  const inflated=await inflateMot(bytes.subarray(9),length);
  if(inflated.length!==length)throw Error('Tamanho descomprimido do diretório MOT divergente.');
  return directory(inflated);
}

export function readDabPacketSpi(bytes,cifSize,service){
  return readSpiMot(handlers=>readDabPacketGroups(bytes,cifSize,service.address,service.scheme,handlers,
    {recoverPartialFec:true}));
}

export function readDabPadSpi(bytes,cifSize,service){
  const {type}=service.spiPad;
  return readSpiMot(handlers=>{
    const pad={...handlers,minSize:12};
    if(service.plus)readDabPlusPadGroups(unpackPlus(bytes,cifSize,true),type,pad);
    else readDabMp2PadGroups(bytes,cifSize,type,pad);
  });
}

export async function readSpiMot(readTransport){
  let current=null,pending=null,directoryId=null,directoryCompression=null;
  let lastObjects=new Map();
  let rejected=0,incomplete=0,unsupported=0,announced=0;
  let waiting=[],waitingBytes=0,earlySegments=0,eventBytes=0,motGroups=0;
  const finished=new Map();
  const events=[];
  const transport=readTransport({
    reject:()=>{rejected++;},incomplete:()=>{incomplete++;},gap:()=>{
      if(events.at(-1)!==null)events.push(null);
    },
    group:(data,seconds)=>{
      const type=data[0]&15;
      if(type!==4&&type!==6&&type!==7)return;
      const part=readMotGroup(data,[4,6,7]);
      if(!part){rejected++;return;}
      motGroups++;
      eventBytes+=data.length;
      if(events.length>=groupLimit||eventBytes>16*1024*1024)throw RangeError('Limite de grupos SPI excedido.');
      events.push({part,seconds});
    }
  });
  function addBody({part,seconds},early=false){
    // Body identity comes from a complete directory in this reception interval.
    const object=current?.objects.get(part.id);
    if(!object?.supported)return;
    try{
      const body=collect(object.body,part,object.size);
      if(early)earlySegments++;
      if(!body||finished.has(part.id))return;
      if(body.length!==object.size)throw Error('Comprimento do objeto SPI difere do diretório.');
      finished.set(part.id,{object,seconds,body});
    }catch{
      rejected++;
      finished.delete(part.id);
      object.body.failed=true;
    }
  }
  for(const event of events){
    if(event===null){
      current=null;pending=null;waiting=[];waitingBytes=0;
      continue;
    }
    const {part}=event,{type}=part;
    if(type===4){
      if(current?.ids.has(part.id))addBody(event);
      else if(waiting.length<512&&waitingBytes+part.bytes.length<=bufferLimit){
        waiting.push(event);waitingBytes+=part.bytes.length;
      }
      continue;
    }
    if(current?.id===part.id)continue;
    if(pending?.id!==part.id){
      if(pending){waiting=[];waitingBytes=0;}
      pending={id:part.id,encodings:new Map()};
    }
    if(!pending.encodings.has(type))pending.encodings.set(type,series());
    const candidate=pending.encodings.get(type);
    try{
      const assembled=collect(candidate,part,directoryLimit);
      if(!assembled)continue;
      const {objects,ids}=await decodeDirectory(assembled,type);
      for(const [id,object] of objects){
        const previous=current?.objects.get(id);
        // A directory update can leave an object and its segmentation unchanged.
        if(previous&&equal(previous.descriptor,object.descriptor))object.body=previous.body;
      }
      for(const [id,done] of finished){
        const object=objects.get(id);
        // A repeated directory ID after a transport gap cannot vouch for the previous payload.
        if(!object||!current||!equal(done.object.descriptor,object.descriptor))
          finished.delete(id);
      }
      current={id:part.id,objects,ids};
      directoryId=part.id;directoryCompression=type===7?'gzip':null;
      lastObjects=objects;
      announced=objects.size;
      unsupported=[...objects.values()].filter(object=>!object.supported).length;
      pending=null;
      for(const buffered of waiting)addBody(buffered,true);
      waiting=[];waitingBytes=0;
    }catch{
      rejected++;
      candidate.failed=true;
    }
  }
  if(current)for(const [id,object] of current.objects)if(object.supported&&!object.body.failed&&!finished.has(id))incomplete++;
  const objects=[];
  let oversized=0;
  for(const [transportId,{object,seconds,body}] of finished){
    try{
      const payload=object.gzip?await inflateMot(body,maxSpiBytes):body;
      const decoded=readBroadcastSpi(payload);
      if(decoded.type!==object.type)throw Error('Tipo do objeto SPI difere do diretório.');
      objects.push({...decoded,contentName:object.name,transportId,seconds,compression:object.gzip?'gzip':null,
        wireBytes:body.length,decodedBytes:payload.length});
    }catch(error){rejected++;object.body.failed=true;if(error instanceof RangeError)oversized++;}
  }
  const decodedIds=new Set(objects.map(object=>object.transportId));
  const announcedObjects=[...lastObjects].map(([transportId,{name,charset,type,size,supported,body}])=>({
    transportId,name,charset,type,wireBytes:size,receivedSegments:body.parts.size,
    state:!supported?'unsupported':decodedIds.has(transportId)?'decoded':body.failed?'rejected':
      body.parts.size?'incomplete':'missing'
  }));
  return {objects,directoryId,directoryCompression,earlySegments,announced,announcedObjects,motGroups,rejected,incomplete,unsupported,oversized,...transport};
}
