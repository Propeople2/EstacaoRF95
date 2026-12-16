const maxPairs=131072;
const name=value=>typeof value==='string'&&/^[A-Za-z0-9_][A-Za-z0-9_.:/-]{0,63}$/.test(value);
const numberIn=(value,min,max)=>Number.isFinite(value)&&value>=min&&value<=max;
const shapeIs=(actual,expected)=>Array.isArray(actual)&&actual.length===expected.length&&
  expected.every((value,i)=>actual[i]===value);
const numericPair=(value,min,max)=>Array.isArray(value)&&value.length===2&&
  [0,1].every(i=>numberIn(value[i],min,max));

function validateManifest(manifest){
  const {input,output}=manifest??{};
  if(manifest?.schema!=='rf95-iq-inference/1'||!name(manifest.id)||!name(manifest.version)||
     !name(input?.name)||!['NCT','NTC'].includes(input.layout)||input.dataType!=='float32'||
     input.selection!=='center'||!Number.isInteger(input.pairs)||!numberIn(input.pairs,16,maxPairs)||
     !Number.isInteger(input.sampleRateHz)||!numberIn(input.sampleRateHz,24000,20e6)||
     !numericPair(input.normalization?.offset,-128,127)||!numericPair(input.normalization?.divisor,1,65536)||
     !name(output?.name)||!['logits','probabilities'].includes(output.kind)||
     !Array.isArray(output.labels)||!numberIn(output.labels.length,2,128)||
     !numberIn(output.minConfidence,0,1)||!numberIn(output.minMargin,0,1))
    throw Error('Manifesto de inferência I/Q incompatível.');
  const {labels,shape}=output;
  if(!Array.from(labels).every(label=>typeof label==='string'&&label.length<=48&&label.trim()===label&&
     label.length>0&&!/[\u0000-\u001F\u007F]/.test(label))||new Set(labels).size!==labels.length||
     !(shapeIs(shape,[labels.length])||shapeIs(shape,[1,labels.length])))
    throw Error('Manifesto incompatível: revise as classes e a forma da saída.');
  return {input,output};
}

export async function inferReplaySelection(provider,selection){
  if(!provider)throw Error('Modelo avançado indisponível: nenhum modelo foi integrado ao portátil.');
  const {manifest,infer}=provider;
  const {input,output}=validateManifest(manifest);
  if(typeof infer!=='function')throw Error('Motor local do modelo avançado indisponível.');
  const {iq,rate}=selection;
  if(rate!==input.sampleRateHz)
    throw Error('Taxa do canal '+rate+' S/s incompatível. O manifesto exige '+input.sampleRateHz+' S/s.');
  if(!(iq instanceof Int8Array)||iq.length%2!==0||iq.length<2*input.pairs)
    throw Error('O canal filtrado precisa de pelo menos '+input.pairs+' pares I/Q válidos.');
  const {pairs,layout,normalization}=input;
  const firstPair=Math.floor((iq.length/2-pairs)/2);
  const shape=layout==='NCT'?[1,2,pairs]:[1,pairs,2];
  const description={kind:'embedded',modelId:manifest.id,version:manifest.id+'/'+manifest.version,
    rate,pairs,firstPair,
    ...(Number.isSafeInteger(selection.sourceFirstSample)?
      {firstSourceSample:selection.sourceFirstSample+firstPair,
        endSourceSampleExclusive:selection.sourceFirstSample+firstPair+pairs}:{}),
    input:{name:input.name,shape,layout,normalization},output:{name:output.name,shape:output.shape,
      kind:output.kind,minConfidence:output.minConfidence,minMargin:output.minMargin}};
  const restriction=provider.assess?.(iq.subarray(2*firstPair,2*(firstPair+pairs)),selection);
  if(restriction)return {...description,family:'Desconhecido',reason:restriction,hypotheses:[]};
  const data=new Float32Array(2*pairs);
  for(let i=0;i<pairs;i++)for(let axis=0;axis<2;axis++){
    const index=layout==='NCT'?axis*pairs+i:2*i+axis;
    data[index]=(iq[2*(firstPair+i)+axis]-normalization.offset[axis])/normalization.divisor[axis];
  }
  let response;
  try{response=await infer({name:input.name,shape,data,sampleRateHz:rate},output.name);}
  catch{throw Error('Falha do motor de inferência local.');}
  const values=response?.data;
  if(response?.name!==output.name||!shapeIs(response.shape,output.shape)||
     !(values instanceof Float32Array||values instanceof Float64Array)||
     values.length!==output.labels.length||!values.every(Number.isFinite))
    throw Error('Saída do modelo inválida: nome, forma ou valores incompatíveis.');
  const logits=output.kind==='logits';
  const max=logits?Math.max(...values):0;
  const scores=Array.from(values,value=>logits?Math.exp(value-max):value);
  const total=scores.reduce((sum,value)=>sum+value,0);
  if(!logits&&(scores.some(value=>!numberIn(value,0,1))||Math.abs(total-1)>.001))
    throw Error('Saída do modelo inválida: probabilidades fora do intervalo ou soma diferente de 1.');
  const ranked=scores.map((value,i)=>({family:output.labels[i],score:value/total}))
    .sort((a,b)=>b.score-a.score);
  const [first,second]=ranked;
  const accepted=first.score>=output.minConfidence&&first.score-second.score>=output.minMargin&&first.score>second.score;
  return {...description,
    family:accepted?first.family:provider.assess?'Desconhecido':'Desconhecida',
    reason:accepted?'Saída acima dos limiares do manifesto':
      'Evidência abaixo do limiar ou sem separação suficiente entre classes',
    hypotheses:ranked.slice(0,3)};
}
