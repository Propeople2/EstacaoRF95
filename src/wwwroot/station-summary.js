import {fftSpectrum} from './signal.js';
import {openFolderPacket,protectFolderPacket} from './station-package.js';

const fft=1024, maxFrames=256, maxBytes=32768;
const algorithm={name:'ECDSA',hash:'SHA-256'};
const schema='rf95-psd-events-v1';
const bounded=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const level=x=>Number.isFinite(x)&&x>=-200&&x<=100;
function check(m,id){
  if(m?.schema!==schema||m.signer!==id||m.fft!==fft||m.window!=='hann'||m.units!=='dBFS/Hz'||
     !bounded(m.rate,1,20000000)||!bounded(m.centerHz,1000000,6000000000)||
     !bounded(m.samples,fft,fft*maxFrames)||m.samples%fft||
     !bounded(m.firstSample,0,Number.MAX_SAFE_INTEGER-m.samples)||
     typeof m.source!=='string'||!m.source.trim()||m.source.length>250||
     typeof m.utc!=='string'||!Number.isFinite(Date.parse(m.utc))||new Date(m.utc).toISOString()!==m.utc||
     !bounded(m.threshold,-120,0)||!Array.isArray(m.psd)||m.psd.length!==fft||!m.psd.every(level)||
     !Array.isArray(m.events)||m.events.length>m.samples/fft)
    throw Error('Resumo espectral incompatível.');
  let last=0;
  for(const e of m.events){
    if(!bounded(e?.offset,last,m.samples-fft)||e.offset%fft||!bounded(e.length,fft,m.samples-e.offset)||
       e.length%fft||!bounded(e.bin,0,fft-1)||!level(e.peakDbfs)||e.peakDbfs<m.threshold)
      throw Error('Evento fora do trecho de análise.');
    last=e.offset+e.length;
  }
  return m;
}
export function summarize(c,id,threshold=-40){
  if(!(c.iq instanceof Int8Array)||c.iq.length%2||c.iq.length<2*fft)
    throw Error('Selecione ao menos 1.024 pares CI8 completos.');
  const frames=Math.min(maxFrames,Math.floor(c.iq.length/(fft*2)));
  const power=new Float64Array(fft),events=[];
  let current;
  // Symmetric Hann. Sum(w²)=3(N-1)/8. Mean power is relative to a unit complex tone.
  const energy=3*(fft-1)/8;
  const db=x=>Math.round(100*10*Math.log10(Math.max(x,1e-20)))/100;
  for(let f=0;f<frames;f++){
    const offset=f*fft,bins=fftSpectrum(c.iq,fft,offset,true);
    let bin=0,total=0;
    for(let k=0;k<fft;k++){
      power[k]+=bins[k];total+=bins[k];
      if(bins[k]>bins[bin])bin=k;
    }
    const ratio=total/(energy*fft);
    if(ratio<10**(threshold/10)){current=null;continue;}
    const peakDbfs=db(ratio);
    if(!current){current={offset,length:0,bin,peakDbfs};events.push(current);}
    current.length+=fft;
    if(peakDbfs>current.peakDbfs)Object.assign(current,{bin,peakDbfs});
  }
  return check({schema,signer:id,source:c.source,utc:c.time,firstSample:c.firstSample??0,
    rate:c.rate,centerHz:Math.round(c.frequency*1e6),samples:frames*fft,fft,window:'hann',
    threshold,events,units:'dBFS/Hz',psd:Array.from(power,x=>db(x/(frames*c.rate*energy)))},id);
}
export async function sealSummary(identity,channel,c,threshold){
  const m=summarize(c,identity.id,threshold);
  const compressed=await new Response(new Blob([JSON.stringify(m)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  const sig=await crypto.subtle.sign(algorithm,identity.pair.privateKey,compressed);
  const packet=await protectFolderPacket(channel,new Blob([compressed,sig]));
  if(packet.size>maxBytes)throw Error('Resumo acima de 32 KiB.');
  return {packet,m};
}
export async function readSummary(trust,channel,file){
  if(!trust||!channel||file.size>maxBytes)throw Error('Confira a origem, o canal e o limite de 32 KiB.');
  const bytes=new Uint8Array(await (await openFolderPacket(channel,file)).arrayBuffer());
  const body=bytes.subarray(0,-64);
  if(bytes.length<=64||!await crypto.subtle.verify(algorithm,trust.key,bytes.subarray(-64),body))
    throw Error('Assinatura espectral inválida.');
  const reader=new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const output=new Uint8Array(maxBytes);let pos=0;
  for(;;){
    const {value,done}=await reader.read();if(done)break;
    if(pos+value.length>maxBytes){await reader.cancel();throw Error('Resumo expandido acima de 32 KiB.');}
    output.set(value,pos);pos+=value.length;
  }
  return check(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(output.subarray(0,pos))),trust.id);
}
