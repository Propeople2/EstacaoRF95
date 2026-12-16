import {fftTable,fftButterflies} from './fft-kernel.js';

const length=256,hop=length/2,mask=length-1;
const plan=fftTable(length);
const window=Float64Array.from({length},(_,i)=>Math.sin(Math.PI*i/length));
const profiles=[null,[1.5,.45],[2.25,.32],[3.1,.23]];

export function createAudioDenoiser(rate,level){
  const profile=profiles[level];
  if(!profile)return null;
  const [strength,floor]=profile;
  const input=new Float64Array(length),output=new Float64Array(length);
  const real=new Float64Array(length),imaginary=new Float64Array(length);
  const energy=new Float64Array(hop+1),noise=new Float64Array(hop+1),gain=new Float64Array(hop+1).fill(1);
  let cursor=0,frames=0,average=0;

  function processFrame(){
    for(let i=0;i<length;i++){
      const j=plan.reverse[i];
      real[j]=input[(cursor+i)&mask]*window[i];imaginary[j]=0;
    }
    fftButterflies(real,imaginary,plan);
    for(let i=0;i<=hop;i++)energy[i]=real[i]*real[i]+imaginary[i]*imaginary[i];
    let attenuation=0;
    for(let i=0;i<=hop;i++){
      const current=energy[i],previous=noise[i];
      const rate=current<previous?.15:.008;
      noise[i]=frames?previous+rate*(current-previous):current;
      const nearby=(energy[Math.max(0,i-3)]+energy[Math.min(hop,i+3)]+
        energy[Math.max(0,i-4)]+energy[Math.min(hop,i+4)])*.25;
      const tone=current>4*nearby&&current>.001;
      const desired=tone?1:Math.sqrt(Math.max(floor*floor,1-strength*noise[i]/Math.max(1e-12,current)));
      gain[i]+=(desired-gain[i])*(desired>gain[i]?.62:.28);
      attenuation+=1-gain[i];
    }
    average+=.12*(attenuation/(hop+1)-average);
    for(let i=0;i<length;i++){
      const factor=gain[i<=hop?i:length-i];
      real[i]*=factor;imaginary[i]*=factor;
    }
    for(let i=0;i<length;i++){
      const j=plan.reverse[i];
      if(j>i){
        const a=real[i],b=imaginary[i];
        real[i]=real[j];imaginary[i]=imaginary[j];
        real[j]=a;imaginary[j]=b;
      }
    }
    fftButterflies(real,imaginary,plan,true);
    for(let i=0;i<length;i++)output[(cursor+i)&mask]+=real[i]*window[i]/length;
    frames++;
  }

  return {latencyMs:length*1000/rate,get attenuation(){return average;},push(sample){
    const value=output[cursor];
    output[cursor]=0;input[cursor]=sample;
    cursor=(cursor+1)&mask;
    if((cursor&(hop-1))===0)processFrame();
    return value;
  }};
}
