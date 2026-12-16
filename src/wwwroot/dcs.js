export function dcsCodeword(code){
  if(!/^[0-7]{3}$/.test(code))throw new Error('Use três dígitos octais no DCS.');
  const data=0x800|Number.parseInt(code,8);
  const reverse=(value,width)=>{
    let word=0;
    for(let bit=0;bit<width;bit++)word=(word<<1)|((value>>bit)&1);
    return word;
  };
  // The serial order starts at bit 1. Divide the reversed data by the reciprocal of the Golay polynomial.
  let parity=reverse(data,12)<<11;
  for(let bit=22;bit>=11;bit--)if(parity&(1<<bit))parity^=0xae3<<(bit-11);
  return (reverse(parity,11)<<12)|data;
}

export function createDcsDetector(rate,code,inverted=false){
  const expected=dcsCodeword(code);
  const decimation=Math.max(1,Math.round(rate/2400));
  const bitStep=134.4*decimation/rate;
  const lowpass=1-Math.exp(-2*Math.PI*230/rate);
  const centreAlpha=1-Math.exp(-2*Math.PI*2.5*decimation/rate);
  const holdSamples=Math.round(.32*rate);
  const phases=Array.from({length:8},(_,index)=>({clock:index/8,word:0,bits:0,match:-100}));
  let first=0,second=0,centre=0,sample=0,tick=0,last=-Infinity;
  function push(value){
    first+=lowpass*(value-first);
    second+=lowpass*(first-second);
    sample++;
    if(++tick<decimation)return sample-last<=holdSamples;
    tick=0;
    centre+=centreAlpha*(second-centre);
    const recovered=second-centre;
    const bit=Number((inverted?-recovered:recovered)>0);
    for(const phase of phases){
      phase.clock+=bitStep;
      if(phase.clock<1)continue;
      phase.clock-=1;
      phase.word=(phase.word>>>1)|(bit<<22);
      phase.bits++;
      const errors=phase.word^expected;
      if(phase.bits>=23&&(errors&(errors-1))===0){
        if(phase.bits-phase.match===23)last=sample;
        phase.match=phase.bits;
      }
    }
    return sample-last<=holdSamples;
  }
  return {push,get locked(){return sample-last<=holdSamples;}};
}
