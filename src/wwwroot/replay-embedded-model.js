import * as ort from './vendor/xcit/ort.wasm.min.mjs';
import {fftSpectrum} from './signal.js';

const files=new URL('./vendor/xcit/',import.meta.url);
const modelDigest='91230f9f0592ca788aa17a4f76557f1c08fa43ca696d79c8fade3f2f2a9ca442';
// TorchSig 2.1.1's training dataset assigns class_index in generator registration order.
const labels=[
  'tone','ofdm-64','ofdm-72','ofdm-128','ofdm-180','ofdm-256','ofdm-300','ofdm-512',
  'ofdm-600','ofdm-900','ofdm-1024','ofdm-1200','ofdm-2048','lfm-data','lfm-radar',
  '2fsk','4fsk','8fsk','16fsk','2gfsk','4gfsk','8gfsk','16gfsk','2msk','4msk','8msk',
  '16msk','2gmsk','4gmsk','8gmsk','16gmsk','fm','ook','bpsk','qpsk','8psk','16psk',
  '32psk','64psk','4ask','8ask','16ask','32ask','64ask','16qam','32qam','64qam',
  '256qam','1024qam','32qam_cross','128qam_cross','512qam_cross','chirpss','am-dsb',
  'am-dsb-sc','am-usb','am-lsb'
];

ort.env.wasm.numThreads=1;
ort.env.wasm.proxy=false;
ort.env.wasm.wasmPaths={
  mjs:new URL('ort-wasm-simd-threaded.mjs',files).href,
  wasm:new URL('ort-wasm-simd-threaded.wasm',files).href
};
let session;

async function loadSession(){
  const response=await fetch(new URL('xcit-narrowband-v1.onnx',files));
  if(!response.ok)throw Error('Peso XCiT ausente.');
  const bytes=await response.arrayBuffer();
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  if(Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')!==modelDigest)
    throw Error('Peso XCiT incompatível.');
  return ort.InferenceSession.create(bytes,{executionProviders:['wasm']});
}

function assess(iq,{rawSelection,snrDb}){
  let power=0,clipped=0;
  for(const value of iq){
    power+=value*value;
    if(value===127||value===-128)clipped++;
  }
  if(power<4*iq.length)return 'Amostras próximas ao piso de quantização';
  if(clipped>.005*iq.length)return 'Há amostras saturadas na janela';
  if(!rawSelection)return Number.isFinite(snrDb)&&snrDb>=4?'':'Sem SNR suficiente antes de filtrar o canal';

  // Average several spectra so individual white-noise peaks are not treated as signals.
  const size=256,bins=new Float64Array(size);
  for(let first=0;first+size<=iq.length/2;first+=size){
    const spectrum=fftSpectrum(iq,size,first,true);
    for(let k=0;k<size;k++)bins[k]+=spectrum[k];
  }
  const mean=bins.reduce((sum,value)=>sum+value,0)/size;
  const flatness=Math.exp(bins.reduce((sum,value)=>sum+Math.log(Math.max(value,mean*1e-12)),0)/size)/mean;
  return flatness>=.75?'Espectro uniforme, sem evidência suficiente de um sinal':'';
}

export const embeddedReplayModel={
  manifest:{
    schema:'rf95-iq-inference/1',id:'torchsig-xcit-narrowband',version:'1.0.0-rf95.1',
    input:{name:'iq',layout:'NCT',dataType:'float32',selection:'center',pairs:4096,
      sampleRateHz:10000000,normalization:{offset:[0,0],divisor:[3,3]}},
    output:{name:'logits',kind:'logits',shape:[1,labels.length],labels,minConfidence:.90,minMargin:.15}
  },
  assess,
  async infer({name,shape,data},outputName){
    session??=loadSession();
    const runner=await session;
    const result=await runner.run({[name]:new ort.Tensor('float32',data,shape)});
    const output=result[outputName];
    return {name:outputName,shape:output.dims,data:output.data};
  }
};
