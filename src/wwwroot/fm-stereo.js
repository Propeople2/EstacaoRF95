function biquad(rate,frequency,q,notch=false){
  const angle=2*Math.PI*frequency/rate;
  const cosine=Math.cos(angle);
  const alpha=Math.sin(angle)/(2*q);
  const scale=1/(1+alpha);
  const b0=notch?scale:(1-cosine)*scale/2;
  const b1=notch?-2*cosine*scale:2*b0;
  const a1=-2*cosine*scale,a2=(1-alpha)*scale;
  let delay1=0,delay2=0;
  return value=>{
    const output=b0*value+delay1;
    delay1=b1*value-a1*output+delay2;
    delay2=b0*value-a2*output;
    return output;
  };
}

function audioLowpass(rate,cutoff){
  const first=biquad(rate,cutoff,.541196);
  const second=biquad(rate,cutoff,1.306563);
  return value=>second(first(value));
}

export function stereoMultiplex(rate,cutoff,deemphasis,removeBass,separation=1){
  const sumFilter=audioLowpass(rate,cutoff);
  const diffFilter=audioLowpass(rate,cutoff);
  const pilotNotch=biquad(rate,19000,9,true);
  const step=2*Math.PI*19000/rate;
  const cosineStep=Math.cos(step),sineStep=Math.sin(step);
  const pilotAlpha=1-Math.exp(-2*Math.PI*145/rate);
  const deemphasisAlpha=deemphasis>0?1-Math.exp(-1e6/(deemphasis*rate)):1;
  const dcAlpha=1-Math.exp(-2*Math.PI*(removeBass?250:15)/rate);
  const blendAlpha=1-Math.exp(-1/(.032*rate));
  const normalized=rate/(2*Math.PI*75000*.6);
  // Reject broadband fluctuations whose 19 kHz phase wanders within a block.
  const block=Math.max(1,Math.round(rate*.04));
  let ticks=0,iSum=0,qSum=0,powerSum=0,good=0;
  let cosine=1,sine=0,count=0;
  let firstI=0,firstQ=0,secondI=0,secondQ=0,pilotI=0,pilotQ=0;
  let sumDc=0,diffDc=0,sumOutput=0,diffOutput=0,blend=0;
  const result={left:0,right:0,pilot:0,locked:false,separation:0,process};

  function process(value){
    firstI+=pilotAlpha*(value*sine-firstI);
    firstQ+=pilotAlpha*(value*cosine-firstQ);
    secondI+=pilotAlpha*(firstI-secondI);
    secondQ+=pilotAlpha*(firstQ-secondQ);
    pilotI+=pilotAlpha*(secondI-pilotI);
    pilotQ+=pilotAlpha*(secondQ-pilotQ);
    const pilotPower=pilotI*pilotI+pilotQ*pilotQ;
    const pilot=2*Math.sqrt(pilotPower)*normalized;
    iSum+=pilotI;qSum+=pilotQ;powerSum+=pilotPower;
    if(++ticks===block){
      const vectorPower=iSum*iSum+qSum*qSum;
      const coherent=vectorPower>.55*block*powerSum&&2*Math.sqrt(vectorPower)*normalized/block>.025;
      good=coherent?Math.min(2,good+1):0;
      ticks=iSum=qSum=powerSum=0;
    }
    // 38 kHz rises at each zero crossing of the recovered 19 kHz sine.
    const phaseSine=sine*pilotI+cosine*pilotQ;
    const phaseCosine=cosine*pilotI-sine*pilotQ;
    const sideband=pilot>.02?4*phaseSine*phaseCosine/pilotPower:0;
    const clean=pilotNotch(value);
    const sum=sumFilter(clean);
    const diff=diffFilter(clean*sideband);
    sumDc+=dcAlpha*(sum-sumDc);
    diffDc+=dcAlpha*(diff-diffDc);
    sumOutput+=deemphasisAlpha*(sum-sumDc-sumOutput);
    diffOutput+=deemphasisAlpha*(diff-diffDc-diffOutput);
    const desired=good===2?Math.max(0,Math.min(1,(pilot-.025)/.035)):0;
    blend+=blendAlpha*(desired-blend);
    if(!desired&&blend<1e-5)blend=0;
    const width=blend*separation;
    result.left=sumOutput+diffOutput*width;
    result.right=sumOutput-diffOutput*width;
    result.separation=width;
    result.pilot=pilot;
    result.locked=blend>.7;

    const nextCosine=cosine*cosineStep-sine*sineStep;
    sine=sine*cosineStep+cosine*sineStep;
    cosine=nextCosine;
    if(++count===4096){
      const length=Math.hypot(cosine,sine);
      cosine/=length;sine/=length;count=0;
    }
  }
  return result;
}
