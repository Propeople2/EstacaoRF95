export const dabRate=2048000;
export const dabInputLimit=12000000;
export const dabMinSamples=rate=>Math.ceil(393216*rate/dabRate);
export const dabMaxSamples=rate=>Math.min(dabInputLimit,Math.floor(6291456*rate/dabRate));

export function dabChannelFits(rate,offsetHz=0){
  return Number.isInteger(rate)&&rate>=dabRate&&rate<=20000000&&Number.isFinite(offsetHz)&&
    Math.abs(offsetHz)+900000<=rate/2;
}

// The filter is centered on the output time and reads no samples outside
// the selected interval. The Mode I active carriers lie within ±768 kHz.
export function prepareDabChannel(bytes,rate,offsetHz,streamStart=0){
  const count=bytes.length/2;
  if(!dabChannelFits(rate,offsetHz))throw Error('O canal DAB precisa caber na janela I/Q.');
  if(!Number.isInteger(count)||count<dabMinSamples(rate)||count>dabMaxSamples(rate))
    throw Error('Intervalo I/Q DAB incompatível com a taxa de origem.');
  if(rate===dabRate&&offsetHz===0)return bytes;
  const re=new Float32Array(count),im=new Float32Array(count);
  const angle=-2*Math.PI*offsetHz/rate,dc=Math.cos(angle),ds=Math.sin(angle);
  if(!Number.isSafeInteger(streamStart)||streamStart<0)throw Error('Posição DAB inválida.');
  let c=1,s=0;
  for(let n=0;n<count;n++){
    if(n===0||(streamStart+n)%8192===0){
      const phase=angle*(streamStart+n);
      c=Math.cos(phase);s=Math.sin(phase);
    }
    const i=bytes[2*n]-128,q=bytes[2*n+1]-128;
    re[n]=i*c-q*s;im[n]=i*s+q*c;
    const nextReal=c*dc-s*ds;s=s*dc+c*ds;c=nextReal;
  }
  const radius=Math.ceil(rate/140000),width=2*radius+1,phases=64,cutoff=2*880000/rate;
  const bank=Array.from({length:phases+1},(_,phase)=>{
    const taps=new Float64Array(width);
    let sum=0;
    for(let k=0;k<width;k++){
      const t=k-radius-phase/phases;
      if(Math.abs(t)>radius)continue;
      const arg=Math.PI*cutoff*t,window=Math.PI*t/radius;
      taps[k]=cutoff*(arg===0?1:Math.sin(arg)/arg)*(.42+.5*Math.cos(window)+.08*Math.cos(2*window));
      sum+=taps[k];
    }
    return taps.map(tap=>tap/sum);
  });
  const out=new Uint8Array(2*Math.floor(count*dabRate/rate));
  const quantize=value=>Math.max(0,Math.min(255,Math.round(value+128)));
  for(let n=0;n<out.length/2;n++){
    const pos=n*rate/dabRate,base=Math.floor(pos),taps=bank[Math.round((pos-base)*phases)];
    let i=0,q=0;
    for(let k=Math.max(0,radius-base),stop=Math.min(width,count+radius-base);k<stop;k++){
      const index=base+k-radius,w=taps[k];i+=re[index]*w;q+=im[index]*w;
    }
    out[2*n]=quantize(i);out[2*n+1]=quantize(q);
  }
  return out;
}
