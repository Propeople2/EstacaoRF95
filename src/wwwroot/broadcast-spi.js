// ETSI TS 102 371, clauses 5.2–5.6 and annexes D/E.
export const maxSpiBytes=1024*1024;
const day=86400000;
const utf8=new TextDecoder('utf-8',{fatal:true});
const uint=bytes=>bytes.reduce((n,b)=>n*256+b,0);

function elements(bytes){
  const result=[];
  for(let p=0;p<bytes.length;){
    if(p+2>bytes.length)throw Error('Cabeçalho SPI truncado.');
    const tag=bytes[p++];
    let length=bytes[p++];
    if(length>=254){
      const size=length-252;
      if(p+size>bytes.length)throw Error('Comprimento SPI truncado.');
      length=uint(bytes.subarray(p,p+size));p+=size;
    }
    const end=p+length;
    if(end>bytes.length)throw Error('Elemento SPI truncado.');
    result.push({tag,data:bytes.subarray(p,end)});p=end;
    if(result.length>8192)throw Error('Muitos elementos no objeto SPI.');
  }
  return result;
}
const attr=(nodes,tag)=>nodes.find(node=>node.tag===tag)?.data;
const children=(nodes,tag)=>nodes.filter(node=>node.tag===tag).map(node=>elements(node.data));

function tokenTable(bytes){
  const tokens=new Map();
  if(!bytes)return tokens;
  const allowed=[1,2,3,4,5,6,7,8,11,12,14,15,16,17,18,19];
  for(let p=0;p<bytes.length;){
    const tag=bytes[p++],length=bytes[p++];
    if(!allowed.includes(tag)||tokens.has(tag)||length===undefined||p+length>bytes.length)
      throw Error('Tabela de tokens SPI inválida.');
    const data=bytes.subarray(p,p+length);
    if(data.some(byte=>allowed.includes(byte)))throw Error('Referência aninhada na tabela de tokens SPI.');
    tokens.set(tag,data);p+=length;
  }
  return tokens;
}
function text(bytes,tokens){
  if(!bytes)return '';
  const expanded=[];
  for(const value of bytes){
    const token=tokens.get(value);
    if(token)expanded.push(...token);else expanded.push(value);
    if(expanded.length>8192)throw Error('Texto SPI excede o limite.');
  }
  const value=utf8.decode(Uint8Array.from(expanded));
  if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ue000-\uf8ff]/u.test(value))throw Error('Texto SPI contém caracteres inválidos.');
  return value.trim();
}
function name(nodes,tokens){
  for(const tag of [0x12,0x11,0x10])for(const value of children(nodes,tag)){
    const label=text(attr(value,1),tokens);
    if(label)return label;
  }
  return '';
}

export function spiTime(bytes){
  if(!bytes||bytes.length<4)throw Error('Horário SPI ausente ou truncado.');
  const word=uint(bytes.subarray(0,4)),long=!!(word&2048),hasOffset=!!(word&4096),length=long?6:4;
  if(bytes.length!==length+Number(hasOffset))throw Error('Comprimento do horário SPI inválido.');
  const mjd=(word>>>14)&131071,hour=(word>>6)&31,minute=word&63,second=long?bytes[4]>>2:0;
  const zone=hasOffset?bytes[length]:0,halfHours=zone&31;
  if(mjd>99999||hour>23||minute>59||second>59||halfHours>28)throw Error('Data ou fuso SPI inválido.');
  const ms=(mjd-40587)*day+(hour*3600+minute*60+second)*1000;
  const offsetMinutes=(zone&32?-1:1)*30*halfHours;
  const pad=n=>String(n).padStart(2,'0'),offset=Math.abs(offsetMinutes);
  const suffix=(offsetMinutes<0?'-':'+')+pad(Math.floor(offset/60))+':'+pad(offset%60);
  return {utc:new Date(ms).toISOString(),local:new Date(ms+offsetMinutes*60000).toISOString().slice(0,19)+suffix,offsetMinutes};
}

function bearer(bytes){
  if(!bytes)return null;
  const hex=(value,size)=>value.toString(16).padStart(size,'0');
  if(bytes.length===3)return 'drm:'+hex(uint(bytes),6);
  const flags=bytes[0],wide=!!(flags&16);
  if(bytes.length!==(wide?8:6)||(flags&96)!==64)throw Error('Identidade de serviço SPI inválida.');
  const sid=hex(uint(bytes.subarray(4)),wide?8:4);
  return 'dab:'+sid[0]+hex(bytes[1],2)+'.'+hex(uint(bytes.subarray(2,4)),4)+'.'+sid+'.'+hex(flags&15,1);
}
function ids(nodes,tag){return [...new Set(children(nodes,tag).map(child=>bearer(attr(child,128))).filter(Boolean))];}
function duration(bytes){
  if(bytes?.length!==2)throw Error('Duração SPI inválida.');
  return uint(bytes);
}

function programmeFields(nodes,tokens){
  const short=attr(nodes,129);
  if(short&&short.length!==3)throw Error('Identificador curto de programa SPI inválido.');
  return {shortId:short?uint(short):null,crid:text(attr(nodes,128),tokens),title:name(nodes,tokens),
    description:children(nodes,0x13).flatMap(media=>[...children(media,0x1b),...children(media,0x1a)])
      .map(item=>text(attr(item,1),tokens)).find(Boolean)??''};
}

function scheduleTime(nodes){
  const actualStart=attr(nodes,130),actualDuration=attr(nodes,131);
  return {start:spiTime(attr(nodes,128)),seconds:duration(attr(nodes,129)),
    actualStart:actualStart?spiTime(actualStart):null,
    actualSeconds:actualDuration?duration(actualDuration):null};
}

function timeAfter(base,seconds){
  const ms=Date.parse(base.utc)+seconds*1000;
  return {utc:new Date(ms).toISOString(),
    local:new Date(ms+base.offsetMinutes*60000).toISOString().slice(0,19)+base.local.slice(19),
    offsetMinutes:base.offsetMinutes};
}

export function readBroadcastSpi(bytes){
  if(!bytes.length||bytes.length>maxSpiBytes)throw Error('Objeto SPI vazio ou acima de 1 MiB.');
  const root=elements(bytes);
  if(root.length!==1||![2,3].includes(root[0].tag))throw Error('Objeto binário SI ou PI conforme ETSI TS 102 371 esperado.');
  const nodes=elements(root[0].data),tokens=tokenTable(attr(nodes,4)),language=text(attr(nodes,6),tokens);
  if(root[0].tag===3){
    const services=[];
    for(const source of [nodes,...children(nodes,0x26)])for(const service of children(source,0x28)){
      const label=name(service,tokens),ensemble=source===nodes?'':name(source,tokens);
      for(const id of ids(service,0x29))services.push({id,name:label,ensemble});
    }
    return {type:'SI',language,services,programmes:[]};
  }
  const programmes=[],events=[];
  let unresolvedEvents=0;
  const add=(list,entry)=>{
    if(programmes.length+events.length>=10000)throw Error('Grade SPI excede 10.000 programas e quadros.');
    list.push(entry);
  };
  for(const schedule of children(nodes,0x21)){
    const scope=children(schedule,0x24),defaults=[...new Set(scope.flatMap(s=>ids(s,0x25)))];
    for(const programme of children(schedule,0x1c)){
      const parent=programmeFields(programme,tokens),occurrences=[];
      for(const location of children(programme,0x19)){
        const carriers=ids(location,0x2d);
        for(const value of children(location,0x2c)){
          const timing=scheduleTime(value);
          for(const serviceId of carriers.length?carriers:defaults.length?defaults:[null]){
            const occurrence={serviceId,...parent,...timing};
            add(programmes,occurrence);
            occurrences.push(occurrence);
          }
        }
      }
      for(const event of children(programme,0x2e)){
        const fields=programmeFields(event,tokens);
        for(const location of children(event,0x19)){
          const carriers=ids(location,0x2d);
          const inherited=[...new Set(occurrences.map(item=>item.serviceId))];
          const services=carriers.length?carriers:inherited.length?inherited:defaults.length?defaults:[null];
          for(const value of children(location,0x2c)){
            const timing=scheduleTime(value);
            for(const serviceId of services)add(events,{serviceId,...fields,...timing,parentTitle:parent.title,
              parentShortId:parent.shortId,parentCrid:parent.crid,relativeSeconds:null});
          }
          for(const value of children(location,0x2f)){
            const offset=duration(attr(value,128)),seconds=duration(attr(value,129));
            const actualOffset=attr(value,130),actualDuration=attr(value,131);
            const actualSeconds=actualDuration?duration(actualDuration):null;
            const actualOffsetSeconds=actualOffset?duration(actualOffset):null;
            const anchors=occurrences.filter(item=>!carriers.length||carriers.includes(item.serviceId));
            if(!anchors.length)unresolvedEvents++;
            for(const anchor of anchors)add(events,{serviceId:anchor.serviceId,...fields,
              start:timeAfter(anchor.start,offset),seconds,
              actualStart:actualOffsetSeconds===null?null:timeAfter(anchor.actualStart??anchor.start,actualOffsetSeconds),
              actualSeconds,parentTitle:parent.title,parentShortId:parent.shortId,parentCrid:parent.crid,
              parentStartUtc:anchor.start.utc,relativeSeconds:offset});
          }
        }
      }
    }
  }
  return {type:'PI',language,services:[],programmes,events,unresolvedEvents};
}
