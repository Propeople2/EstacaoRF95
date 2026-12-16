const radius=12;
const phases=512;

function phaseFilters(advance){
  const cutoff=.47/Math.max(1,advance);
  return Array.from({length:phases},(_,phase)=>{
    const fraction=phase/phases;
    const coefficients=Float64Array.from({length:radius*2+1},(_,index)=>{
      const distance=index-radius-fraction;
      if(Math.abs(distance)>radius)return 0;
      const window=.42+.5*Math.cos(Math.PI*distance/radius)+.08*Math.cos(2*Math.PI*distance/radius);
      const angle=2*Math.PI*cutoff*distance;
      return window*(distance===0?2*cutoff:Math.sin(angle)/(Math.PI*distance));
    });
    const sum=coefficients.reduce((total,value)=>total+value,0);
    return coefficients.map(value=>value/sum);
  });
}

export function correctSampleClock(iq,ppm){
  if(!(iq instanceof Int8Array)||iq.length%2!==0||iq.length<64||iq.length>8_000_000)
    throw new Error('Escolha um trecho entre 32 e 4 milhões de pares I/Q.');
  if(!Number.isFinite(ppm)||Math.abs(ppm)>20000)
    throw new Error('Informe um erro entre −20.000 e +20.000 ppm.');
  const advance=1+ppm/1e6;
  if(ppm===0)return {iq:iq.slice(),advance,clipped:0};
  const source=iq.length/2,count=Math.floor((source-1)/advance+1e-9)+1;
  const coefficients=phaseFilters(advance),output=new Int8Array(count*2);
  let clipped=0;
  for(let index=0;index<count;index++){
    const where=index*advance;
    let whole=Math.floor(where),phase=Math.round((where-whole)*phases);
    if(phase===phases){whole++;phase=0;}
    const filter=coefficients[phase];
    let re=0,im=0;
    for(let tap=0;tap<filter.length;tap++){
      const from=Math.max(0,Math.min(source-1,whole+tap-radius))*2;
      re+=iq[from]*filter[tap];
      im+=iq[from+1]*filter[tap];
    }
    const i=Math.round(re),q=Math.round(im);
    clipped+=Number(i<-128||i>127)+Number(q<-128||q>127);
    output[index*2]=Math.max(-128,Math.min(127,i));
    output[index*2+1]=Math.max(-128,Math.min(127,q));
  }
  return {iq:output,advance,clipped};
}
