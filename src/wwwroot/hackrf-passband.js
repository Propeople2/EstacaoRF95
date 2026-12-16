import {fftSpectrum} from './signal.js';

const size=8192,blocks=4;
const indexes=[-9,-8,-7,-6,-5,-4,-3,-2,-1,1,2,3,4,5,6,7,8,9];
export const passbandSampleCount=size*blocks;
export const passbandOffsets=rate=>indexes.map(index=>index*rate/20);
const db=ratio=>10*Math.log10(ratio);

export function measurePassband(iq,rate,thresholdDb){
  if(!(iq instanceof Int8Array)||iq.length!==passbandSampleCount*2||
    !Number.isFinite(rate)||rate<=0||!Number.isFinite(thresholdDb)||thresholdDb<1||thresholdDb>20)
    throw Error('Escolha uma janela I/Q completa e um limite de 1 a 20 dB.');
  const limitCount=iq.reduce((count,value)=>count+Number(value===-128||value===127),0);
  if(limitCount)throw Error('Há amostras no limite do ADC. Reduza o nível ou o ganho e repita.');
  const binHz=rate/size;
  const mean=new Float64Array(size);
  for(let block=0;block<blocks;block++){
    const spectrum=fftSpectrum(iq,size,block*size,true);
    for(let i=0;i<size;i++)mean[i]+=spectrum[i]/blocks;
  }
  const tones=passbandOffsets(rate).map(offsetHz=>{
    const expected=Math.round(size/2+offsetHz/binHz);
    let peak=expected-3;
    for(let i=expected-2;i<=expected+3;i++)if(mean[i]>mean[peak])peak=i;
    let total=0;
    for(let i=peak-4;i<=peak+4;i++)total+=mean[i];
    const background=[];
    for(let i=expected-28;i<=expected+28;i++)if(Math.abs(i-expected)>10)background.push(mean[i]);
    background.sort((a,b)=>a-b);
    const noise=background[background.length>>1]*9;
    const signal=total-noise;
    const margin=signal>0?db(signal/Math.max(noise,1e-30)):null;
    const detected=margin!==null&&margin>=12&&signal>=1;
    return {offsetHz,detected,marginDb:Number.isFinite(margin)?margin:null,
      observedOffsetHz:detected?(peak-size/2)*binHz:null,power:detected?signal:null};
  });
  const anchors=[tones[8],tones[9]];
  if(anchors.some(tone=>!tone.detected))
    throw Error('Faltam os tons de referência em −5% e +5% da taxa. Use a grade de referência com níveis iguais.');
  const referenceDb=(db(anchors[0].power)+db(anchors[1].power))/2;
  for(const tone of tones){
    tone.relativeDb=tone.detected?db(tone.power)-referenceDb:null;
    delete tone.power;
  }
  if(anchors.some(tone=>tone.relativeDb < -thresholdDb))
    throw Error('Os dois tons centrais divergem além do limite escolhido. Confira o nível de referência e os ganhos.');

  const edge=side=>{
    const sideTones=tones.filter(tone=>Math.sign(tone.offsetHz)===side);
    if(side<0)sideTones.reverse();
    let inner=sideTones[0];
    for(const outer of sideTones.slice(1)){
      if(!outer.detected)return {state:'missing-tone',innerHz:inner.offsetHz,outerHz:outer.offsetHz,estimateHz:null};
      if(outer.relativeDb < -thresholdDb){
        const fraction=(-thresholdDb-inner.relativeDb)/(outer.relativeDb-inner.relativeDb);
        return {state:'bracketed',innerHz:inner.offsetHz,outerHz:outer.offsetHz,
          estimateHz:inner.offsetHz+fraction*(outer.offsetHz-inner.offsetHz)};
      }
      inner=outer;
    }
    return {state:'at-grid-limit',innerHz:inner.offsetHz,outerHz:null,estimateHz:null};
  };
  const lower=edge(-1),upper=edge(1);
  return {thresholdDb,binHz,samples:passbandSampleCount,tones,lower,upper,
    verifiedSpanHz:upper.innerHz-lower.innerHz,
    estimatedWidthHz:lower.estimateHz===null||upper.estimateHz===null?null:upper.estimateHz-lower.estimateHz};
}
