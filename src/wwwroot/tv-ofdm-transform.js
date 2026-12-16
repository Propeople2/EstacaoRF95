import {fftTable,fftButterflies} from './fft-kernel.js';

export function frameTransform(size){
  // Nominal ISDB symbols have a radix-2 length. Keep the original time and carrier origin.
  if(size>=2 && Number.isInteger(Math.log2(size))){
    const plan=fftTable(size),real=new Float64Array(size),imag=new Float64Array(size);
    return (iq,start,first,residual)=>{
      for(let j=0;j<size;j++){
        const offset=2*(start+j),at=plan.reverse[j],i=iq[offset],q=iq[offset+1];
        if(residual===0){real[at]=i;imag[at]=q;continue;}
        const phase=residual*(start+j-first),c=Math.cos(phase),s=Math.sin(phase);
        real[at]=i*c-q*s;imag[at]=i*s+q*c;
      }
      fftButterflies(real,imag,plan);
      return k=>{
        const j=(k+size)%size;
        return [real[j]/size,imag[j]/size];
      };
    };
  }
  // Bluestein keeps the exact carrier grid at 8 MS/s and other non-radix-2 rates.
  const length=2**Math.ceil(Math.log2(2*size-1)),plan=fftTable(length);
  const cosine=new Float64Array(size),sine=new Float64Array(size);
  const kernelR=new Float64Array(length),kernelI=new Float64Array(length);
  for(let j=0;j<size;j++){
    const angle=Math.PI*(j*j%(2*size))/size;
    const c=cosine[j]=Math.cos(angle),s=sine[j]=Math.sin(angle);
    kernelR[plan.reverse[j]]=c;kernelI[plan.reverse[j]]=s;
    if(j){kernelR[plan.reverse[length-j]]=c;kernelI[plan.reverse[length-j]]=s;}
  }
  fftButterflies(kernelR,kernelI,plan);
  const real=new Float64Array(length),imag=new Float64Array(length);
  const filteredR=new Float64Array(length),filteredI=new Float64Array(length);
  return (iq,start,first,residual)=>{
    real.fill(0);imag.fill(0);
    for(let j=0;j<size;j++){
      const phase=residual*(start+j-first),c=Math.cos(phase),s=Math.sin(phase);
      const i=iq[2*(start+j)],q=iq[2*(start+j)+1];
      const x=i*c-q*s,y=i*s+q*c;
      real[plan.reverse[j]]=x*cosine[j]+y*sine[j];
      imag[plan.reverse[j]]=y*cosine[j]-x*sine[j];
    }
    fftButterflies(real,imag,plan);
    for(let j=0;j<length;j++){
      const at=plan.reverse[j],kr=kernelR[j],ki=kernelI[j];
      filteredR[at]=real[j]*kr-imag[j]*ki;
      filteredI[at]=real[j]*ki+imag[j]*kr;
    }
    fftButterflies(filteredR,filteredI,plan,true);
    return k=>{
      const j=(k+size)%size,c=cosine[j],s=sine[j],scale=length*size;
      return [(filteredR[j]*c+filteredI[j]*s)/scale,(filteredI[j]*c-filteredR[j]*s)/scale];
    };
  };
}

export function prefixCoherent(iq,start,size,prefix,phase){
  const cos=Math.cos(phase),sin=Math.sin(phase);
  let re=0,im=0,power=0,copyPower=0;
  for(let j=start;j<start+prefix;j++){
    const x=iq[2*j],y=iq[2*j+1],u=iq[2*(j+size)],v=iq[2*(j+size)+1];
    re+=x*u+y*v;im+=x*v-y*u;
    power+=x*x+y*y;copyPower+=u*u+v*v;
  }
  return (re*cos+im*sin)/Math.sqrt(power*copyPower)>=.85;
}
