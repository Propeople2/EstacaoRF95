import {withSigmfArchiveMetadata} from './sigmf-archive.js';

export function recordingExportPlan(index,indexed=false,sessionLoss){
  if(!index||(indexed?index.rateChanges:index.profileChanges)||index.overlaps.length||!index.segments.length)
    throw new Error(indexed?'A sessão precisa de uma taxa única e de intervalos sem sobreposição.':
      'Escolha uma sessão com dados contíguos, uma taxa e uma frequência.');
  let end=0,stored=0,previousPart=0;
  const segments=index.segments.map((part,i)=>{
    const positionOk=indexed?Number.isSafeInteger(part.firstSample)&&part.firstSample>=end&&
      Number.isSafeInteger(part.part)&&part.part>previousPart&&Number.isFinite(part.frequency):
      part.part===i+1&&part.firstSample===end;
    if(!positionOk||!Number.isSafeInteger(part.firstSample+part.pairs)||!Number.isInteger(part.pairs)||part.pairs<1||part.pairs>16_000_000||
      !/^[a-f\d]{32}$/i.test(part.archiveId)||!(/^[a-f\d]{64}$/i.test(part.sha256))||
      typeof part.utc!=='string'||!/(?:Z|[+-]\d{2}:\d{2})$/i.test(part.utc)||!Number.isFinite(Date.parse(part.utc)))
      throw new Error('A sessão tem partes faltantes ou metadados sem SHA-256 e UTC válidos.');
    const storedStart=stored;
    end=part.firstSample+part.pairs;
    stored+=part.pairs;
    previousPart=part.part;
    return {...part,storedStart,sha256:part.sha256.toLowerCase()};
  });
  if(stored!==index.storedPairs||(index.targetPairs!==null&&end>index.targetPairs))
    throw new Error('O tamanho da sessão não corresponde ao índice de partes.');
  const partial=index.targetPairs!==null&&end<index.targetPairs;
  const metadata=withSigmfArchiveMetadata({
    global:{'core:datatype':'ci8','core:sample_rate':index.rate,'core:version':'1.2.6',
      'core:description':'Sessão '+index.id+(indexed?' · índices da aquisição preservados · '+stored+' pares armazenados'+
        (index.targetPairs!=null?' de '+index.targetPairs+' previstos':''):
        partial?' · prefixo preservado':' · partes contíguas no arquivo')+' · UTC estimado pelo PC'+
        (sessionLoss?' · estouros do firmware na sessão: '+sessionLoss.overruns+
          (sessionLoss.overruns?' · posição desconhecida':''):' · contador de estouros indisponível'),
      'core:recorder':'Estação RF 95'},
    captures:indexed?segments.map(part=>({'core:sample_start':part.storedStart,'core:global_index':part.firstSample,
      'core:frequency':part.frequency,'core:datetime':part.utc})):
      [{'core:sample_start':0,'core:frequency':index.frequency,'core:datetime':segments[0].utc}],
    annotations:segments.map(part=>({'core:sample_start':part.storedStart,'core:sample_count':part.pairs,
      'core:label':'Parte '+part.part,'core:description':'UTC estimado '+part.utc}))
  },{source:index.source,sampleCount:stored,sessionLoss});
  return {segments,partial,bytes:stored*2,metadata};
}

export async function writeRecordingExport(plan,{read,write,signal,progress}){
  let written=0;
  for(const [index,part] of plan.segments.entries()){
    signal.throwIfAborted();
    const data=await read(part,signal);
    if(data.byteLength!==part.pairs*2)throw new Error('Parte '+part.part+' com tamanho diferente do índice.');
    const hash=await crypto.subtle.digest('SHA-256',data);
    const actual=Array.from(new Uint8Array(hash),value=>value.toString(16).padStart(2,'0')).join('');
    if(actual!==part.sha256)throw new Error('A parte '+part.part+' diverge do SHA-256 arquivado.');
    signal.throwIfAborted();
    await write(data);
    written+=data.byteLength;
    progress(written,index+1);
  }
  signal.throwIfAborted();
  return written;
}
