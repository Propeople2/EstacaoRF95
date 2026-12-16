export const vdl2OutputRate=1_050_000;
export const vdl2InputLimit=8_000_000;
const phaseCount=128;

function lowpassBank(ratio){
  const radius=Math.ceil(12*Math.max(1,ratio)),cutoff=.41/Math.max(1,ratio);
  const bank=Array.from({length:phaseCount},(_,phase)=>{
    const fraction=phase/phaseCount;
    const taps=Float64Array.from({length:radius*2+1},(_,index)=>{
      const distance=index-radius-fraction;
      if(Math.abs(distance)>radius)return 0;
      const window=.42+.5*Math.cos(Math.PI*distance/radius)+.08*Math.cos(2*Math.PI*distance/radius);
      return window*(distance===0?2*cutoff:Math.sin(2*Math.PI*cutoff*distance)/(Math.PI*distance));
    });
    const sum=taps.reduce((total,value)=>total+value,0);
    return taps.map(value=>value/sum);
  });
  return {radius,bank};
}

export function prepareVdl2Iq(iq,rate,offsetHz){
  return prepareAviationIq(iq,rate,offsetHz,{outputRate:vdl2OutputRate,minRate:96000,margin:25000,unsigned:true});
}
export function prepareAviationIq(iq,rate,offsetHz,{outputRate,minRate,margin,unsigned=false}){
  const pairs=iq?.length/2;
  if(!(iq instanceof Int8Array)||!Number.isInteger(pairs)||pairs<512||pairs>vdl2InputLimit)
    throw new Error('Selecione entre 512 e 8 milhões de pares I/Q.');
  if(!Number.isInteger(rate)||rate<minRate||rate>20_000_000||!Number.isFinite(offsetHz)||
    Math.abs(offsetHz)+margin>rate*.45)
    throw new Error('O canal precisa de '+margin/1000+' kHz de margem em uma captura de '+minRate/1000+' kS/s a 20 MS/s.');
  const ratio=rate/outputRate;
  const count=Math.floor(pairs*outputRate/rate);
  if(count>vdl2InputLimit)throw new Error('Reduza a duração para no máximo 8 milhões de pares na saída.');
  if(!unsigned&&rate===outputRate&&offsetHz===0)return {data:iq,rate:outputRate,inputPairs:pairs,outputPairs:pairs,clipped:0};
  const {radius,bank}=lowpassBank(ratio);
  const source=new Float32Array(iq.length);
  const phase=-2*Math.PI*offsetHz/rate;
  const stepRe=Math.cos(phase),stepIm=Math.sin(phase);
  let oscillatorRe=1,oscillatorIm=0;
  for(let index=0;index<pairs;index++){
    const i=iq[index*2],q=iq[index*2+1];
    source[index*2]=i*oscillatorRe-q*oscillatorIm;
    source[index*2+1]=q*oscillatorRe+i*oscillatorIm;
    const re=oscillatorRe*stepRe-oscillatorIm*stepIm;
    oscillatorIm=oscillatorIm*stepRe+oscillatorRe*stepIm;
    oscillatorRe=re;
  }
  const bias=unsigned?128:0,min=bias-128,max=bias+127;
  const data=unsigned?new Uint8Array(count*2):new Int8Array(count*2);
  let clipped=0;
  for(let index=0;index<count;index++){
    const point=index*ratio;
    let whole=Math.floor(point),fraction=Math.round((point-whole)*phaseCount);
    if(fraction===phaseCount){whole++;fraction=0;}
    const filter=bank[fraction];
    let re=0,im=0;
    for(let tap=0;tap<filter.length;tap++){
      const sourceIndex=Math.max(0,Math.min(pairs-1,whole+tap-radius))*2;
      re+=source[sourceIndex]*filter[tap];
      im+=source[sourceIndex+1]*filter[tap];
    }
    const i=Math.round(re)+bias,q=Math.round(im)+bias;
    clipped+=Number(i<min||i>max)+Number(q<min||q>max);
    data[2*index]=Math.max(min,Math.min(max,i));
    data[2*index+1]=Math.max(min,Math.min(max,q));
  }
  return {data,rate:outputRate,inputPairs:pairs,outputPairs:count,clipped};
}
