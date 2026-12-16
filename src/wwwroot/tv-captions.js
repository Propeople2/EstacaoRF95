const maxPes=6+65535;
const maxCaptionGroup=256*1024;
const latin=new TextDecoder('iso-8859-15');
const uint16=(b,i)=>(b[i]<<8)|b[i+1];
const uint24=(b,i)=>b[i]*65536+uint16(b,i+1);

export function captionTracks(result,program){
  if(!result?.patComplete||result.patChanged||result.resync||!program||program.conditional||
    program.version===null||result.pmtChanged?.includes(program.id))return [];
  return program.streams.filter(s=>s.captionComponent&&
    result.pids.some(p=>p.pid===s.pid&&p.payload>0&&!p.scrambled));
}

function crc16(bytes){
  let crc=0;
  for(const byte of bytes){
    crc^=byte<<8;
    for(let bit=0;bit<8;bit++)crc=((crc<<1)^(crc&0x8000?0x1021:0))&0xffff;
  }
  return crc;
}

function pts(pes){
  const b=pes.subarray(9,14);
  if(!(pes[7]&128)||pes[8]<5||b.length<5||
    ![0x20,0x30].includes(b[0]&0xf0)||!(b[0]&b[2]&b[4]&1))return null;
  return (b[0]&14)*2**29+b[1]*2**22+(b[2]&254)*2**14+b[3]*128+(b[4]>>1);
}

// Plain-text extraction for the Latin initial G0/G2 and a small set of
// display controls. Other designations and unknown glyphs are left to a renderer.
function latinStatement(bytes){
  let text='';
  for(let i=0;i<bytes.length;i++){
    const code=bytes[i];
    if(code>=0x20&&code<=0x7e)text+=String.fromCharCode(code);
    else if(code>=0xa1&&code<=0xfe)text+=code===0xad?'ÿ':latin.decode(bytes.subarray(i,i+1));
    else if(code===13)text+='\n';
    else if(code===0x1d&&bytes[i+1]===0x21){text+='♪';i++;}
    else if(code===0x1c){
      if(i+2>=bytes.length||bytes[i+1]<0x40||bytes[i+2]<0x40||
        bytes[i+1]>0x7f||bytes[i+2]>0x7f)return null;
      i+=2;
    }else if(code===0x9b){
      let next=i+1;
      while(bytes[next]>=0x30&&bytes[next]<=0x3f)next++;
      if(bytes[next++]!==0x20||![0x53,0x56,0x57,0x58,0x59,0x5f,0x6e].includes(bytes[next]))return null;
      i=next;
    }else if(code===0x90){
      const parameter=bytes[++i];
      if(parameter===0x20){
        if(!(bytes[++i]>=0x40&&bytes[i]<=0x4f))return null;
      }else if(!(parameter>=0x40&&parameter<=0x7f))return null;
    }else if(code!==0x0c&&(code<0x80||code>0x8a))return null;
  }
  return text.trim();
}

function statement(group){
  if(group.length<4||group[0]>>6!==0||4+uint24(group,1)!==group.length)return null;
  const lines=[];
  for(let at=4;at<group.length;){
    if(at+5>group.length||group[at]!==0x1f||group[at+1]!==0x20)return null;
    const end=at+5+uint24(group,at+2);
    if(end>group.length)return null;
    const text=latinStatement(group.subarray(at+5,end));
    if(text===null)return null;
    if(text)lines.push(text);
    at=end;
  }
  return lines.join('\n');
}

function captionLanguages(bytes){
  const mode=bytes[0]>>6;
  if(mode===3)return null;
  let at=mode===2?6:1;
  const count=bytes[at++];
  if(count===undefined||count>8)return null;
  const languages=new Map();
  for(let index=0;index<count;index++){
    const descriptor=bytes[at++],displayMode=descriptor&15,slot=(descriptor>>5)+1;
    if(displayMode>=12&&displayMode<=14)at++;
    if(at+4>bytes.length||languages.has(slot))return null;
    const code=String.fromCharCode(...bytes.subarray(at,at+3)),format=bytes[at+3];
    if(!/^[a-z]{3}$/.test(code))return null;
    languages.set(slot,{slot,code,coding:(format>>2)&3});
    at+=4;
  }
  return at+3<=bytes.length&&at+3+uint24(bytes,at)===bytes.length?languages:null;
}

function discardGroups(result,pending){
  result.incompleteGroups+=pending.size;
  pending.clear();
}

function captionGroup(raw,time,result,pending){
  const id=raw[0]>>2,kind=id&31,link=raw[1],last=raw[2];
  if(crc16(raw)!==0){
    result.invalidCrc++;
    discardGroups(result,pending);
    return null;
  }
  if(kind>8){result.unsupported++;return null;}
  if(link===0&&pending.delete(id))result.incompleteGroups++;
  if(link===0&&last===0)return {kind,bank:id>>5,time,bytes:raw.subarray(5,-2)};
  const payload=raw.subarray(5,-2);
  if(link===0){
    pending.set(id,{version:raw[0]&3,last,next:1,time,size:payload.length,parts:[payload.slice()]});
    return null;
  }
  const flow=pending.get(id);
  if(!flow||flow.version!==(raw[0]&3)||flow.last!==last||flow.next!==link||link>last||
    flow.size+payload.length>maxCaptionGroup||(flow.time!==null&&time!==null&&flow.time!==time)){
    pending.delete(id);
    result.incompleteGroups++;
    return null;
  }
  flow.parts.push(payload.slice());
  flow.size+=payload.length;
  flow.next++;
  if(link<last)return null;
  pending.delete(id);
  const combined=new Uint8Array(flow.size);
  let offset=0;
  for(const part of flow.parts){combined.set(part,offset);offset+=part.length;}
  result.reassembled++;
  return {kind,bank:id>>5,time:flow.time,bytes:combined};
}

function readGroups(payload,time,result,latinProfile,pending,languageBanks){
  if(payload.length<3||payload[0]!==0x80||payload[1]!==0xff){result.unsupported++;return;}
  let at=3+(payload[2]&15);
  if(at>payload.length)return false;
  while(at<payload.length){
    if(at+7>payload.length)return false;
    const size=uint16(payload,at+3),end=at+7+size;
    if(end>payload.length)return false;
    const raw=payload.subarray(at,end),previousCrc=result.invalidCrc;
    const group=captionGroup(raw,time,result,pending);
    if(result.invalidCrc!==previousCrc)languageBanks.clear();
    else if(!group&&(raw[0]>>2&31)===0)languageBanks.delete(raw[0]>>7);
    if(group?.kind===0){
      result.management++;
      const languages=captionLanguages(group.bytes);
      if(languages===null){result.invalidManagement++;languageBanks.delete(group.bank);}
      else {
        languageBanks.clear();
        languageBanks.set(group.bank,languages);
        for(const {slot,code} of languages.values()){
          if(result.languages.length<64&&!result.languages.some(item=>item.slot===slot&&item.code===code))
            result.languages.push({slot,code});
        }
      }
    }
    else if(group&&latinProfile){
      const announced=languageBanks.get(group.bank)?.get(group.kind),language=announced?.code??null;
      const text=announced?.coding?null:statement(group.bytes);
      if(text===null)result.unsupported++;
      else if(text){
        const previous=result.cues.at(-1);
        if(previous?.pts90k===group.time&&previous.languageSlot===group.kind&&previous.language===language&&previous.text===text)result.repeated++;
        else result.cues.push({languageSlot:group.kind,language,pts90k:group.time,text});
      }
    }else if(group)result.unsupported++;
    at=end;
  }
  return true;
}

export function captionTimeline(result,languageSlot,language){
  // Confirm that the same PID had advancing raw timestamps before accepting
  // player events. Only captions already validated by the archive reader
  // are eligible for display.
  const selected=result.cues.filter(cue=>cue.languageSlot===languageSlot&&
    (language===undefined||(cue.language??'')===language));
  if(result.continuity||result.invalidCrc||result.truncated||
    new Set(selected.map(cue=>cue.pts90k).filter(Number.isFinite)).size<2)return null;
  const validTexts=new Set(selected.map(cue=>cue.text));
  const pending=new Map(),languageBanks=new Map(),track=[];
  const decoded={cues:[],languages:[],management:0,invalidManagement:0,unsupported:0,invalidCrc:0,
    incompleteGroups:0,reassembled:0,repeated:0};
  return {
    add(event){
      const added=[];
      if(event.pid!==result.pid||event.stream_id!==0xbd||!Number.isFinite(event.pts)||
        !(event.data instanceof Uint8Array)||event.data.length>65535||track.length>=2048)return added;
      decoded.cues=[];
      if(readGroups(event.data,Math.round(event.pts*90),decoded,true,pending,languageBanks)===false){
        pending.clear();languageBanks.clear();return added;
      }
      for(const cue of decoded.cues){
        if(cue.languageSlot!==languageSlot||!validTexts.has(cue.text)||cue.pts90k<0)continue;
        const time=cue.pts90k/90000;
        if(track.some(item=>item.time===time))continue;
        const item={time,text:cue.text};
        track.push(item);added.push(item);
      }
      return added;
    },
    get ready(){return track.length>=2;}
  };
}

export function readTvCaptions(bytes,{layout,firstSync,latinProfile},pid){
  if(![188,192,204].includes(layout)||!Number.isSafeInteger(firstSync)||firstSync<0||
    !Number.isInteger(pid)||pid<32||pid>=8191)throw Error('Faixa ou PID de legenda inválido.');
  const output={pid,pes:0,management:0,invalidCrc:0,continuity:0,truncated:0,unsupported:0,repeated:0,
    reassembled:0,incompleteGroups:0,invalidManagement:0,languages:[],cues:[],limit:false};
  const pending=new Map(),languageBanks=new Map();
  const dropGroups=()=>{discardGroups(output,pending);languageBanks.clear();};
  const buffer=new Uint8Array(maxPes);
  let used=0,expected=0,counter=null,previous=null,collecting=false;
  for(let pos=firstSync;pos+188<=bytes.length;pos+=layout){
    if(bytes[pos]!==0x47){output.continuity++;break;}
    if((((bytes[pos+1]&31)<<8)|bytes[pos+2])!==pid)continue;
    const flags=bytes[pos+3],start=Boolean(bytes[pos+1]&64),hasAdaptation=Boolean(flags&32);
    const offset=pos+4+(hasAdaptation?1+bytes[pos+4]:0),end=pos+188;
    if(flags&0xc0)throw Error('A trilha de legenda contém pacotes protegidos.');
    const discontinuity=hasAdaptation&&bytes[pos+4]>0&&Boolean(bytes[pos+5]&128);
    if((bytes[pos+1]&128)||discontinuity){if(collecting)output.continuity++;collecting=false;counter=null;dropGroups();}
    if(!(flags&16)||(bytes[pos+1]&128))continue;
    const cc=flags&15,packet=bytes.subarray(pos,end);
    if(counter===cc&&previous?.every((value,index)=>value===packet[index]))continue;
    if(counter!==null&&cc!==((counter+1)&15)){output.continuity++;collecting=false;dropGroups();}
    counter=cc;previous=packet;
    if(start){
      if(collecting){output.truncated++;dropGroups();}
      used=expected=0;
      collecting=true;
    }
    if(!collecting)continue;
    if(offset>=end){output.truncated++;collecting=false;dropGroups();continue;}
    const available=Math.min(end-offset,(expected||buffer.length)-used);
    buffer.set(bytes.subarray(offset,offset+available),used);used+=available;
    if(!expected&&used>=6){
      expected=6+uint16(buffer,4);
      if(buffer[0]||buffer[1]||buffer[2]!==1||buffer[3]!==0xbd||expected<9){
        output.unsupported++;collecting=false;dropGroups();continue;
      }
    }
    if(expected&&used>=expected){
      output.pes++;
      const pes=buffer.subarray(0,expected);
      if((pes[6]&192)!==128||9+pes[8]>expected){output.truncated++;dropGroups();}
      else if(readGroups(pes.subarray(9+pes[8]),pts(pes),output,latinProfile,pending,languageBanks)===false){
        output.truncated++;dropGroups();
      }
      collecting=false;
      if(output.cues.length>=2048){output.cues.length=2048;output.limit=true;break;}
    }
  }
  if(collecting)output.truncated++;
  dropGroups();
  return output;
}
