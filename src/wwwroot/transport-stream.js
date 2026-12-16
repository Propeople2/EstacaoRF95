import {readDvbEvents,readDvbNetwork,readDvbServices,readTimeOffsetCountries} from './dvb-service.js';

const tsSize=188;
const pcrWrap=2**33*300;
const crcTable=Uint32Array.from({length:256},(_,index)=>{
  let crc=index<<24;
  for(let bit=0;bit<8;bit++)crc=(crc<<1)^(crc<0?0x04c11db7:0);
  return crc>>>0;
});
const streamTypes={1:'Vídeo MPEG-1',2:'Vídeo MPEG-2',3:'Áudio MPEG-1',4:'Áudio MPEG-2',6:'Dados privados',
  15:'Áudio AAC',16:'Vídeo MPEG-4 Visual',17:'Áudio AAC LATM',27:'Vídeo H.264',36:'Vídeo HEVC',
  129:'Áudio AC-3',135:'Áudio E-AC-3'};
const uint16=(bytes,offset)=>bytes[offset]*256+bytes[offset+1];
const field13=(bytes,offset)=>uint16(bytes,offset)&8191;
const length12=(bytes,offset)=>uint16(bytes,offset)&4095;

export function mpegTableCrc(bytes){
  let crc=0xffffffff;
  for(const byte of bytes)crc=(crc<<8)^crcTable[(crc>>>24)^byte];
  return crc>>>0;
}

function findSync(bytes,start,limit,sizes){
  for(let offset=start;offset<limit;offset++){
    if(bytes[offset]!==0x47)continue;
    for(const stride of sizes){
      let count=1;
      while(count<7&&bytes[offset+count*stride]===0x47)count++;
      if(count>=5)return {offset,stride};
    }
  }
  return null;
}

function descriptors(bytes,start,end){
  let conditional=false,codec=null,language=null,dataComponent=null;
  for(let offset=start;offset+2<=end;){
    const tag=bytes[offset],length=bytes[offset+1],data=offset+2;
    if(data+length>end)return null;
    if(tag===9&&length>=4)conditional=true;
    if(tag===10&&length>=4){
      const code=String.fromCharCode(...bytes.subarray(data,data+3));
      if(/^[a-z]{3}$/i.test(code))language=code;
    }
    if(tag===0x6a)codec='Áudio AC-3';
    if(tag===0x7a)codec='Áudio E-AC-3';
    if(tag===0x59)codec='Legenda DVB';
    if(tag===0xfd&&length>=2)dataComponent=uint16(bytes,data);
    offset=data+length;
  }
  return {conditional,codec,language,dataComponent};
}

function parsePmt(bytes){
  const end=bytes.length-4,start=12+length12(bytes,10);
  if(start>end)return null;
  const program=descriptors(bytes,12,start),streams=[];
  if(!program)return null;
  let offset=start;
  for(;offset+5<=end;){
    const type=bytes[offset],pid=field13(bytes,offset+1),stop=offset+5+length12(bytes,offset+3);
    if(stop>end)return null;
    const details=descriptors(bytes,offset+5,stop);
    if(!details)return null;
    const {conditional,language,codec,dataComponent}=details;
    const caption=type===6&&[0x0008,0x0012].includes(dataComponent)?dataComponent:null;
    streams.push({type,pid,conditional,language,codec:caption?'Legenda ISDB':codec??streamTypes[type]??'Tipo '+type,
      ...(caption?{captionComponent:caption}:{})});
    offset=stop;
  }
  if(offset!==end)return null;
  return {pcrPid:field13(bytes,8),conditional:program.conditional,streams,version:(bytes[5]>>1)&31};
}

function makeTables(stats){
  const state={transportId:null,version:null,programs:new Map(),pmtPids:new Set(),maps:new Map(),parts:new Set(),lastPart:null,networkPid:null,
    siServices:new Map(),events:new Map(),eventLimit:false,transports:new Map(),countries:new Set(),
    patChanged:false,pmtChanged:new Set(),protectedServices:new Set()};
  const accepted=(pid,bytes)=>{
    const table=bytes[0];
    if(pid===20&&table===0x73&&!(bytes[1]&0x80)&&bytes.length>=14){
      if(mpegTableCrc(bytes)){stats.invalidCrc++;return;}
      const countries=readTimeOffsetCountries(bytes);
      if(!countries){stats.invalidSections++;return;}
      for(const country of countries)state.countries.add(country);
      return;
    }
    if(!(bytes[1]&0x80)||bytes.length<12)return;
    if(mpegTableCrc(bytes)){stats.invalidCrc++;return;}
    if(!(bytes[5]&1))return;
    const id=uint16(bytes,3),version=(bytes[5]>>1)&31;
    if(pid===0&&table===0&&bytes[6]<=bytes[7]&&(bytes.length-12)%4===0){
      if(id!==state.transportId||version!==state.version){
        if(state.transportId!==null)state.patChanged=true;
        Object.assign(state,{transportId:id,version,networkPid:null,lastPart:bytes[7]});
        state.programs.clear();state.maps.clear();state.parts.clear();state.pmtPids.clear();
      }
      state.parts.add(bytes[6]);
      for(let offset=8;offset<bytes.length-4;offset+=4){
        const program=uint16(bytes,offset),mapPid=field13(bytes,offset+2);
        if(!program){state.networkPid=mapPid;continue;}
        if(mapPid>=8191)continue;
        if(state.programs.has(program)&&state.programs.get(program)!==mapPid)state.patChanged=true;
        state.programs.set(program,mapPid);
        state.pmtPids.add(mapPid);
      }
    }
    if(table===2&&state.programs.get(id)===pid&&bytes.length>=16&&bytes[6]===0&&bytes[7]===0){
      const map=parsePmt(bytes);
      if(map){
        const old=state.maps.get(id);
        if(old&&JSON.stringify(old)!==JSON.stringify(map))state.pmtChanged.add(id);
        if(map.conditional||map.streams.some(stream=>stream.conditional))state.protectedServices.add(state.transportId+'/'+id);
        state.maps.set(id,map);
      }
      else stats.invalidSections++;
    }
    if(pid===17&&table===0x42){
      const sdt=readDvbServices(bytes);
      if(!sdt){stats.invalidSections++;return;}
      for(const service of sdt.services){
        const key=sdt.transportId+'/'+service.id;
        if(state.siServices.size<1024||state.siServices.has(key)){
          if(service.conditional)state.protectedServices.add(key);
          state.siServices.set(key,{...service,networkId:sdt.networkId});
        }
      }
    }
    if((pid===16||pid===state.networkPid)&&table===0x40){
      const network=readDvbNetwork(bytes);
      if(!network){stats.invalidSections++;return;}
      for(const transport of network.transports){
        const key=transport.transportId+'/'+transport.originalNetworkId;
        if(state.transports.size<512||state.transports.has(key))
          state.transports.set(key,{...transport,networkName:network.networkName,networkId:network.networkId});
      }
    }
    if(pid===18&&(table===0x4e||table>=0x50&&table<=0x5f)){
      const eit=readDvbEvents(bytes);
      if(!eit){stats.invalidSections++;return;}
      for(const event of eit.events){
        const key=[event.transportId,event.networkId,event.serviceId,event.id,event.starts].join('/');
        const preceding=state.events.get(key);
        if(!preceding&&state.events.size>=4096){state.eventLimit=true;continue;}
        if(preceding?.current&&!event.current)continue;
        if(preceding?.texts.length&&!event.texts.length)event.texts=preceding.texts;
        state.events.set(key,event);
      }
    }
  };
  return {state,accepted};
}

function appendSection(bytes,start,end,queue,accepted,stats){
  while(start<end){
    if(queue.count===0&&bytes[start]===0xff)return end;
    const next=queue.count<3?3:queue.length;
    const amount=Math.min(next-queue.count,end-start);
    queue.buffer.set(bytes.subarray(start,start+amount),queue.count);
    queue.count+=amount;start+=amount;
    if(queue.count===3&&queue.length===0){
      queue.length=3+length12(queue.buffer,1);
      const minimum=queue.buffer[0]===0x70?8:12;
      if(queue.length<minimum||queue.length>queue.buffer.length){stats.invalidSections++;queue.count=queue.length=0;return end;}
    }
    if(queue.length>0&&queue.count===queue.length){
      accepted(queue.buffer.subarray(0,queue.count));
      queue.count=queue.length=0;
      return start;
    }
  }
  return start;
}

function readSections(bytes,start,end,begin,queue,accepted,stats){
  if(!begin){
    if(queue.count)appendSection(bytes,start,end,queue,accepted,stats);
    return;
  }
  const next=start+1+bytes[start];
  if(next>end){stats.invalidSections++;queue.count=queue.length=0;return;}
  if(queue.count&&next>start+1)appendSection(bytes,start+1,next,queue,accepted,stats);
  queue.count=queue.length=0;
  for(let position=next;position<end;)position=appendSection(bytes,position,end,queue,accepted,stats);
}

function recordPcr(bytes,start,packet,clock){
  const base=bytes[start]*2**25+bytes[start+1]*2**17+bytes[start+2]*2**9+bytes[start+3]*2+(bytes[start+4]>>>7);
  const extension=(bytes[start+4]&1)*256+bytes[start+5];
  if(extension>=300)return;
  const next=base*300+extension;
  if(clock.last!==null){
    const ticks=(next-clock.last+pcrWrap)%pcrWrap;
    if(ticks>0&&ticks<=27000000){
      clock.ticks+=ticks;
      clock.packets+=packet-clock.packet;
      clock.intervals++;
    }
  }
  clock.last=next;clock.packet=packet;
}

function samePacket(bytes,first,second){
  for(let i=0;i<tsSize;i++)if(bytes[first+i]!==bytes[second+i])return false;
  return true;
}

export function inspectTransportStream(bytes){
  const sync=findSync(bytes,0,Math.min(bytes.length,65536),[188,192,204]);
  if(!sync)throw new Error('Sincronismo MPEG-TS ausente. Use uma gravação TS de 188, 192 ou 204 bytes por pacote.');
  const stats={packets:0,discarded:sync.offset===4&&sync.stride===192?0:sync.offset,resync:0,
    continuity:0,scrambled:0,invalidCrc:0,invalidSections:0,corrupt:0,duplicates:0};
  const channels=new Map(),tables=makeTables(stats);
  const {state,accepted}=tables;
  let offset=sync.offset;
  for(;offset+tsSize<=bytes.length;offset+=sync.stride){
    if(bytes[offset]!==0x47){
      const next=findSync(bytes,offset+1,Math.min(bytes.length,offset+131072),[sync.stride]);
      if(!next)break;
      stats.resync++;stats.discarded+=next.offset-offset;
      offset=next.offset;
      for(const row of channels.values()){
        row.cc=null;
        if(row.queue)row.queue.count=row.queue.length=0;
        row.clock.last=null;
      }
    }
    stats.packets++;
    const pid=field13(bytes,offset+1),control=bytes[offset+3],cc=control&15,af=(control>>4)&3;
    const begin=!!(bytes[offset+1]&0x40),tei=!!(bytes[offset+1]&0x80);
    if(!channels.has(pid))channels.set(pid,{pid,packets:0,payload:0,continuity:0,scrambled:0,corrupt:0,duplicates:0,
      cc:null,previous:null,queue:null,clock:{last:null,packet:null,ticks:0,packets:0,intervals:0}});
    const row=channels.get(pid);
    row.packets++;
    const scrambled=!!(control&0xc0);
    if(scrambled){row.scrambled++;stats.scrambled++;}
    const afLength=af&2?bytes[offset+4]+1:0,payload=offset+4+afLength,end=offset+tsSize;
    if(tei||!af||payload>end||((af&1)&&payload===end)){
      row.corrupt++;stats.corrupt++;row.cc=null;row.clock.last=null;
      if(row.queue)row.queue.count=row.queue.length=0;
      continue;
    }
    const flags=afLength>=2?bytes[offset+5]:0;
    if(flags&0x80){row.cc=null;row.clock.last=null;if(row.queue)row.queue.count=row.queue.length=0;}
    if((flags&0x10)&&afLength>=8)recordPcr(bytes,offset+6,stats.packets,row.clock);
    if(!(af&1))continue;
    if(pid!==8191&&row.cc!==null&&cc!==((row.cc+1)&15)){
      if(cc===row.cc&&samePacket(bytes,row.previous,offset)){row.duplicates++;stats.duplicates++;continue;}
      row.continuity++;stats.continuity++;
      if(row.queue)row.queue.count=row.queue.length=0;
    }
    row.cc=cc;row.previous=offset;
    row.payload+=end-payload;
    if(scrambled){if(row.queue)row.queue.count=row.queue.length=0;continue;}
    if(pid!==0&&pid!==16&&pid!==17&&pid!==18&&pid!==20&&pid!==state.networkPid&&!state.pmtPids.has(pid))continue;
    row.queue??={count:0,length:0,buffer:new Uint8Array(pid===18?4096:1024)};
    readSections(bytes,payload,end,begin,row.queue,section=>accepted(pid,section),stats);
  }
  stats.trailing=Math.max(0,bytes.length-offset);
  const knownNetworks=new Set([...state.programs.keys()].map(id=>
    state.siServices.get(state.transportId+'/'+id)?.networkId).filter(Number.isInteger));
  const currentTransport=[...state.transports.values()].find(row=>
    row.transportId===state.transportId&&(!knownNetworks.size||knownNetworks.has(row.originalNetworkId)))??null;
  const brazil=state.countries.size===1&&state.countries.has('BRA')&&
    currentTransport?.delivery.some(row=>row.system==='ISDB-T');
  const programs=[...state.programs].map(([id,pmtPid])=>{
    const map=state.maps.get(id);
    const service=state.siServices.get(state.transportId+'/'+id);
    let info=null;
    if(service){
      const {brazilName,brazilProvider,...fields}=service;
      info={...fields,name:brazil?brazilName??fields.name:fields.name,
        provider:brazil?brazilProvider??fields.provider:fields.provider};
    }
    const streams=(map?.streams??[]).map(stream=>({...stream,scrambledPackets:channels.get(stream.pid)?.scrambled??0}));
    return {id,pmtPid,pcrPid:map?.pcrPid??null,version:map?.version??null,streams,info,
      conditional:state.protectedServices.has(state.transportId+'/'+id)||!!info?.conditional||
        !!map&&(map.conditional||streams.some(stream=>stream.conditional||stream.scrambledPackets>0))};
  }).sort((a,b)=>a.id-b.id);
  const clocks=[...new Set(programs.map(program=>program.pcrPid))].map(pid=>channels.get(pid)?.clock)
    .filter(clock=>clock?.intervals>0).sort((a,b)=>b.packets-a.packets);
  const clock=clocks[0];
  const bitrate=clock?.ticks>0?clock.packets*tsSize*8*27000000/clock.ticks:null;
  const events=[...state.events.values()].filter(event=>event.transportId===state.transportId&&state.programs.has(event.serviceId)&&
      (state.siServices.get(event.transportId+'/'+event.serviceId)?.networkId??event.networkId)===event.networkId)
    .sort((a,b)=>(a.starts??'').localeCompare(b.starts??'')||a.serviceId-b.serviceId||a.id-b.id)
    .map(event=>({...event,...(brazil?{starts:null,broadcastStart:event.starts?.slice(0,19)??null}:{}),
      texts:event.texts.map(({brazilName,brazilSummary,extended,brazilExtended,...text})=>({
        ...text,name:brazil?brazilName??text.name:text.name,summary:brazil?brazilSummary??text.summary:text.summary,
        ...(extended?brazil?brazilExtended:extended:{})}))}));
  return {layout:sync.stride,firstSync:sync.offset,transportId:state.transportId,nitPid:state.networkPid,
    patVersion:state.version,patComplete:state.lastPart!==null&&state.parts.size===state.lastPart+1,
    patChanged:state.patChanged,pmtChanged:[...state.pmtChanged],
    bitrate,pcrIntervals:clock?.intervals??0,...stats,programs,events,eventLimit:state.eventLimit,currentTransport,
    ...(brazil?{guideTimeBasis:'broadcast'}:{}),
    pids:[...channels.values()].map(({pid,packets,payload,continuity,scrambled,corrupt,duplicates})=>
      ({pid,packets,payload,continuity,scrambled,corrupt,duplicates})).sort((a,b)=>a.pid-b.pid)};
}
