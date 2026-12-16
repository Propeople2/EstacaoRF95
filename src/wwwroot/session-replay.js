export function replayParts(index,firstSample=0){
  if(!index?.segments.length)throw new Error('Abra uma sessão com partes gravadas.');
  if(index.profileChanges)throw new Error('A sessão muda de frequência ou taxa entre as partes.');
  let next=0;
  let number=1;
  for(const part of index.segments){
    if(part.part!==number||part.firstSample!==next||!Number.isSafeInteger(part.pairs)||part.pairs<1)
      throw new Error('Faltam partes ou há sobreposição na sessão. Confira o manifesto.');
    next+=part.pairs;
    number++;
  }
  if(!Number.isSafeInteger(firstSample)||firstSample<0||firstSample>=next)
    throw new Error('Escolha um ponto dentro do I/Q gravado.');
  if(firstSample===0)return index.segments;
  const first=index.segments.findIndex(part=>part.firstSample+part.pairs>firstSample);
  const parts=index.segments.slice(first);
  const part=parts[0],skip=firstSample-part.firstSample;
  if(skip)parts[0]={...part,firstSample,pairs:part.pairs-skip,fileByteOffset:skip*2,fileBytes:part.pairs*2};
  return parts;
}

export async function* replayIq(parts,open,blockBytes,signal){
  const block=new Int8Array(blockBytes);
  let used=0;
  for(const part of parts){
    signal.throwIfAborted();
    const response=await open(part,signal);
    const expected=part.pairs*2;
    const length=response.headers.get('Content-Length');
    if(part.fileByteOffset&&(response.status!==206||response.headers.get('Content-Range')!==
        'bytes '+part.fileByteOffset+'-'+(part.fileBytes-1)+'/'+part.fileBytes)){
      await response.body?.cancel().catch(()=>{});
      throw new Error('O servidor não retornou o intervalo I/Q solicitado na parte '+part.part+'.');
    }
    if(!response.body||(length!==null&&Number(length)!==expected)){
      await response.body?.cancel().catch(()=>{});
      throw new Error('Tamanho I/Q divergente na parte '+part.part+'.');
    }
    const reader=response.body.getReader();
    let bytes=0,done=false;
    try{
      while(!done){
        signal.throwIfAborted();
        const read=await reader.read();
        done=read.done;
        if(done)break;
        bytes+=read.value.length;
        if(bytes>expected)break;
        for(let offset=0;offset<read.value.length;){
          const count=Math.min(block.length-used,read.value.length-offset);
          block.set(read.value.subarray(offset,offset+count),used);
          used+=count;offset+=count;
          if(used===block.length){
            yield block;
            used=0;
          }
        }
      }
    }finally{
      if(!done)await reader.cancel().catch(()=>{});
      reader.releaseLock();
    }
    if(bytes!==expected)throw new Error('Tamanho I/Q divergente na parte '+part.part+'.');
  }
  if(used)yield block.subarray(0,used);
}
