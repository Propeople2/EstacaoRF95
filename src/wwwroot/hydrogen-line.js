import {fftSize} from './observatory.js';

export const hydrogenHz=1420405752;
export const radioVelocity=frequency=>299792.458*(1-frequency/hydrogenHz);
const maximumIntegrations=512;

const power=level=>Number.isFinite(level)?10**(level/10):0;
const median=values=>{
  const sorted=values.slice().sort((a,b)=>a-b),middle=Math.floor(sorted.length/2);
  return sorted.length?(sorted[middle]+sorted[Math.floor((sorted.length-1)/2)])/2:null;
};
const compatible=(a,b)=>['hz','rate','binHz','source','antenna','setup'].every(key=>(a[key]??null)===(b[key]??null))
  &&a.sum.length===b.sum.length;
const frequencyAt=(stack,index)=>stack.hz+(index-stack.sum.length/2)*stack.binHz;

export function stackHydrogen(previous,spectrum,identity){
  if(previous?.inputs.length>=maximumIntegrations)
    throw new Error('A pilha já tem 512 integrações. Exporte a sessão e inicie outra.');
  const {levels,blocks,hz,rate,binHz,source,antenna,setup,time,sample,secs}=spectrum;
  const metadata={hz,rate,binHz,source,antenna,setup};
  const sum=Float64Array.from(levels,level=>power(level)*blocks);
  if(!levels.some(Number.isFinite))throw new Error('O trecho selecionado está em silêncio digital.');
  if(previous&&!compatible(previous,{...metadata,sum}))
    throw new Error('O centro, a taxa ou a cadeia de recepção difere da pilha H I.');
  if(previous?.inputs.some(input=>input.identity===identity&&
    sample<input.sample+input.blocks*sum.length&&input.sample<sample+blocks*sum.length))
    throw new Error('Esta seleção sobrepõe amostras já integradas nesta pilha.');
  const inputs=[...(previous?.inputs??[]),{identity,blocks,time,sample,secs}];
  if(previous)for(let bin=0;bin<sum.length;bin++)sum[bin]+=previous.sum[bin];
  return {...metadata,sum,blocks:blocks+(previous?.blocks??0),secs:secs+(previous?.secs??0),inputs};
}

export function hydrogenSession({on,off,halfWidth,excludeDc}){
  const pack=stack=>stack?{...stack,sum:Array.from(stack.sum)}:null;
  return {format:'estacao-rf95-hidrogenio',version:1,halfWidth,excludeDc,on:pack(on),off:pack(off)};
}

export function parseHydrogenSession(document){
  const {format,version,halfWidth,excludeDc,on,off}=document??{};
  if(format!=='estacao-rf95-hidrogenio'||version!==1||!Number.isFinite(halfWidth)||halfWidth<10||
    halfWidth>500||typeof excludeDc!=='boolean'||(!on&&!off))
    throw new Error('Escolha uma sessão H I da Estação RF 95 com pelo menos uma pilha.');
  const validText=value=>value==null||typeof value==='string'&&value.length<=250;
  function parseStack(data){
    if(data===null)return null;
    const {hz,rate,binHz,source,antenna,setup,sum,blocks,inputs}=data??{};
    if(!Number.isInteger(hz)||hz<1e6||hz>6e9||!Number.isInteger(rate)||rate<8000||rate>20e6||
      binHz!==rate/fftSize||![source,antenna,setup].every(validText)||
      !Array.isArray(sum)||sum.length!==fftSize||sum.some(value=>!Number.isFinite(value)||value<0)||
      !sum.some(value=>value>0)||!Array.isArray(inputs)||!inputs.length||inputs.length>maximumIntegrations)
      throw new Error('A grade, a potência ou a cadeia de uma pilha H I é inválida.');
    const rows=inputs.map(item=>{
      const {identity,blocks,sample,time}=item??{};
      if(typeof identity!=='string'||!identity||identity.length>80||!Number.isInteger(blocks)||blocks<1||blocks>128||
        !Number.isSafeInteger(sample)||sample<0||!Number.isSafeInteger(sample+blocks*fftSize)||
        !(time==null||typeof time==='string'&&time.length<=40&&Number.isFinite(Date.parse(time))))
        throw new Error('Há uma integração H I com origem ou intervalo inválido.');
      return {identity,blocks,sample,time:time??null,secs:blocks*fftSize/rate};
    });
    const endByInput=new Map();
    for(const {identity,blocks,sample} of rows.slice().sort((a,b)=>a.sample-b.sample)){
      if(sample<(endByInput.get(identity)??0))
        throw new Error('Há integrações H I com amostras sobrepostas.');
      endByInput.set(identity,sample+blocks*fftSize);
    }
    if(rows.reduce((total,row)=>total+row.blocks,0)!==blocks)
      throw new Error('A contagem de blocos H I difere das integrações.');
    return {hz,rate,binHz,source,antenna,setup,blocks,secs:blocks*fftSize/rate,sum:Float64Array.from(sum),inputs:rows};
  }
  return {on:parseStack(on),off:parseStack(off),halfWidth,excludeDc};
}

export function hydrogenProfile(on,off,{halfWidth,excludeDc=true}){
  if(!on||!off)return null;
  if(!compatible(on,off))throw new Error('Observação e referência precisam da mesma cadeia e grade de RF.');
  if(!Number.isFinite(halfWidth)||halfWidth<on.binHz*8||hydrogenHz-2*halfWidth<on.hz-on.rate*.45||
    hydrogenHz+2*halfWidth>on.hz+on.rate*.45)
    throw new Error('A linha e as duas bandas de referência precisam caber na grade útil do I/Q.');
  const buckets=[[],[]],points=[];
  for(let index=0;index<on.sum.length;index++){
    const hz=frequencyAt(on,index),offset=hz-hydrogenHz;
    if(Math.abs(offset)>halfWidth*2)continue;
    const baseline=Math.abs(offset)>halfWidth;
    const good=on.sum[index]>0&&off.sum[index]>0&&(!excludeDc||Math.abs(hz-on.hz)>on.binHz*2);
    const ratio=good?10*Math.log10(on.sum[index]/on.blocks/(off.sum[index]/off.blocks)):null;
    const point={hz,velocity:radioVelocity(hz),ratio,baseline};
    points.push(point);
    if(baseline&&ratio!==null)buckets[Number(offset>0)].push(point);
  }
  if(buckets.some(band=>band.length<6))throw new Error('A referência ficou sem bins válidos nos dois lados da linha.');
  const centers=buckets.map(band=>median(band.map(point=>point.hz)));
  const values=buckets.map(band=>median(band.map(point=>point.ratio)));
  const gain=(values[1]-values[0])/(centers[1]-centers[0]);
  const baseline=hz=>values[0]+(hz-centers[0])*gain;
  for(const point of points){
    point.continuum=baseline(point.hz);
    point.excess=point.ratio===null?null:point.ratio-point.continuum;
  }
  const noise=buckets.flat().map(point=>point.excess),middle=median(noise);
  const deviation=1.4826*median(noise.map(value=>Math.abs(value-middle)));
  const threshold=Math.max(.2,5*deviation);
  let peak=null;
  for(const point of points){
    if(!point.baseline&&point.excess!==null&&point.excess>=threshold&&(!peak||point.excess>peak.excess))peak=point;
  }
  return {points,peak,deviation,threshold,baselinePoints:noise.length,halfWidth,excludeDc,referenceHz:hydrogenHz};
}

export function exampleHydrogen(){
  const rate=1000000,size=2048,binHz=rate/size,hz=hydrogenHz+58000;
  const values=Array.from({length:size},(_,bin)=>-76+1.2*Math.cos(bin*.017)+.6*Math.sin(bin*.003));
  const peak=hydrogenHz-113000,base={hz,rate,binHz,source:'Demonstração sintética',antenna:'Antena virtual',
    setup:'Cadeia sintética H I',blocks:64,secs:64*size/rate,sample:0,time:null};
  const off=stackHydrogen(null,{...base,levels:values},'perfil-off');
  const on=stackHydrogen(null,{...base,levels:values.map((value,index)=>{
    const bin=hz+(index-size/2)*binHz;
    return value+.23+.45*(bin-hydrogenHz)/rate+3.5*Math.exp(-.5*((bin-peak)/16000)**2)+.05*Math.sin(index*1.7);
  })},'perfil-on');
  return {on,off};
}
