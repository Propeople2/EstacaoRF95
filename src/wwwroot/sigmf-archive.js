import {iqPairBytes} from './signal.js';
import {readSessionClipOrigin} from './recording-index.js';

const blockSize=512;
const maxData=72_000_000,maxMetadata=1_000_000;
export const maxSigmfArchive=maxData+maxMetadata+200_000;
const rf95Extension={name:'rf95',version:'1.1.0',optional:true};
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const padding=size=>(blockSize-size%blockSize)%blockSize;

export const sigmfSha512=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-512',bytes)),
  byte=>byte.toString(16).padStart(2,'0')).join('');

export async function verifySigmfHash(bytes,hash){
  if(hash===undefined)return false;
  if(typeof hash!=='string'||!/^[0-9a-f]{128}$/i.test(hash)||await sigmfSha512(bytes)!==hash.toLowerCase())
    throw new Error('SHA-512 não confere. O arquivo I/Q pode estar incompleto, alterado ou associado a outro metadado.');
  return true;
}

export function sourceSampleCenters(region,stride,start,count){
  const first=region.firstOutputSourceSample+start*stride,last=first+(count-1)*stride;
  if(!Number.isSafeInteger(stride)||stride<1||!Number.isSafeInteger(start)||start<0||
    !Number.isSafeInteger(count)||count<1||!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||
    last>=region.endSampleExclusive)throw Error('Os dados do canal excedem a região de origem SigMF.');
  return {first,last,stride};
}

export function checkSigmfLength(byteLength,{format,sampleCount,sourceRegion,rate}){
  const pairBytes=iqPairBytes(format);
  if(sourceRegion)sourceSampleCenters(sourceRegion,sourceRegion.rate/rate,0,byteLength/pairBytes);
  if(sampleCount===undefined)return;
  const expected=sampleCount*pairBytes;
  if(byteLength!==expected)throw new Error((byteLength<expected?'I/Q incompleto.':'I/Q maior que o declarado.')+
    ' O metadado espera '+expected.toLocaleString('pt-BR')+' bytes e o arquivo contém '+byteLength.toLocaleString('pt-BR')+'.');
}

function tarHeader(name,size,modified){
  const header=new Uint8Array(blockSize);
  const put=(offset,text)=>header.set(encoder.encode(text),offset);
  const octal=(value,digits)=>value.toString(8).padStart(digits-1,'0')+'\0';
  put(0,name);put(100,octal(0o644,8));put(108,octal(0,8));put(116,octal(0,8));
  put(124,octal(size,12));put(136,octal(modified,12));put(148,'        ');
  put(156,'0');put(257,'ustar\0');put(263,'00');
  put(148,header.reduce((sum,value)=>sum+value,0).toString(8).padStart(6,'0')+'\0 ');
  return header;
}

export async function packSigmfArchive(name,metadata,iq){
  if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,73}$/.test(name)||iq.byteLength<2||iq.byteLength>maxData)
    throw new Error('O pacote SigMF aceita um nome simples e até 72 MB de I/Q.');
  const modified=Math.max(0,Math.floor(Date.now()/1000));
  const global={...metadata.global,'core:sha512':await sigmfSha512(iq)};
  const meta=encoder.encode(JSON.stringify({...metadata,global},null,2)+'\n');
  return new Blob([tarHeader(name+'.sigmf-meta',meta.length,modified),meta,new Uint8Array(padding(meta.length)),
    tarHeader(name+'.sigmf-data',iq.byteLength,modified),iq,new Uint8Array(padding(iq.byteLength)),new Uint8Array(2*blockSize)],
    {type:'application/x-tar'});
}

function tarString(bytes){const end=bytes.indexOf(0);return decoder.decode(end<0?bytes:bytes.subarray(0,end));}
function tarOctal(bytes){
  const field=tarString(bytes).trim();
  if(!/^[0-7]+$/.test(field))throw new Error('O pacote tem um campo numérico TAR incompatível.');
  return Number.parseInt(field,8);
}
function readPax(bytes){
  let offset=0;
  const fields={};
  while(offset<bytes.length){
    const space=bytes.indexOf(32,offset);
    const digits=space<0?'':decoder.decode(bytes.subarray(offset,space));
    const next=offset+Number(digits);
    if(!/^\d+$/.test(digits)||next>bytes.length||next<=space+2||bytes[next-1]!==10)
      throw new Error('Cabeçalho estendido PAX inválido.');
    const record=decoder.decode(bytes.subarray(space+1,next-1));
    const equal=record.indexOf('=');
    if(equal<1)throw new Error('Campo PAX sem valor.');
    const name=record.slice(0,equal);
    if(name==='path'||name==='size')fields[name]=record.slice(equal+1);
    offset=next;
  }
  return fields;
}
function tarPath(raw){
  const path=raw.replace(/^(?:\.\/)+/,'').replace(/\/$/,'');
  if(path.length>512||/[\\:\x00-\x1f]/.test(path)||path.startsWith('/')||path.split('/').some(part=>part==='..'||part==='.'))
    throw new Error('Caminho TAR incompatível com importação local.');
  return path;
}

export async function readSigmfArchive(file){
  if(file.size<blockSize*3||file.size>maxSigmfArchive||file.size%blockSize!==0)
    throw new Error('Escolha um arquivo .sigmf TAR de até 73,2 MB.');
  const records=new Map();
  let next=0,pax={},ended=false;
  for(let member=0;member<1024&&next+blockSize<=file.size;member++){
    const header=new Uint8Array(await file.slice(next,next+blockSize).arrayBuffer());
    if(header.every(value=>value===0)){
      const trailer=new Uint8Array(await file.slice(next+blockSize,next+2*blockSize).arrayBuffer());
      ended=trailer.length===blockSize&&trailer.every(value=>value===0);
      break;
    }
    const check=header.reduce((sum,value,index)=>sum+(index>=148&&index<156?32:value),0);
    if(tarOctal(header.subarray(148,156))!==check)throw new Error('Cabeçalho TAR corrompido.');
    const type=header[156],extended=type===120||type===103;
    const prefix=tarString(header.subarray(257,263))==='ustar'?tarString(header.subarray(345,500)):'';
    const leaf=tarString(header.subarray(0,100));
    const path=tarPath((extended?null:pax.path)??(prefix?prefix+'/'+leaf:leaf));
    const from=next+blockSize;
    const declared=extended?null:pax.size;
    const size=declared===null||declared===undefined?tarOctal(header.subarray(124,136)):
      /^\d+$/.test(declared)?Number(declared):NaN;
    next=from+size+padding(size);
    if(!Number.isSafeInteger(size)||size<0||next>file.size)throw new Error('Conteúdo TAR incompleto.');
    if(extended){
      if(size>maxMetadata)throw new Error('Cabeçalho PAX acima de 1 MB.');
      const info=readPax(new Uint8Array(await file.slice(from,from+size).arrayBuffer()));
      if(type===103&&Object.keys(info).length)throw new Error('Caminho ou tamanho global PAX incompatível.');
      if(type===120)pax=info;
      continue;
    }
    pax={};
    if(type!==0&&type!==48){
      if(type===53)continue;
      throw new Error('O pacote TAR contém um tipo de entrada incompatível.');
    }
    const match=/^(.+)\.sigmf-(meta|data)$/.exec(path);
    if(!match)continue;
    const [,name,kind]=match;
    const entry=records.get(name)??{};
    if(entry[kind])throw new Error('O pacote SigMF contém um componente duplicado.');
    entry[kind]=file.slice(from,from+size);
    records.set(name,entry);
  }
  if(!ended||records.size!==1)throw new Error('Escolha um .sigmf íntegro com uma única gravação.');
  const [[name,{meta,data}]]=records;
  if(!meta||!data||meta.size>maxMetadata||data.size>maxData||data.size<2)
    throw new Error('O pacote precisa conter metadados e dados I/Q de mesmo nome dentro dos limites.');
  let metadata;
  try{metadata=JSON.parse(await meta.text());}catch{throw new Error('JSON de metadados SigMF inválido.');}
  const bytes=await data.arrayBuffer();
  const verified=await verifySigmfHash(bytes,metadata?.global?.['core:sha512']);
  return {metadata,bytes,name,verified};
}

function readSourceRegion(region, outputRate, outputCenter){
  const invalid=()=>{throw Error('Região de origem SigMF incompatível com o canal exportado.');};
  if(!region||typeof region.source!=='string'||region.source.length>160||
    !(region.archiveId==null||typeof region.archiveId==='string'&&region.archiveId.length<=160))invalid();
  const {firstSample,endSampleExclusive,firstOutputSourceSample,lowHz,highHz,centerHz,rate,blocks}=region;
  if(![firstSample,endSampleExclusive,firstOutputSourceSample,centerHz,rate].every(Number.isSafeInteger)||
    firstSample<0||firstOutputSourceSample<firstSample||firstOutputSourceSample>=endSampleExclusive||
    rate<=0||rate>20e6||![lowHz,highHz].every(Number.isFinite)||lowHz>=highHz||
    lowHz<centerHz-rate/2||highHz>centerHz+rate/2||Math.round((lowHz+highHz)/2)!==outputCenter||
    !Array.isArray(blocks)||!blocks.length||blocks.length>12)invalid();
  let sampleRate=rate,center=centerHz;
  const chain=blocks.map(({type,value})=>{
    if(!Number.isSafeInteger(value))invalid();
    if(type==='decimate'&&value>=2&&sampleRate%value===0)sampleRate/=value;
    else if(type==='center')center+=value;
    else if(type!=='lowpass'||value<=0||value>=sampleRate/2)invalid();
    return {type,value};
  });
  if(sampleRate!==outputRate||center!==outputCenter)invalid();
  return {source:region.source,archiveId:region.archiveId??null,firstSample,endSampleExclusive,
    firstOutputSourceSample,lowHz,highHz,centerHz,rate,blocks:chain};
}

// The firmware reports a whole-session counter, never a gap offset in a segment.
export function readSigmfSessionLoss(g){
  const extensions=g['core:extensions'];
  const rf95=Array.isArray(extensions)?extensions.find(e=>e?.name===rf95Extension.name):null;
  if(rf95?.version===rf95Extension.version&&g['rf95:session_loss']!==undefined)
    return readSessionLoss(g['rf95:session_loss']);
}

function readSessionLoss(value){
  const {sessionId,overruns,longestBytes,scope,positionKnown}=value??{};
  if(scope!=='session'||positionKnown!==false||typeof sessionId!=='string'||!/^[a-f0-9]{64}$/.test(sessionId)||
    !Number.isSafeInteger(overruns)||overruns<0||
    (longestBytes!==null&&(!Number.isSafeInteger(longestBytes)||longestBytes<0||
      (overruns===0)!==(longestBytes===0))))
    throw Error('Contador de perdas da sessão inválido.');
  return {scope,sessionId,overruns,longestBytes,positionKnown};
}

export function withSigmfArchiveMetadata(metadata,{note,tags,source,sampleCount,sessionClipOrigin,sourceRegion,sessionLoss}){
  return {...metadata,global:{...metadata.global,
    'core:extensions':[...(metadata.global['core:extensions']??[]).filter(item=>item.name!==rf95Extension.name),rf95Extension],
    ...(typeof note==='string'?{'rf95:note':note.slice(0,200)}:{}),
    ...(tags?.length?{'rf95:tags':tags}:{}),
    ...(typeof source==='string'&&source.trim()?{'rf95:source':source.trim().slice(0,160)}:{}),
    'rf95:sample_count':sampleCount,
    ...(sessionLoss?{'rf95:session_loss':readSessionLoss(sessionLoss)}:{}),
    ...(sourceRegion?{'rf95:source_region':sourceRegion}:{}),
    ...(sessionClipOrigin?{'rf95:session_clip_origin':sessionClipOrigin}:{}),
  }};
}

export function readSigmfMetadata(json,minRate){
  const g=json?.global,c=json?.captures?.[0];
  const rate=g?.['core:sample_rate'],frequency=c?.['core:frequency']/1e6,format=g?.['core:datatype'];
  const firstSample=g?.['core:offset']??0;
  const pairBytes=iqPairBytes(format);
  if(!pairBytes||format==='ci24_le'||!Number.isInteger(rate)||rate<minRate||rate>20e6||
    !Number.isFinite(frequency)||frequency<1||frequency>6000||!Number.isSafeInteger(firstSample)||firstSample<0||
    c['core:sample_start']!==firstSample||c['core:header_bytes']||json.captures.length!==1||g['core:metadata_only']||
    (g['core:num_channels']??1)!==1||g['core:dataset']||g['core:trailing_bytes'])
    throw new Error('Use SigMF I/Q de um canal com a captura no início dos dados e um tipo complexo do padrão.');
  const utc=Date.parse(c['core:datetime']);
  const event=Array.isArray(json.annotations)?json.annotations.find(item=>item?.['core:label']==='Disparo RF'):null;
  const triggerSample=event?.['core:sample_start']-firstSample;
  const extensions=g['core:extensions'];
  const rf95=Array.isArray(extensions)?extensions.find(e=>e?.name===rf95Extension.name):null;
  const extended=rf95?.version===rf95Extension.version;
  const support=extended||rf95?.version==='1.0.0';
  const sampleCount=extended?g['rf95:sample_count']:undefined;
  if(sampleCount!==undefined&&(!Number.isSafeInteger(sampleCount)||sampleCount<1||sampleCount>Number.MAX_SAFE_INTEGER/pairBytes))
    throw new Error('A quantidade de amostras I/Q no metadado RF95 é inválida.');
  const note=support&&typeof g['rf95:note']==='string'?g['rf95:note'].slice(0,200):null;
  const rawTags=support?g['rf95:tags']:null;
  const tags=Array.isArray(rawTags)&&rawTags.length<=12&&rawTags.every(
    tag=>typeof tag==='string'&&tag.trim().length>0&&tag.trim().length<=24&&!/[,\u0000-\u001f\u007f-\u009f]/.test(tag))?
    rawTags.map(tag=>tag.trim()):[];
  const source=extended&&typeof g['rf95:source']==='string'?g['rf95:source'].trim().slice(0,160):'';
  const sessionClipOrigin=extended&&g['rf95:session_clip_origin']!==undefined?
    readSessionClipOrigin(g['rf95:session_clip_origin'],firstSample,sampleCount):null;
  return {rate,frequency,format,firstSample,time:Number.isFinite(utc)?new Date(utc).toISOString():null,tags,
    ...(extended&&g['rf95:session_loss']!==undefined?{sessionLoss:readSigmfSessionLoss(g)}:{}),
    ...(extended&&g['rf95:source_region']!==undefined?{sourceRegion:readSourceRegion(g['rf95:source_region'],rate,c['core:frequency'])}:{}),
    ...(source?{source}:{}),...(sessionClipOrigin?{sessionClipOrigin}:{}),sampleCount,sha512:g['core:sha512'],
    note:note??(typeof g['core:description']==='string'&&g['core:description']?g['core:description'].slice(0,120):null),
    triggerSample:Number.isSafeInteger(triggerSample)&&triggerSample>=0?triggerSample:null};
}
