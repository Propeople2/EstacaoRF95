import {fftSpectrum} from './signal.js';

const size=2048;
export class CarrierTracker{
  constructor(rate,center,target,boundary){
    this.step=rate/size;this.rate=rate;this.center=center;this.target=target;
    if(![rate,center,target,boundary].every(Number.isFinite)||rate<=0||Math.abs(target-center)>rate/2-8*this.step)
      throw Error('Escolha uma portadora dentro da janela I/Q com margem de oito bins.');
    this.boundary=boundary;this.band=target<boundary?'A':'B';this.last=target;this.streak=0;
    this.candidate=null;this.hold=0;
  }
  measure(iq,offset=0){
    if(iq.length/2-offset<size)throw Error('São necessárias 2048 amostras I/Q por medição.');
    // Estimate DC before windowing so its Hann sidelobes cannot capture the tracker.
    // A stationary tone exactly at zero IF is indistinguishable from receiver bias.
    const block=this.scratch??=new Float64Array(2*size);
    let mi=0,mq=0;
    for(let k=0;k<size;k++){
      mi+=iq[2*(offset+k)];mq+=iq[2*(offset+k)+1];
    }
    mi/=size;mq/=size;
    for(let k=0;k<size;k++){
      block[2*k]=iq[2*(offset+k)]-mi;block[2*k+1]=iq[2*(offset+k)+1]-mq;
    }
    const levels=fftSpectrum(block,size,0),bin=size/2+(this.last-this.center)/this.step;
    // Stabilize inclusive FFT-bin limits after converting absolute Hz to fractional bins.
    const fuzz=16*Number.EPSILON*Math.max(size,Math.abs(this.center)/this.step);
    const lo=Math.max(1,Math.ceil(bin-4-fuzz)),hi=Math.min(size-2,Math.floor(bin+4+fuzz));
    const noise=levels.slice().sort((a,b)=>a-b)[size/2];
    let peak=null,distance=Infinity;
    for(let i=lo;i<=hi;i++){
      if(levels[i]<Math.max(-65,noise+15)||levels[i]<=levels[i-1]||levels[i]<levels[i+1])continue;
      const d=Math.abs(i-bin);
      if(d<distance){distance=d;peak=i;}
    }
    if(peak===null){
      this.streak=0;this.candidate=null;this.hold=0;
      return {state:'Perdida',hz:null,band:this.band};
    }
    const a=levels[peak-1],b=levels[peak],c=levels[peak+1];
    const fraction=Math.max(-.5,Math.min(.5,(a-c)/(2*(a-2*b+c))||0));
    const hz=this.center+(peak+fraction-size/2)*this.step;
    if(this.candidate===null||Math.abs(this.candidate-hz)>3*this.step)this.streak=0;
    this.candidate=hz;this.streak++;
    if(this.streak<2){this.hold=0;return {state:'Adquirindo',hz:null,band:this.band};}
    this.last=hz;
    const crossed=this.band==='A'?hz>this.boundary+2*this.step:hz<this.boundary-2*this.step;
    this.hold=crossed?this.hold+1:0;
    if(this.hold>=3){this.band=this.band==='A'?'B':'A';this.hold=0;}
    return {state:'Travada',hz,band:this.band};
  }
}

export function trackCapture(c,target,boundary){
  const center=Math.round(c.frequency*1e6),tracker=new CarrierTracker(c.rate,center,target,boundary);
  const count=Math.floor(c.iq.length/(2*size));
  if(!count||c.iq.length%2||c.iq.length>512*2*size)throw Error('Recorte entre 2048 e 1048576 amostras I/Q.');
  const iq=new Int8Array(count*2*size),frames=[];
  let phase=0;
  for(let frame=0;frame<count;frame++){
    const start=frame*size,record=tracker.measure(c.iq,start);
    frames.push({...record,firstSample:(c.firstSample??0)+start});
    if(record.hz===null)continue;
    const delta=2*Math.PI*(record.hz-target)/c.rate;
    for(let j=start;j<start+size;j++){
      const i=c.iq[2*j],q=c.iq[2*j+1],co=Math.cos(phase),si=Math.sin(phase);
      iq[2*j]=Math.max(-128,Math.min(127,Math.round(i*co+q*si)));
      iq[2*j+1]=Math.max(-128,Math.min(127,Math.round(q*co-i*si)));
      phase=(phase+delta)%(2*Math.PI);
    }
  }
  return {iq,report:{source:c.source,time:c.time,center,rate:c.rate,target,boundary,frames,unusedSamples:c.iq.length/2-count*size}};
}
