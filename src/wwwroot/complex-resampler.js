export function complexMixer(rate,offsetHz,outputRate,passbandHz,radius,bias=0){
  const phases=64,width=2*radius+1;
  const cutoff=2*passbandHz/rate,angle=-2*Math.PI*offsetHz/rate;
  const real=new Float64Array((phases+1)*width),imag=new Float64Array(real.length);
  for(let phase=0;phase<=phases;phase++){
    const taps=new Float64Array(width);
    let sum=0;
    for(let k=0;k<width;k++){
      const t=k-radius-phase/phases;
      if(Math.abs(t)>radius)continue;
      const arg=Math.PI*cutoff*t,window=Math.PI*t/radius;
      taps[k]=cutoff*(arg===0?1:Math.sin(arg)/arg)*(.42+.5*Math.cos(window)+.08*Math.cos(2*window));
      sum+=taps[k];
    }
    for(let k=0;k<width;k++){
      const tap=taps[k]/sum,index=phase*width+k,rotation=angle*(k-radius);
      real[index]=tap*Math.cos(rotation);imag[index]=tap*Math.sin(rotation);
    }
  }
  const quantize=value=>Math.min(127,Math.max(-128,Math.round(value)))+bias;
  return (iq,startPair,count,result,first,end)=>{
    for(let n=first;n<end;n++){
      const position=n*rate/outputRate,base=Math.floor(position);
      const row=Math.round((position-base)*phases)*width;
      let a=0,b=0;
      for(let k=Math.max(0,radius-base),limit=Math.min(width,count+radius-base);k<limit;k++){
        const index=2*(base+k-radius-startPair);
        const i=iq[index],q=iq[index+1],w=real[row+k],v=imag[row+k];
        a+=i*w-q*v;b+=i*v+q*w;
      }
      const c=Math.cos(angle*base),s=Math.sin(angle*base);
      result[2*n]=quantize(a*c-b*s);result[2*n+1]=quantize(a*s+b*c);
    }
  };
}
