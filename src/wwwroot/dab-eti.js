import {readFib} from './dab-fib.js';
import {packetDirectory} from './dab-packet-fic.js';

function crc(bytes){
  let value=65535;
  for(const octet of bytes){
    value^=octet<<8;
    for(let bit=0;bit<8;bit++)value=(value&32768?value*2^4129:value*2)&65535;
  }
  return value^65535;
}
const u16=(b,p)=>b[p]*256+b[p+1];
export function mapping(fib,services){
  for(let p=0;p<30&&fib[p]!==255;){
    const header=fib[p++],end=p+(header&31);
    if(end>30||end===p)throw Error('FIG inválido no multiplex.');
    if((header>>5)===0 && fib[p]===2){
      p++;
      while(p<end){
        if(p+3>end)throw Error('Descrição do serviço incompleta.');
        const id=u16(fib,p),flags=fib[p+2],count=flags&15;p+=3;
        if(p+2*count>end)throw Error('Componente de serviço truncado.');
        for(let i=0;i<count;i++,p+=2){
          const component=fib[p],info=fib[p+1];
          if((component!==0 && component!==63)||!(info&2))continue;
          const channel=info>>2,entry={channel,plus:component===63,protected:!!((flags&0x70)||(info&1))};
          if(services.has(id)&&JSON.stringify(services.get(id))!==JSON.stringify(entry))throw Error('O serviço mudou de subcanal durante este arquivo.');
          services.set(id,entry);
        }
      }
    }
    p=end;
  }
}
const frameSize=6144;
const etiBatchBytes=256*frameSize;
const maxEtiFrames=75000;
export const maxSpiEtiBytes=128*1024*1024;

function etiSync(bytes,start){
  const sync=bytes[start+1]*65536+u16(bytes,start+2);
  return bytes[start]===255&&(sync===0x073ab6||sync===0xf8c549)?sync:-1;
}

function etiInput(bytes){
  if(etiSync(bytes,0)>=0)return {format:'ETI-NI',header:0,compact:false,expected:null};
  // ODR-DabMux writes unsigned little-endian lengths on supported Windows/Linux hosts.
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(etiSync(bytes,2)>=0)return {format:'ETI streamed',header:0,compact:true,expected:null};
  if(etiSync(bytes,6)>=0)return {format:'ETI framed',header:4,compact:true,expected:view.getUint32(0,true)};
  throw Error('Formato ETI não reconhecido. Use ETI-NI, streamed ou framed.');
}

function etiFrames(input,readFrame){
  let pending=new Uint8Array(0),frameCount=0;
  return {
    push(bytes){
      if(pending.length){
        const joined=new Uint8Array(pending.length+bytes.length);
        joined.set(pending);joined.set(bytes,pending.length);bytes=joined;
      }
      let offset=0;
      while(offset<bytes.length){
        if(input.compact&&bytes.length-offset<2)break;
        const length=input.compact?bytes[offset]+256*bytes[offset+1]:frameSize;
        if(length<20||length>frameSize)throw Error('Comprimento de quadro ETI incompatível.');
        const start=offset+(input.compact?2:0),end=start+length;
        if(end>bytes.length)break;
        if(input.expected!==null&&frameCount>=input.expected)
          throw Error('Quantidade de quadros ETI difere do cabeçalho.');
        if(frameCount>=maxEtiFrames)throw Error('Multiplex ETI acima do limite de 30 minutos.');
        readFrame(bytes.subarray(start,end),input.compact);
        frameCount++;
        offset=end;
      }
      pending=bytes.slice(offset);
    },
    finish(){
      if(!frameCount||pending.length)throw Error('Quadro ETI incompleto.');
      if(input.expected!==null&&frameCount!==input.expected)
        throw Error('Quantidade de quadros ETI difere do cabeçalho.');
      return frameCount;
    }
  };
}

function etiReader(onFrame,collectFic=true){
  const services=new Map(),labels=new Map(),directory=packetDirectory();
  let last=-1,lastSync=-1,frameIndex=0;
  function readFrame(b,compact){
    const sync=etiSync(b,0);
    if(sync<0||sync===lastSync||
       b[4]>=250||(last>=0 && b[4]!==((last+1)%250)))throw Error('Sincronismo ou continuidade ETI inválidos.');
    last=b[4];lastSync=sync;
    const count=b[5]&127,endHeader=8+count*4,startMst=endHeader+4;
    const fic=b[5]&128?((b[6]>>3&3)===3?128:96):0,end=8+4*(u16(b,6)&2047);
    if(end+8>b.length||(compact&&end+8!==b.length)||startMst+fic>end||
       crc(b.subarray(4,endHeader+2))!==u16(b,endHeader+2)||
       crc(b.subarray(startMst,end))!==u16(b,end))throw Error('Estrutura ou CRC do ETI inválido.');
    for(let pos=startMst;collectFic&&pos<startMst+fic;pos+=32){
      const fib=b.subarray(pos,pos+32);
      if(crc(fib.subarray(0,30))!==u16(fib,30))throw Error('CRC inválido no FIB.');
      mapping(fib,services);
      directory.add(fib);
      for(const l of readFib(fib).labels)if(l.kind!=='Ensemble')labels.set(l.id,l);
    }
    let offset=startMst+fic;
    const channels=new Map();
    for(let i=0;i<count;i++){
      const p=8+i*4,channel=b[p]>>2,len=(u16(b,p+2)&1023)*8;
      if(!len||channels.has(channel)||offset+len>end)throw Error('Subcanal ETI incompatível.');
      channels.set(channel,b.subarray(offset,offset+len));offset+=len;
    }
    if(offset!==end)throw Error('Comprimento MST incompatível.');
    onFrame(channels,frameIndex++);
  }
  return {
    readFrame,
    result(){
      const serviceLabels=[...labels.values()];
      return {services:[...services].map(([id,entry])=>({id,...entry,label:labels.get(id)?.label||'Serviço '+id,
        slideshowType:directory.slideshowType(id,entry.channel),journalinePad:directory.journalinePad(id,entry.channel),
        spiPad:directory.spiPad(id,entry.channel)})),
        packets:directory.list(serviceLabels),spi:directory.list(serviceLabels,7),
        journaline:directory.list(serviceLabels,0x44a)};
    }
  };
}

export function readEti(bytes){
  if(!bytes.length||bytes.length>16*1024*1024)throw Error('ETI vazio ou acima de 16 MiB.');
  const input=etiInput(bytes);
  const frames=[],reader=etiReader(frame=>frames.push(frame));
  const scan=etiFrames(input,reader.readFrame);
  scan.push(bytes.subarray(input.header));
  scan.finish();
  return {...reader.result(),frames,format:input.format};
}

export async function readSpiEtiFile(file,isCurrent){
  if(!file.size||file.size>maxSpiEtiBytes)throw Error('Use um ETI com quadros completos e até 128 MiB.');
  const input=etiInput(new Uint8Array(await file.slice(0,10).arrayBuffer()));
  async function scan(reader){
    const framing=etiFrames(input,reader.readFrame);
    for(let offset=input.header;offset<file.size;offset+=etiBatchBytes){
      const bytes=await file.slice(offset,offset+etiBatchBytes).arrayBuffer();
      if(!isCurrent())return null;
      framing.push(new Uint8Array(bytes));
    }
    return framing.finish();
  }
  const lengths=new Map();
  const inspection=etiReader((frame,index)=>{
    for(const [channel,data] of frame){
      if(index===0)lengths.set(channel,{size:data.length,count:0});
      const fixed=lengths.get(channel);
      if(fixed?.size===data.length)fixed.count++;
    }
  });
  const frameCount=await scan(inspection);
  if(frameCount===null)return null;
  const mux=inspection.result();
  const candidates=[...mux.spi,...mux.services.filter(service=>service.spiPad&&!service.protected)];
  const subchannels=new Map();
  for(const channel of new Set(candidates.map(service=>service.channel))){
    const fixed=lengths.get(channel);
    if(fixed?.count===frameCount)subchannels.set(channel,{size:fixed.size,data:new Uint8Array(frameCount*fixed.size)});
  }
  if(subchannels.size){
    const checked=await scan(etiReader((frame,index)=>{
      for(const [channel,{size,data}] of subchannels){
        const piece=frame.get(channel);
        if(piece?.length!==size||index>=frameCount)throw Error('O subcanal ETI mudou durante a leitura.');
        data.set(piece,index*size);
      }
    },false));
    if(checked===null)return null;
    if(checked!==frameCount)throw Error('A contagem ETI mudou durante a leitura.');
  }
  return {candidates,subchannels,frameCount,format:input.format};
}
export function extractService(mux,id){
  const service=mux.services.find(s=>s.id===id);
  if(!service)throw Error('Serviço DAB indisponível.');
  if(service.protected)throw Error('Serviço sinalizado com acesso condicional.');
  return extractDabSubchannel(mux,service.channel);
}
export function extractDabSubchannel(mux,channel){
  const pieces=mux.frames.map(frame=>frame.get(channel));
  if(pieces.some(p=>!p))throw Error('Subcanal do serviço indisponível em parte do arquivo.');
  const data=new Uint8Array(pieces.reduce((n,p)=>n+p.length,0));let offset=0;
  for(const piece of pieces){data.set(piece,offset);offset+=piece.length;}
  return data;
}
