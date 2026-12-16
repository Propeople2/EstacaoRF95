const rate=48000,baud=1200,samplesPerSymbol=rate/baud;
const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
const modes={
  BPSK:{axes:1,width:1,ordered:[0,1],power:1},
  QPSK:{axes:2,width:1,ordered:[0,1],power:2},
  'QAM-16':{axes:2,width:2,ordered:[0,1,3,2],power:10},
  'QAM-64':{axes:2,width:3,ordered:[0,1,3,2,6,7,5,4],power:42}
};
const differingBits=[0,1,1,2,1,2,2,3];

export function simulateChannel(frequency,{mode='BPSK',count=900,snr=0,offset=0,ppm=0,carrier=true,clock=true,
  seed=95,iqGain=0,iqSkew=0,frameSize=0}={}){
  const {axes,width,ordered,power}=modes[mode]??modes.BPSK;
  const length=clamp(Math.round(count),64,1500);
  const alignment=1+ppm/1e6;
  const constellation=new Array(length);
  const amplitude=.45/Math.sqrt(power);
  const deviation=.45/Math.sqrt(2*10**(snr/10));
  const maximum=ordered.length-1;
  const decision=sample=>clamp(Math.round((sample/amplitude+maximum)/2),0,maximum);
  let prbs=(seed&0x7fff)||1;
  const bit=()=>{
    const value=prbs&1;
    prbs=(prbs>>>1)|(((prbs^(prbs>>>1))&1)<<14);
    return value;
  };
  const level=()=>{
    let code=0;
    for(let index=0;index<width;index++)code=(code<<1)|bit();
    return ordered.indexOf(code);
  };
  for(let symbol=0;symbol<length;symbol++){
    const i=level(),q=axes===2?level():0;
    constellation[symbol]={i,q,real:(2*i-maximum)*amplitude,imag:axes===2?(2*q-maximum)*amplitude:0};
  }
  let random=seed|0;
  const next=()=>{
    random=Math.imul(random,1664525)+1013904223|0;
    return ((random>>>0)+1)/4294967297;
  };
  const iq=new Int8Array(Math.ceil(length*samplesPerSymbol/alignment)*2);
  let clips=0;
  const pack=value=>{
    const rounded=Math.round(value*128);
    if(rounded>127||rounded<-128)clips++;
    return clamp(rounded,-128,127);
  };
  const rotation=2*Math.PI*offset/rate;
  const gain=10**(iqGain/20),skew=iqSkew*Math.PI/180,cosSkew=Math.cos(skew),sinSkew=Math.sin(skew);
  for(let index=0;index<iq.length/2;index++){
    const symbol=Math.min(length-1,Math.floor(index*alignment/samplesPerSymbol));
    const {real,imag}=constellation[symbol];
    const cosine=Math.cos(rotation*index),sine=Math.sin(rotation*index);
    const radius=deviation*Math.sqrt(-2*Math.log(next())),noiseAngle=2*Math.PI*next();
    const i=real*cosine-imag*sine,q=real*sine+imag*cosine;
    iq[index*2]=pack(i+radius*Math.cos(noiseAngle));
    iq[index*2+1]=pack(gain*(q*cosSkew+i*sinSkew)+radius*Math.sin(noiseAngle));
  }

  const points=[],pointStride=Math.ceil(length/420);
  let received=0,errors=0,errorEnergy=0,referenceEnergy=0,failedFrames=0,frameErrors=0;
  for(let symbol=0;symbol<length;symbol++){
    const factor=clock?alignment:1;
    const start=Math.ceil((symbol+.25)*samplesPerSymbol/factor);
    const end=Math.floor((symbol+.75)*samplesPerSymbol/factor);
    if(end>iq.length/2)break;
    let real=0,imag=0;
    for(let index=start;index<end;index++){
      const angle=carrier?rotation*index:0;
      const i=iq[index*2]/128,q=iq[index*2+1]/128;
      real+=i*Math.cos(angle)+q*Math.sin(angle);
      imag+=q*Math.cos(angle)-i*Math.sin(angle);
    }
    real/=end-start;imag/=end-start;
    const {i,q,real:refI,imag:refQ}=constellation[symbol];
    const symbolErrors=differingBits[ordered[decision(real)]^ordered[i]]+
      (axes===2?differingBits[ordered[decision(imag)]^ordered[q]]:0);
    errors+=symbolErrors;
    if(frameSize){
      frameErrors+=symbolErrors;
      if((symbol+1)%frameSize===0){
        failedFrames+=Number(frameErrors>0);
        frameErrors=0;
      }
    }
    errorEnergy+=(real-refI)**2+(imag-refQ)**2;
    referenceEnergy+=refI**2+refQ**2;
    if(symbol%pointStride===0)points.push([real,imag]);
    received++;
  }
  const bits=received*axes*width;
  const frames=frameSize?Math.floor(length/frameSize):0;
  const erasedFrames=frameSize?frames-Math.floor(received/frameSize):0;
  const levels=ordered.map((_,i)=>(2*i-maximum)*amplitude);
  const reference=levels.flatMap(i=>axes===2?levels.map(q=>[i,q]):[[i,0]]);
  return {capture:{iq,rate,frequency,source:'Simulação · Canal '+mode,time:new Date().toISOString(),
    setup:'Ruído '+snr+' dB · portadora '+offset+' Hz · relógio '+ppm+' ppm'},
    points,bits,errors,ber:errors/Math.max(1,bits),evm:referenceEnergy?Math.sqrt(errorEnergy/referenceEnergy):null,
    clips,received,errorEnergy,referenceEnergy,reference,pointStride,baud,
    ...(frameSize?{frames,failedFrames,erasedFrames}:{})};
}
