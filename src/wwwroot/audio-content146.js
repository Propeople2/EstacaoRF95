// YAMNet on continuous, demodulated mono PCM. Scores describe this excerpt only.
import * as ort from './vendor/xcit/ort.wasm.min.mjs';

const digest='1510041dce24a2e9e84ec546807ac408ae496da6d1ed41bc3ccba649623f8e19';
const rateOut=16000, frame=15600, hop=7680;
const unknown=()=>({label:'unknown',voice:0,music:0});
let session;
async function load(){
  const files=new URL('./vendor/xcit/',import.meta.url);
  ort.env.wasm.numThreads=1;
  ort.env.wasm.proxy=false;
  ort.env.wasm.wasmPaths={
    mjs:new URL('ort-wasm-simd-threaded.mjs',files).href,
    wasm:new URL('ort-wasm-simd-threaded.wasm',files).href
  };
  const response=await fetch(new URL('./vendor/audio146/yamnet.onnx',import.meta.url));
  if(!response.ok)throw Error('YAMNet offline: HTTP '+response.status);
  const buffer=await response.arrayBuffer();
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',buffer));
  if(Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('')!==digest)
    throw Error('YAMNet: SHA-256');
  return ort.InferenceSession.create(buffer,{executionProviders:['wasm']});
}

function resample(pcm,rate,len,mean){
  const result=new Float32Array(len);
  if(rate===rateOut){
    for(let i=0;i<len;i++)result[i]=pcm[i]-mean;
    return result;
  }
  // Windowed sinc low-pass. Reuse fractional phases at common sample rates.
  const ratio=rate/rateOut,half=Math.ceil(12*Math.max(1,ratio));
  const cutoff=.94/Math.max(1,ratio),phases=new Map();
  for(let i=0;i<len;i++){
    const x=i*ratio,at=Math.floor(x),phase=Math.round((x-at)*256);
    let coeff=phases.get(phase);
    if(!coeff){
      coeff=new Float32Array(2*half);
      let sum=0;
      for(let j=0;j<coeff.length;j++){
        const delta=j-half+1-phase/256,z=Math.PI*delta*cutoff;
        coeff[j]=(z===0?1:Math.sin(z)/z)*(.5+.5*Math.cos(Math.PI*delta/half));
        sum+=coeff[j];
      }
      for(let j=0;j<coeff.length;j++)coeff[j]/=sum;
      phases.set(phase,coeff);
    }
    let value=0;
    const offset=at-half+1;
    for(let j=Math.max(0,-offset);j<Math.min(coeff.length,pcm.length-offset);j++)
      value+=coeff[j]*(pcm[offset+j]-mean);
    result[i]=value;
  }
  return result;
}

export async function classifyContent146(pcmFloat32,rate){
  if(!(pcmFloat32 instanceof Float32Array)||!Number.isInteger(rate)||rate<8000||rate>192000)return unknown();
  // At least three complete overlapping windows. Never pad a short clip to fit.
  const frames=Math.min(11,1+Math.floor((pcmFloat32.length*rateOut/rate-frame)/hop));
  if(frames<3)return unknown();
  const len=frame+(frames-1)*hop;
  const pcm=pcmFloat32.subarray(0,Math.ceil(len*rate/rateOut));
  let sum=0,clip=0;
  for(const x of pcm){
    if(!Number.isFinite(x)||Math.abs(x)>1)return unknown();
    sum+=x;
    if(Math.abs(x)>=.999)clip++;
  }
  if(clip>.02*pcm.length)return unknown();
  const samples=resample(pcm,rate,len,sum/pcm.length);
  let power=0,lag=0;
  for(let i=1;i<len;i++){power+=samples[i]**2;lag+=samples[i]*samples[i-1]}
  if(power<1e-6*len)return unknown();
  // A single carrier obeys x[n] + x[n-2] = 2 cos(w) x[n-1].
  const k=2*lag/power;
  let residual=0;
  for(let i=2;i<len;i++)residual+=(samples[i]+samples[i-2]-k*samples[i-1])**2;
  if(residual<.0001*power)return unknown();
  session??=load().catch(e=>{session=null;throw e});
  const model=await session;
  const input=new ort.Tensor('float32',samples,[len]);
  let output;
  try{
    ({output_0:output}=await model.run({waveform:input},['output_0']));
    // The ONNX frontend may append one padded window. Never count it as evidence.
    if(output.dims[1]!==521||output.dims[0]<frames||output.dims[0]>frames+1)throw Error('YAMNet: output shape '+output.dims);
    let voice=0,music=0,speechFrames=0,musicFrames=0;
    const data=output.data;
    for(let i=0;i<frames;i++){
      const o=i*521,s=data[o],m=data[o+132];
      if(!Number.isFinite(s+m))return unknown();
      voice+=s;music+=m;
      const noise=Math.max(...[494,495,507,509,514].map(n=>data[o+n]));
      if(noise>.3)continue;
      if(s>=.6&&m<.25)speechFrames++;
      if(m>=.6&&s<.25)musicFrames++;
    }
    voice/=frames;music/=frames;
    const minimum=Math.ceil(.65*frames);
    const label=voice>=.65&&music<.15&&speechFrames>=minimum&&!musicFrames?'voice':
      music>=.65&&voice<.15&&musicFrames>=minimum&&!speechFrames?'music':'unknown';
    return {label,voice,music};
  }finally{input.dispose();output?.dispose()}
}
