import {fftSpectrum} from './signal.js';
import {runDsp,offlineFmInputLimit} from './dsp-studio.js';
import {readLoraFrame,validateImplicitFrame} from './lora-frame.js';

export const loraBandwidths=[62500,125000,250000,500000];
const wrap=(value,period)=>((value%period)+period)%period;
const signed=(value,period)=>wrap(value+period/2,period)-period/2;
const planFormat={format:'estacao-rf95-dsp',version:1};

function channelSamples(input,bandwidth,tunedHz){
  const offset=tunedHz-input.center;
  const blocks=offset?[{type:'center',value:offset}]:[];
  let rate=input.rate;
  for(const factor of [16,10,8,5,4,3,2]){
    while(Number.isInteger(rate/factor)&&rate/factor>=bandwidth*2){
      blocks.push({type:'decimate',value:factor});
      rate/=factor;
    }
  }
  if(!blocks.some(block=>block.type==='decimate')||rate>bandwidth*3)
    blocks.push({type:'lowpass',value:Math.round(.69*bandwidth)});
  const reduced=runDsp(input,{...planFormat,blocks},offlineFmInputLimit);
  const step=reduced.rate/(2*bandwidth);
  if(step===1)return reduced;
  const count=Math.floor((reduced.iq.length/2-1)/step);
  const iq=new Float32Array(2*count);
  for(let i=0;i<count;i++){
    const position=i*step,source=Math.floor(position),fraction=position-source;
    iq[2*i]=reduced.iq[2*source]*(1-fraction)+reduced.iq[2*source+2]*fraction;
    iq[2*i+1]=reduced.iq[2*source+1]*(1-fraction)+reduced.iq[2*source+3]*fraction;
  }
  return {iq,offset:reduced.offset,rate:2*bandwidth};
}

export function scaleFloatIq(buffer){
  if(buffer.byteLength<8||buffer.byteLength%8!==0||buffer.byteLength>96_000_000)
    throw new Error('Use um CF32 com pares completos e até 96 MB.');
  const view=new DataView(buffer),iq=new Int8Array(buffer.byteLength/4);
  let peak=0;
  for(let i=0;i<iq.length;i++){
    const value=view.getFloat32(i*4,true);
    if(!Number.isFinite(value))throw new Error('A captura CF32 contém uma amostra não finita.');
    peak=Math.max(peak,Math.abs(value));
  }
  const gain=peak?112/peak:1;
  for(let i=0;i<iq.length;i++)iq[i]=Math.round(view.getFloat32(i*4,true)*gain);
  return {iq,quantization:{format:'cf32_le',unitsPerFullScale:gain,inputPeak:peak}};
}

function chirpReader(iq,n){
  const reference=Array.from({length:n},(_,i)=>{
    const phase=Math.PI*(i*i/n-i);
    return [Math.cos(phase),Math.sin(phase)];
  });
  const samples=new Float32Array(2*n);
  return (position,slope)=>{
    if(position<0||position+2*n>iq.length/2)return null;
    let energy=0;
    for(let chip=0;chip<n;chip++){
      const [c,s]=reference[chip],phase=-slope*s,pos=2*(position+2*chip),i=iq[pos],q=iq[pos+1];
      samples[2*chip]=c*i-phase*q;samples[2*chip+1]=phase*i+c*q;
      energy+=i*i+q*q;
    }
    if(energy<n*2)return null;
    const power=fftSpectrum(samples,n,0,true,'rectangular');
    let peak=0,sum=0;
    for(let index=0;index<n;index++){
      sum+=power[index];
      if(power[index]>power[peak])peak=index;
    }
    const left=Math.log(power[wrap(peak-1,n)]+1e-12),center=Math.log(power[peak]+1e-12),right=Math.log(power[wrap(peak+1,n)]+1e-12);
    const curvature=left-2*center+right;
    const fraction=curvature?Math.min(.5,Math.max(-.5,.5*(left-right)/curvature)):0;
    return {bin:signed(peak-n/2+fraction,n),concentration:power[peak]/sum,rms:Math.sqrt(energy/n)/128};
  };
}

const close=(a,b,n,tolerance)=>Math.abs(signed(a-b,n))<=tolerance;

function synchronize(read,position,n,polarity){
  const span=2*n;
  const scoreAt=first=>{
    const a=read(first,-polarity),b=read(first+span,-polarity);
    if(!a||!b||Math.min(a.concentration,b.concentration)<.24||!close(a.bin,b.bin,n,1.35))return null;
    const prior=read(first-span,polarity),baseline=read(first-3*span,polarity);
    if(!prior||!baseline||Math.min(prior.concentration,baseline.concentration)<.21)return null;
    const discrepancy=signed(baseline.bin-a.bin,n);
    const score=Math.min(a.concentration,b.concentration)+.58*prior.concentration+.40*baseline.concentration-
      2.5*Math.abs(discrepancy)/n;
    return {first,slope:polarity,up:baseline,down:a,discrepancy,score};
  };
  const mesh=Math.max(1,Math.floor(span/32));
  let best=null;
  for(let point=position-span/2;point<=position+span/2;point+=mesh){
    const fit=scoreAt(point);
    if(fit&&(!best||fit.score>best.score))best=fit;
  }
  if(!best)return null;
  let step=Math.floor(mesh/2);
  while(step>=1){
    const {first}=best;
    for(const point of [first-step,first+step]){
      const fit=scoreAt(point);
      if(fit&&fit.score>best.score)best=fit;
    }
    step=Math.floor(step/2);
  }
  // At the symbol boundary, the up and down peaks both measure the carrier error.
  const aligned=scoreAt(best.first-Math.round(best.discrepancy*polarity));
  if(aligned&&Math.abs(aligned.discrepancy)<Math.abs(best.discrepancy))best=aligned;
  return Math.abs(best.discrepancy)<=3?best:null;
}

function buildReadout(read,sync,n,bandwidth,maximumSymbols,input,channel,frameOptions){
  const span=2*n,{first,slope,up,discrepancy}=sync;
  const cfo=signed(up.bin-discrepancy/2,n);
  const firstSymbol=first+2*span+span/4;
  const before=first-3*span;
  let preamble=0;
  for(let position=before;position>=0;position-=span){
    const chirp=read(position,slope);
    if(!chirp||chirp.concentration<.23||!close(chirp.bin,up.bin,n,2))break;
    preamble++;
  }
  if(preamble<5)return null;
  const origin=position=>Math.round(channel.offset+position*input.rate/(2*bandwidth));
  const symbols=[];
  let lastReadable=true;
  const captureSymbol=index=>{
    if(index<symbols.length)return symbols[index]?.value;
    if(!lastReadable)return undefined;
    const position=firstSymbol+index*span,chirp=read(position,slope);
    if(!chirp||chirp.concentration<.22){lastReadable=false;return undefined;}
    const value=wrap(Math.round(slope*signed(chirp.bin-cfo,n)),n);
    symbols.push({value,concentration:chirp.concentration,
      rms:chirp.rms,first:origin(position)});
    return value;
  };
  const frame=frameOptions?readLoraFrame(captureSymbol,frameOptions):null;
  const measured=Math.min(maximumSymbols,frame?.expectedSymbols>=8&&frame?.length?frame.expectedSymbols:maximumSymbols);
  for(let index=symbols.length;index<measured&&lastReadable;index++)captureSymbol(index);
  const syncBins=[first-2*span,first-span].map(position=>{
    const chip=read(position,slope);
    return chip?wrap(Math.round(slope*signed(chip.bin-cfo,n)),n):null;
  });
  return {start:origin(first-(preamble+2)*span),delimiter:origin(first),payload:origin(firstSymbol),preamble,
    inverted:slope<0,offsetHz:cfo*bandwidth/n,syncBins,symbols:symbols.slice(0,maximumSymbols),frame,spanMs:1000*n/bandwidth,
    concentration:Math.min(sync.up.concentration,sync.down.concentration)};
}

export function analyzeLora(input,{sf,bandwidth,tunedHz,polarity=1,maximumSymbols=24,readFrame=false,implicit=null,ldro='auto'}){
  if(!Number.isInteger(sf)||sf<7||sf>12||!loraBandwidths.includes(bandwidth)||
    !Number.isInteger(tunedHz)||tunedHz<1e6||tunedHz>6e9||![1,-1].includes(polarity)||
    !Number.isInteger(maximumSymbols)||maximumSymbols<1||maximumSymbols>128||!['auto','on','off'].includes(ldro))
    throw new Error('Escolha SF7 a SF12, uma largura CSS e um canal válidos.');
  const n=2**sf,span=2*n,hop=span/4;
  const lowDataRate=ldro==='on'||ldro==='auto'&&n/bandwidth>=.016;
  if(implicit)validateImplicitFrame(implicit);
  const frameOptions=readFrame||implicit?{sf,lowDataRate,implicit}:null;
  if(input.rate<bandwidth*2||Math.abs(tunedHz-input.center)+bandwidth*.66>input.rate*.45||
    input.iq.length/2<input.rate*n/bandwidth*8)
    throw new Error('Use uma taxa de pelo menos duas vezes a banda CSS e um canal com margem dentro da captura.');
  const channel=channelSamples(input,bandwidth,tunedHz),read=chirpReader(channel.iq,n),end=channel.iq.length/2;
  const runs=[null,null,null,null],bursts=[];
  let last=-Infinity;
  for(let position=0,index=0;position+span*3<=end;position+=hop,index++){
    if(position<last+2*span)continue;
    const group=index%4,prior=runs[group],chirp=read(position,polarity);
    if(!chirp||chirp.concentration<.30){runs[group]=null;continue;}
    const run=prior&&close(prior.bin,chirp.bin,n,1.4)?prior:{bin:chirp.bin,count:0};
    runs[group]=run;
    if(++run.count!==5)continue;
    for(let ahead=2;ahead<=18&&position+ahead*span+3*span<=end;ahead++){
      const candidate=position+ahead*span;
      const down=read(candidate,-polarity);
      if(!down||down.concentration<.24)continue;
      const sync=synchronize(read,candidate,n,polarity);
      if(!sync||sync.first<last+3*span)continue;
      const result=buildReadout(read,sync,n,bandwidth,maximumSymbols,input,channel,frameOptions);
      if(!result)continue;
      bursts.push(result);
      last=sync.first;
      runs.fill(null);
      break;
    }
    if(bursts.length>=128)break;
  }
  return {rate:input.rate,center:input.center,tunedHz,bandwidth,sf,polarity,lowDataRate,bursts,limitReached:bursts.length===128};
}
