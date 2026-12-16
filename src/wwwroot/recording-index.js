export function recordingIndex(id,entries){
  const parts=entries.filter(item=>item.recordingSession===id).sort((a,b)=>a.segment-b.segment);
  if(!parts.length)return null;
  const rate=parts[0].rate,frequency=parts[0].frequency;
  const source=parts.every(item=>item.source===parts[0].source)?parts[0].source:null;
  const targetPairs=Number.isSafeInteger(parts[0].recordingTargetBytes)?parts[0].recordingTargetBytes/2:null;
  let previousEnd=0,storedPairs=0,profileChanges=0,rateChanges=0;
  const gaps=[],overlaps=[];
  const segments=parts.map(item=>{
    const firstSample=item.firstSample,pairs=item.bytes/2;
    if(firstSample>previousEnd)gaps.push({firstSample:previousEnd,pairs:firstSample-previousEnd});
    if(firstSample<previousEnd)overlaps.push({part:item.segment,firstSample,pairs:Math.min(previousEnd-firstSample,pairs)});
    const end=firstSample+pairs;
    previousEnd=Math.max(previousEnd,end);
    storedPairs+=pairs;
    if(item.rate!==rate||item.frequency!==frequency)profileChanges++;
    if(item.rate!==rate)rateChanges++;
    return {part:item.segment,archiveId:item.id,utc:item.time,firstSample,pairs,
      frequency:item.frequency,sha256:item.sha256??null};
  });
  if(targetPairs!==null&&previousEnd<targetPairs)gaps.push({firstSample:previousEnd,pairs:targetPairs-previousEnd});
  return {format:'estacao-rf95-recording',version:1,id,datatype:'ci8',rate,frequency,source,mode:parts[0].radio?.mode??null,targetPairs,storedPairs,
    profileChanges,rateChanges,gaps,overlaps,segments};
}

export function readSessionClipOrigin(value,firstSample,pairs){
  const guid=/^(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i;
  const safe=value=>Number.isSafeInteger(value)&&value>=0;
  if(!value||typeof value.sessionId!=='string'||!guid.test(value.sessionId)||
    !Array.isArray(value.parts)||value.parts.length<1||value.parts.length>16||!safe(firstSample)||!safe(pairs))
    throw new Error('Mapa de origem da sessão inválido.');
  let next=firstSample;
  for(const part of value.parts){
    if(!part||typeof part.archiveId!=='string'||!guid.test(part.archiveId)||part.firstSample!==next||
      !safe(part.pairs)||part.pairs<1||!safe(part.offsetInPart)||part.offsetInPart>part.firstSample||
      typeof part.partUtc!=='string'||!Number.isFinite(Date.parse(part.partUtc)))
      throw new Error('Mapa de origem da sessão inválido ou descontínuo.');
    next+=part.pairs;
    if(!safe(next))throw new Error('Índices de origem da sessão fora dos limites.');
  }
  if(next-firstSample!==pairs)throw new Error('O mapa de origem da sessão não cobre o tamanho do recorte.');
  return value;
}

export function sliceSessionClipOrigin(origin,firstSample,pairs){
  const parts=[];
  for(const part of origin.parts){
    const start=Math.max(firstSample,part.firstSample),end=Math.min(firstSample+pairs,part.firstSample+part.pairs);
    if(end>start)parts.push({...part,firstSample:start,pairs:end-start,offsetInPart:part.offsetInPart+start-part.firstSample});
  }
  return readSessionClipOrigin({sessionId:origin.sessionId,parts},firstSample,pairs);
}
