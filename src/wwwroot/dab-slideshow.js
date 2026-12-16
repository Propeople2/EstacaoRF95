// ETSI EN 300 401, EN 301 234, TS 102 563, TS 101 499.
import {dabPacketFecBlocks} from './dab-packet-fec.js';
const padWidths=[4,6,8,12,16,24,32,48];
const limit=51200;
const u16=(bytes,start)=>(bytes[start]<<8)|bytes[start+1];
const pngSignature=[137,80,78,71,13,10,26,10];
const same=(a,b)=>a.length===b.length&&a.every((byte,i)=>byte===b[i]);

function crcValid(bytes){
  if(bytes.length<2)return false;
  let crc=0xffff;
  for(const octet of bytes.subarray(0,-2)){
    crc^=octet<<8;
    for(let bit=0;bit<8;bit++)crc=((crc<<1)^(crc&0x8000?0x1021:0))&0xffff;
  }
  return (crc^0xffff)===u16(bytes,bytes.length-2);
}

export function readMotGroup(bytes,types=[3,4]){
  if(bytes.length<12||(bytes[0]&0x70)!==0x70||!crcValid(bytes))return null;
  const type=bytes[0]&15,session=bytes[0]&128?4:2;
  if(!types.includes(type)||bytes.length<session+9)return null;
  const access=bytes[session+2],accessLength=access&15;
  const first=session+3+accessLength,end=bytes.length-2;
  if(!(access&16)||accessLength<2||first+2>=end)return null;
  const segment=u16(bytes,session);
  if((u16(bytes,first)&0x1fff)!==end-first-2)return null;
  return {type,id:u16(bytes,session+3),index:segment&32767,last:!!(segment&32768),bytes:bytes.subarray(first+2,end)};
}

function aacPad(unit,previous){
  // The first AAC element starts on a byte boundary. ID, tag and the
  // alignment flag occupy exactly one byte, even when that flag is zero.
  if(unit.length<4||unit[0]>>5!==4)return null;
  const offset=unit[1]===255?3:2;
  const end=offset+unit[1]+(offset===3?unit[2]:0);
  if(end>unit.length||end<offset+3)return null;
  return padBlock(unit[end-2],unit[end-1],unit.subarray(offset,end-2),previous,true);
}

function padBlock(fpad0,fpad1,data,previous,exact){
  const format=fpad0>>4;
  if(format!==1&&format!==2)return null;
  const bytes=Uint8Array.from(data.subarray(-196)).reverse();
  const hasCi=!!(fpad1&2);
  const fields=[];
  let cursor=0;
  if(hasCi){
    for(let i=0;i<(format===1?1:4);i++){
      if(cursor>=bytes.length)return null;
      const indicator=bytes[cursor++],type=indicator&31;
      if(!type)break;
      fields.push({type,length:format===1?3:padWidths[indicator>>5]});
    }
  }else if(previous)fields.push(previous);
  const used=fields.reduce((sum,field)=>sum+field.length,cursor);
  if(!fields.length||used>bytes.length||(exact&&used!==data.length))return null;
  return {hasCi,fields:fields.map(({type,length})=>{
    const field={type,bytes:bytes.subarray(cursor,cursor+length)};
    cursor+=length;
    return field;
  }),lastType:fields.at(-1).type,length:used};
}

const mpeg1Rates=[0,32,48,56,64,80,96,112,128,160,192,224,256,320,384];
const mpeg2Rates=[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];

function mp2SideInfo(frame,lowRate,scfWords,channels,mode){
  // TS 103 466 tables 4–6 and annex B.2. The CRC covers MPEG side information,
  // while each MOT group has its own independent CRC and length checks.
  const widths=lowRate?[4,4,7,3,19,2]:scfWords===4?[11,4,12,3,4,2]:[2,4,6,3];
  const joint=mode===1?4*(1+(frame[3]>>4&3)):Infinity;
  const allocated=[];
  let bit=48,crc=0xffff;
  const fold=(start,end)=>{
    let value=0;
    for(let i=start;i<end;i++){
      const digit=(frame[i>>3]>>(7-i%8))&1;
      const feedback=(crc>>15)^digit;
      crc=((crc<<1)^(feedback?0x8005:0))&0xffff;
      value=(value<<1)|digit;
    }
    return value;
  };
  fold(16,32);
  for(let i=0,band=0;i<widths.length;i+=2){
    const width=widths[i+1];
    for(let n=0;n<widths[i];n++,band++){
      const coded=band<joint?channels:1;
      for(let channel=0;channel<coded;channel++,bit+=width){
        if(fold(bit,bit+width))allocated.push(band<joint?1:channels);
      }
    }
  }
  const end=bit+2*allocated.reduce((sum,n)=>sum+n,0);
  if(end>(frame.length-2-scfWords)*8)return 0;
  fold(bit,end);
  return crc===u16(frame,4)?Math.ceil(end/8):0;
}

export function readDabMp2Slides(bytes,cifSize,appType=12){
  return readPadSlides(handlers=>readDabMp2PadGroups(bytes,cifSize,appType,handlers));
}

export function readDabMp2PadGroups(bytes,cifSize,appType,handlers){
  if(!Number.isInteger(cifSize)||cifSize<24||bytes.length%cifSize)throw Error('Subquadros MPEG Layer II incompatíveis.');
  let valid=0;
  function* frames(){
    for(let start=0;start<bytes.length;){
      const kind=bytes[start+1],lowRate=kind===0xf4;
      const rate=(lowRate?mpeg2Rates:mpeg1Rates)[bytes[start+2]>>4];
      const mode=bytes[start+3]>>6,channels=mode===3?1:2;
      const length=cifSize*(lowRate?2:1);
      const scfWords=lowRate||rate/channels>=56?4:2;
      const aligned=bytes[start]===255&&(kind===0xfc||lowRate)&&(bytes[start+2]&14)===4&&rate*3===cifSize;
      const frame=bytes.subarray(start,start+length);
      const sideEnd=aligned&&frame.length===length?mp2SideInfo(frame,lowRate,scfWords,channels,mode):0;
      if(!sideEnd){
        yield {lost:true};
        start+=cifSize;
        continue;
      }
      valid++;
      start+=length;
      yield {seconds:start/cifSize*.024,read:previous=>padBlock(frame.at(-2),frame.at(-1),
        frame.subarray(sideEnd,frame.length-2-scfWords),previous,false)};
    }
  }
  readPadGroups(frames(),appType,handlers);
  if(!valid)throw Error('Nenhum quadro MPEG Layer II com CRC válido no trecho.');
}

function header(entry){
  if(entry.length<7)return null;
  const size=entry[0]*2**20+entry[1]*4096+entry[2]*16+(entry[3]>>4);
  const headerSize=(entry[3]&15)*512+entry[4]*2+(entry[5]>>7);
  const subtype=((entry[5]&1)<<8)|entry[6];
  if(headerSize!==entry.length||size<12||size>limit||(entry[5]>>1&63)!==2||![1,3].includes(subtype))return null;
  let name='',trigger='unspecified';
  for(let i=7;i<entry.length;){
    const parameter=entry[i++],pli=parameter>>6,id=parameter&63;
    let length=[0,1,4,0][pli];
    if(pli===3){
      if(i>=entry.length)return null;
      const code=entry[i++];
      if(code&128&&i>=entry.length)return null;
      length=code&128?(code&127)*256+entry[i++]:code;
    }
    if(i+length>entry.length)return null;
    if(id===12&&length>1&&length<=129){
      const text=entry.subarray(i+1,i+length),encoding=entry[i]>>4;
      if(encoding===15)name=new TextDecoder().decode(text);
      else if(text.every(byte=>byte>=32&&byte<=126))name=String.fromCharCode(...text);
      name=name.replace(/[\x00-\x1f\x7f]/g,'').trim();
    }
    if(id===5&&length>=4)trigger=entry[i]&128?'scheduled':'now';
    i+=length;
  }
  return {size,mime:subtype===3?'image/png':'image/jpeg',name,trigger};
}

function combine(segments){
  if(segments.last===null||segments.parts.size!==segments.last+1)return null;
  const bytes=new Uint8Array(segments.total);
  let cursor=0;
  for(let i=0;i<=segments.last;i++){
    const part=segments.parts.get(i);
    if(!part)return null;
    bytes.set(part,cursor);
    cursor+=part.length;
  }
  return bytes;
}

function imageDimensions(bytes,mime){
  if(mime==='image/png'){
    if(bytes.length<45||!pngSignature.every((byte,i)=>bytes[i]===byte)||
      !same(bytes.subarray(8,16),[0,0,0,13,73,72,68,82])||
      !same(bytes.subarray(-12,-4),[0,0,0,0,73,69,78,68]))return null;
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    return {width:view.getUint32(16),height:view.getUint32(20)};
  }
  if(u16(bytes,0)!==0xffd8||u16(bytes,bytes.length-2)!==0xffd9)return null;
  for(let i=2;i+4<bytes.length;){
    if(bytes[i++]!==255)return null;
    while(bytes[i]===255)i++;
    const marker=bytes[i++],length=u16(bytes,i);
    if(length<2||i+length>bytes.length||marker===0xda)return null;
    if([0xc0,0xc1,0xc2].includes(marker)&&length>=8)
      return {height:u16(bytes,i+3),width:u16(bytes,i+5)};
    i+=length;
  }
  return null;
}

export function readDabSlides(plus,appType=12){
  return readPadSlides(handlers=>readDabPlusPadGroups(plus,appType,handlers));
}

export function readDabPlusPadGroups(plus,appType,handlers){
  function* frames(){
    const secondsPerUnit=plus.samplesPerUnit/plus.rate;
    for(const [index,unit] of plus.units.entries())yield {
      seconds:(plus.leading??0)*.024+(index+1)*secondsPerUnit,read:previous=>aacPad(unit,previous)};
  }
  readPadGroups(frames(),appType,handlers);
}

function motCollector(){
  const objects=new Map(),slides=[];
  let rejected=0,incomplete=0;
  const accept=(bytes,seconds)=>{
    const part=readMotGroup(bytes);
    if(!part||part.index>1023){rejected++;return;}
    if(!objects.has(part.id)){
      if(objects.size>=24){
        const oldest=objects.keys().next().value;
        if(!objects.get(oldest).delivered)incomplete++;
        objects.delete(oldest);
      }
      const empty=()=>({last:null,total:0,parts:new Map()});
      objects.set(part.id,{head:empty(),body:empty(),delivered:false});
    }
    const object=objects.get(part.id);
    const series=part.type===3?object.head:object.body;
    const old=series.parts.get(part.index);
    if((old&&!same(old,part.bytes))||(part.last&&series.last!==null&&series.last!==part.index)||
      (series.last!==null&&part.index>series.last)||(!old&&series.total+part.bytes.length>(part.type===3?8191:limit))){
      // Ambiguous generations must never join. Quarantine this TransportId for this capture.
      object.conflict=true;
      rejected++;
      return;
    }
    if(object.conflict||object.delivered)return;
    if(!old){
      series.parts.set(part.index,part.bytes);
      series.total+=part.bytes.length;
    }
    if(part.last)series.last=part.index;
    const core=combine(object.head),body=combine(object.body);
    if(!core||!body)return;
    const info=header(core);
    const dimensions=info&&imageDimensions(body,info.mime);
    if(!info||info.size!==body.length||!dimensions||dimensions.width<1||dimensions.height<1||
      dimensions.width>2048||dimensions.height>2048){
      rejected++;
      object.conflict=true;
      return;
    }
    object.delivered=true;
    if(slides.length<48)slides.push({...info,...dimensions,transportId:part.id,seconds,bytes:body});
  };
  function finish(){
    for(const object of objects.values())if(!object.delivered&&!object.conflict)incomplete++;
    return {slides,rejected,incomplete};
  }
  function discardPending(){
    for(const [id,object] of objects)if(!object.delivered){
      if(!object.conflict)incomplete++;
      objects.delete(id);
    }
  }
  return {accept,finish,discardPending,reject:()=>{rejected++;},lose:()=>{incomplete++;}};
}

function* dabPackets(bytes,cifSize,start){
  for(let offset=0;offset<bytes.length;){
    const head=bytes[offset],length=24*(1+(head>>6));
    const end=(Math.floor((start+offset)/cifSize)+1)*cifSize-start;
    const packet=bytes.subarray(offset,Math.min(offset+length,end));
    const valid=packet.length===length&&crcValid(packet);
    offset=valid?offset+length:end;
    yield {packet,valid,seconds:Math.ceil((start+offset)/cifSize)*.024};
  }
}

export function readDabPacketSlides(bytes,cifSize,address,scheme){
  const mot=motCollector();
  const transport=readDabPacketGroups(bytes,cifSize,address,scheme,{
    group:mot.accept,gap:mot.discardPending,reject:mot.reject,incomplete:mot.lose
  });
  return {...mot.finish(),...transport};
}

export function readDabPacketGroups(bytes,cifSize,address,scheme,handlers,{recoverPartialFec=false}={}){
  if(scheme!==0&&scheme!==1&&scheme!==null)throw Error('Esquema FEC de pacotes DAB reservado.');
  if(!Number.isInteger(cifSize)||cifSize<24||cifSize%24||bytes.length%cifSize)
    throw Error('Limites do subcanal de pacotes DAB inválidos.');
  const fec=scheme===1?{blocks:0,corrected:0,gaps:0}:null;
  let group=null,last=-1,targetPackets=0;
  function lose(){if(group)handlers.incomplete();group=null;last=-1;}
  function* packets(){
    if(!fec){yield* dabPackets(bytes,cifSize,0);return;}
    for(const block of dabPacketFecBlocks(bytes)){
      if(block.unframed){
        fec.gaps++;
        yield {gap:true};
        if(recoverPartialFec){
          for(const item of dabPackets(block.unframed,cifSize,block.start))
            yield item.valid?{...item,unframed:true}:{gap:true};
          yield {gap:true};
        }
        continue;
      }
      if(block.lost){
        // A failed RS frame can still contain independently CRC-valid packets.
        // Recovery uses original bytes and resets group assembly at each bad packet.
        const original=block.original?[...dabPackets(block.original,cifSize,block.start)]:[];
        const validCount=original.filter(item=>item.valid).length;
        if(validCount&&validCount===original.length){
          fec.crcOnly=(fec.crcOnly??0)+1;
          yield* original;
        }else{
          fec.gaps++;
          if(validCount&&recoverPartialFec){
            fec.crcPartial=(fec.crcPartial??0)+1;
            for(const item of original)yield item.valid?item:{gap:true};
          }else yield {gap:true};
        }
        continue;
      }
      fec.blocks++;fec.corrected+=block.corrected;
      yield* dabPackets(block.bytes,cifSize,block.start);
    }
  }
  for(const {packet,valid,seconds,gap,unframed} of packets()){
    if(gap){lose();handlers.gap();continue;}
    const head=packet[0],matches=((head&3)<<8|packet[1])===address;
    if(!valid){if(matches)handlers.reject();lose();continue;}
    if(!matches)continue;
    targetPackets++;
    if(unframed)fec.crcOutsideFrames=(fec.crcOutsideFrames??0)+1;
    const useful=packet[2]&127,flags=head>>2&3,index=head>>4&3;
    if(packet[2]&128||useful===0||useful>packet.length-5){handlers.reject();lose();continue;}
    if(flags&2){lose();group={chunks:[],size:0};}
    else if(!group||index!==((last+1)&3)){lose();continue;}
    last=index;
    if(group.size+useful>16396){handlers.reject();lose();continue;}
    group.chunks.push(packet.subarray(3,3+useful));group.size+=useful;
    if(flags&1){
      const data=new Uint8Array(group.size);
      let cursor=0;
      for(const chunk of group.chunks){data.set(chunk,cursor);cursor+=chunk.length;}
      handlers.group(data,seconds);
      group=null;
    }
  }
  lose();
  return {targetPackets,fec};
}

function readPadSlides(readTransport){
  const mot=motCollector();
  readTransport({group:mot.accept,reject:mot.reject,incomplete:mot.lose,minSize:12});
  return mot.finish();
}

function readPadGroups(frames,appType,{group:accept,reject,incomplete,gap,minSize=4,maxSize=16383}){
  if(appType===null)throw Error('Sinalização Slideshow em X-PAD incompatível ou com acesso condicional.');
  const continuation=appType+1;
  let previous=null,group=null,lengthIndicator=[],nextLength=0;
  for(const frame of frames){
    if(frame.lost){
      if(group)incomplete();
      gap?.();
      group=null;previous=null;nextLength=0;lengthIndicator=[];
      continue;
    }
    const pad=frame.read(previous);
    if(!pad){previous=null;continue;}
    previous={type:pad.lastType===appType?continuation:pad.lastType,length:pad.length};
    for(const field of pad.fields){
      if(field.type===1){
        if(pad.hasCi)lengthIndicator=[];
        lengthIndicator.push(...field.bytes.subarray(0,4-lengthIndicator.length));
        if(lengthIndicator.length>=4){
          const indicator=Uint8Array.from(lengthIndicator);
          nextLength=!(indicator[0]&192)&&crcValid(indicator)?u16(indicator,0):0;
          if(!nextLength)reject();
          lengthIndicator=[];
        }
        continue;
      }
      if(field.type===appType){
        if(group)incomplete();
        group=nextLength>=minSize&&nextLength<=maxSize?{data:new Uint8Array(nextLength),used:0}:null;
        if(nextLength>maxSize)reject();
      }
      nextLength=0;
      if(!group||(field.type!==appType&&field.type!==continuation))continue;
      const fragment=field.bytes.subarray(0,group.data.length-group.used);
      group.data.set(fragment,group.used);
      group.used+=fragment.length;
      if(group.used===group.data.length){
        accept(group.data,frame.seconds);
        group=null;
      }
    }
  }
  if(group)incomplete();
}
