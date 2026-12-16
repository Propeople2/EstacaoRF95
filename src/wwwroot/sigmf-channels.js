import {iqPairBytes} from './signal.js';
import {readSigmfSessionLoss,packSigmfArchive,sigmfSha512,verifySigmfHash} from './sigmf-archive.js';

const natural=n=>Number.isSafeInteger(n)&&n>=0;
export function needsChannelReader(meta){
  return (meta?.global?.['core:num_channels']??1)!==1||meta?.captures?.length>1||
    meta?.global?.['rf95chan:origin']!==undefined||meta?.captures?.some?.(c=>c?.['core:global_index']!==undefined);
}
export async function openChannels(metadata,buffer,name){
  const g=metadata?.global,channels=g?.['core:num_channels']??1,format=g?.['core:datatype'];
  const pair=iqPairBytes(format),rate=g?.['core:sample_rate'],offset=g?.['core:offset']??0;
  if(!Number.isInteger(channels)||channels<1||channels>256||!pair||format==='ci24_le'||
    !Number.isFinite(rate)||rate<=0||!natural(offset)||g['core:metadata_only']||g['core:trailing_bytes']||
    g['core:dataset']||!Array.isArray(metadata.captures)||!metadata.captures.length)
    throw Error('Metadados de canais SigMF incompatíveis.');
  const stride=pair*channels,count=buffer.byteLength/stride;
  if(!natural(count)||!count||buffer.byteLength>72_000_000||!natural(offset+count)||
     (g['rf95:sample_count']!==undefined&&g['rf95:sample_count']!==count))
    throw Error('Dados SigMF incompletos ou quantidade de amostras incompatível.');
  if(g['core:extensions']!==undefined&&!Array.isArray(g['core:extensions']))throw Error('Lista de extensões SigMF inválida.');
  const intervals=[];
  let logicalEnd=null,frequency=null,anchor=null;
  for(const [i,c] of metadata.captures.entries()){
    const start=c?.['core:sample_start'],end=i+1<metadata.captures.length?metadata.captures[i+1]?.['core:sample_start']:offset+count;
    const declared=c?.['core:global_index']!==undefined;
    const logical=declared?c['core:global_index']:logicalEnd??start;
    frequency=c?.['core:frequency']??frequency;
    if(!natural(start)||!natural(end)||start<offset||end<=start||end>offset+count||(!i&&start!==offset)||
       !natural(logical)||!natural(logical+(end-start))||(anchor&&logical<logicalEnd)||c['core:header_bytes']||
       (frequency!==null&&!Number.isFinite(frequency))||
       (c['core:datetime']!==undefined&&!Number.isFinite(Date.parse(c['core:datetime']))))
      throw Error('Intervalo, índice global, horário ou frequência incompatível.');
    const adjacent=declared&&intervals.at(-1)?.declared;
    const gap=adjacent?logical-logicalEnd:null;
    const span=declared&&anchor&&!adjacent?{
      firstBoundary:anchor.end,lastBoundary:start,missingSamples:logical-logicalEnd
    }:null;
    const interval={start,end,logical,declared,gap,span,frequency};
    intervals.push(interval);
    if(declared)anchor=interval;
    logicalEnd=logical+(end-start);
  }
  const annotations=metadata.annotations??[];
  if(!Array.isArray(annotations)||annotations.some(a=>!natural(a?.['core:sample_start'])||
     a['core:sample_start']<offset||a['core:sample_start']>=offset+count||
     (a['core:sample_count']!==undefined&&(!natural(a['core:sample_count'])||a['core:sample_start']+a['core:sample_count']>offset+count))))
    throw Error('Anotação fora do intervalo armazenado.');
  await verifySigmfHash(buffer,g['core:sha512']);
  return {metadata,sessionLoss:readSigmfSessionLoss(g),bytes:new Uint8Array(buffer),name,hash:g['core:sha512']??await sigmfSha512(buffer),channels,pair,count,intervals,rate};
}
export function lossReport(input){
  // Only successive hardware anchors bound a measurable loss. The session
  // counter can overlap those losses and must never be added to them.
  const anchors=input.intervals.filter(i=>i.declared);
  const seconds=n=>Number.isFinite(n/input.rate)?n/input.rate:null;
  let located=0,unlocated=0;
  const gaps=[];
  for(const i of anchors){
    const missing=i.gap??i.span?.missingSamples;
    if(!missing)continue;
    if(i.span)unlocated+=missing;
    else located+=missing;
    gaps.push({firstPossibleBoundary:i.span?.firstBoundary??i.start,
      lastPossibleBoundary:i.start,localized:!i.span,missingSamplesPerChannel:missing,
      seconds:seconds(missing),acquisitionStart:i.span?null:i.logical-missing,
      acquisitionEndExclusive:i.span?null:i.logical});
  }
  const bounded=anchors.length>=2;
  return {schema:'rf95-sigmf-gaps-v1',file:input.name,dataSha512:input.hash,
    indexedLoss:{anchorCount:anchors.length,
      storedStart:bounded?anchors[0].start:null,
      storedEndExclusive:bounded?anchors.at(-1).start:null,
      locatedSamplesPerChannel:bounded?located:null,
      unlocatedSamplesPerChannel:bounded?unlocated:null,
      missingSeconds:bounded?seconds(located+unlocated):null,gaps},
    channels:input.channels,sampleRateHz:input.rate,storedSamplesPerChannel:input.count,
    sessionCounter:input.sessionLoss??null,
    intervals:input.intervals.map(({start,end,logical,declared,gap,span,frequency})=>({
      storedStart:start,storedEndExclusive:end,frequencyHz:frequency,
      acquisitionStart:declared?logical:null,missingImmediatelyBefore:gap,
      unresolvedSpan:span
    }))};
}
export function channelBytes(input,index,begin=0,length=input?.count){
  if(!input||!natural(index)||index>=input.channels)throw Error('Selecione um canal disponível.');
  const {bytes,pair,count,channels}=input;
  if(!natural(begin)||!natural(length)||!length||begin+length>count)throw Error('Intervalo de extração inválido.');
  const output=new Uint8Array(pair*length);
  for(let t=0,src=(begin*channels+index)*pair;t<output.length;t+=pair,src+=pair*channels){
    for(let b=0;b<pair;b++)output[t+b]=bytes[src+b];
  }
  return output;
}
export async function exportChannel(input,index){
  const output=channelBytes(input,index);
  const {channels,name,hash,metadata}=input;
  const global={...metadata.global,'core:num_channels':1,
    'core:extensions':[...(metadata.global['core:extensions']??[]).filter(e=>e?.name!=='rf95chan'),
      {name:'rf95chan',version:'1.0.0',optional:true}],
    'rf95chan:origin':{file:name,sha512:hash,channel_index:index,num_channels:channels,
      ...(metadata.global['rf95chan:origin']?{parent:metadata.global['rf95chan:origin']}:{})}};
  const stem='canal-'+(index+1);
  return {name:stem+'.sigmf',blob:await packSigmfArchive(stem,{...metadata,global},output)};
}
