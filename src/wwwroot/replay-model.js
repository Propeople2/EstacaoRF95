import {inspectModulation} from './modulation-inspector.js';

export const replayModelVersion='rf95-ook-fsk-centroids/1';
const config={minPairs:4096,maxPairs:32768,lagTargetHz:32000,maxDistance:3,margin:1};
const prototypes=[
  // Means of 32 independently seeded examples per class. See train-rf95-replay-model.cjs.
  {family:'OOK/ASK',mean:[.856114,.000125],scale:[.12,.07]},
  {family:'FSK/GFSK',mean:[.010372,.604206],scale:[.10,.22]}
];

export function replayModelFeatures(iq,rate){
  const count=Math.min(iq.length/2,config.maxPairs);
  const start=Math.floor((iq.length/2-count)/2);
  let sum=0,energy=0;
  const levels=new Float64Array(count);
  for(let i=0;i<count;i++){
    const at=(start+i)*2,level=Math.hypot(iq[at],iq[at+1]);
    levels[i]=level;sum+=level;energy+=level*level;
  }
  const mean=sum/count;
  if(count<config.minPairs||mean<5)return null;
  let real=0,imag=0,qualified=0;
  const lag=Math.max(1,Math.round(rate/config.lagTargetHz));
  for(let i=lag;i<count;i++){
    if(Math.min(levels[i-lag],levels[i])<mean*.35)continue;
    const a=(start+i-lag)*2,b=(start+i)*2,scale=levels[i-lag]*levels[i];
    real+=(iq[a]*iq[b]+iq[a+1]*iq[b+1])/scale;
    imag+=(iq[a]*iq[b+1]-iq[a+1]*iq[b])/scale;
    qualified++;
  }
  if(qualified<count*.15)return null;
  return [Math.sqrt(Math.max(0,energy/count-mean*mean))/mean,1-Math.hypot(real,imag)/qualified];
}

export function classifyReplayModel({iq,rate}){
  const pairs=Math.min(iq.length/2,config.maxPairs);
  const result={version:replayModelVersion,config:{...config},pairs,rate,features:null,
    family:'Desconhecida',reason:'Sinal insuficiente para o modelo'};
  const values=replayModelFeatures(iq,rate);
  if(!values)return result;
  result.features=values.map(value=>Number(value.toFixed(6)));
  const neighbors=prototypes.map(item=>({...item,distance:Math.hypot(...values.map((v,i)=>(v-item.mean[i])/item.scale[i]))}))
    .sort((a,b)=>a.distance-b.distance);
  const [first,second]=neighbors;
  if(first.distance>config.maxDistance||second.distance-first.distance<config.margin){
    result.reason='Fora dos perfis aprendidos';
    return result;
  }
  const start=Math.floor((iq.length/2-pairs)/2);
  const evidence=inspectModulation({iq:iq.subarray(2*start,2*(start+pairs)),rate});
  if(evidence.family!==first.family){
    result.reason='O inspetor DSP não corroborou a família';
    return result;
  }
  return {...result,family:first.family,reason:'Modelo e inspetor DSP concordaram'};
}

export function compareReplayModel(saved,current){
  if(saved?.version!==current.version||!Object.keys(config).every(key=>saved?.config?.[key]===current.config[key]))
    return 'Modelo ou configuração da análise salva indisponível nesta versão.';
  const same=['pairs','rate','family','reason'].every(key=>saved[key]===current[key])&&
    (current.features===null?saved.features===null:current.features.every((value,i)=>saved.features?.[i]===value));
  return same?'Resultado do modelo salvo reproduzido.':'O resultado do modelo difere da análise salva.';
}
