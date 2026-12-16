import {weakEvidence127} from './weak-evidence127.js';
import {sondeEvidence127} from './sonde-evidence127.js';
import {plan126} from './channel-plan126.js';
import {isolate126} from './channel-slice126.js';
import {modulationEvidence} from './modulation-evidence.js';
import {protocolEvidence} from './protocol-evidence.js';
import {demodulate,fftSpectrum} from './signal.js';

function windowStats({iq,rate}){
  const size=1024,n=iq.length/2,frames=Math.min(30,Math.floor(n/size));
  if(frames<6)return {};
  const power=new Float64Array(size),levels=[];
  for(let i=0;i<frames;i++){
    const p=fftSpectrum(iq,size,Math.floor(i*(n-size)/(frames-1)),true);
    let total=0;
    for(let k=0;k<size;k++){power[k]+=p[k];total+=p[k];}
    levels.push(total);
  }
  const median=power.slice().sort()[size/2],peak=Math.max(...power);
  const contrastDb=median>0?10*Math.log10(peak/median):null;
  const swingDb=Math.min(...levels)>0?10*Math.log10(Math.max(...levels)/Math.min(...levels)):null;
  const stats={contrastDb,swingDb,frames,binHz:rate/size};
  if(!(contrastDb>=9))return stats;
  // 99% of excess power of the whole sampled band. Suppress background bins.
  const excess=power.map(v=>Math.max(0,v-2*median));
  const tail=excess.reduce((s,x)=>s+x,0)*.005;
  let lo=0,hi=size-1;
  for(let sum=0;lo<hi&&sum+excess[lo]<=tail;lo++)sum+=excess[lo];
  for(let sum=0;hi>lo&&sum+excess[hi]<=tail;hi--)sum+=excess[hi];
  if(lo>0&&hi<size-1)stats.spanHz=(hi-lo+1)*stats.binHz;
  return stats;
}
function analyze(c){
  const stats=windowStats(c);
  let modulation,protocols;
  try{modulation=modulationEvidence(c);}catch{modulation={unknown:true,metrics:{},hypotheses:[],failed:true};}
  try{protocols=protocolEvidence(c);}catch{protocols=null;}
  if(c.frequency>=400.15&&c.frequency<=406){
    const rows=protocols??=[];
    try{
      const frames=sondeEvidence127(c);
      if(frames.length)rows.push(...frames);
      else rows.push({name:'M10 / M20 / RS41',confirmed:false,detail:c.rate<24000||c.iq.length/2<c.rate*.54?'Use ao menos 0,54 s de I/Q a 24 kS/s ou mais.':'Sem quadro íntegro no trecho.'});
    }catch{rows.push({name:'Sonda',confirmed:false,detail:'Falha ao ler a telemetria.'});}
  }
  if(protocols?.some(p=>p.name==='RDS'&&p.confirmed)){
    modulation={unknown:false,metrics:modulation.metrics,windowHypotheses:modulation.hypotheses,
      hypotheses:[{name:'WFM',score:1,reason:'Canal central com grupos RDS consistentes. A janela inteira pode conter outros sinais.'}]};
  }
  const mode=modulation.hypotheses[0]?.name;
  if(!modulation.unknown&&['AM','WFM','FM'].includes(mode)&&c.rate>=48000){
    try{
      const {audio}=demodulate({...c,iq:c.iq.subarray(0,Math.min(1000000,2*Math.floor(c.rate*.25)))},mode,{bandwidth:mode==='WFM'?15000:4000});
      const power=audio.reduce((s,x)=>s+x*x,0)/audio.length;
      if(power>0&&Number.isFinite(power))stats.audioDb=10*Math.log10(power);
    }catch{/* Unsupported demodulator rate. */}
  }
  return {stats,modulation,protocols};
};
function inspect(c,target){
  if(!c)return {...target,unavailable:true};
  return {...target,rate:c.rate,pairs:c.iq.length/2,...analyze(c)};
}
self.onmessage=async({data:c})=>{
  if(c.child)return self.postMessage(inspect(c.c,c.target));
  const [first,...others]=plan126(c);
  const slice=d=>d.width?isolate126(c,d.hz/1e6,d.width):c;
  for(const [index,target] of others.entries()){
    const part=slice(target);
    self.postMessage({dispatch:true,index,target,part},part?[part.iq.buffer]:[]);
  }
  const channel=slice(first),primary=inspect(channel,first);
  if(channel&&first.role!=='peak'){
    const weak=await weakEvidence127({...channel,time:c.time},c.token);
    if(weak.length)(primary.protocols??=[]).push(...weak);
  }
  self.postMessage({primary});
};
