import {fftSpectrum} from './signal.js';

const tau=2*Math.PI;

// Estimate the periodicity of transition energy at multiple time scales.
// The difference of two adjacent intervals is centered at j*stride.
function edgeClock(phase,stride,integral,levels){
  const n=Math.min(8192,2**Math.floor(Math.log2(phase.length/stride)));
  if(n<512)return;
  const iq=new Float32Array(n*2);
  let sum=0;
  const radius=Math.floor(stride*.44);
  const smooth=i=>(integral[i+radius+1]-integral[i-radius])/(2*radius+1);
  const bias=2*(phase[n*stride-1]-phase[0])/n;
  for(let j=2;j<n-1;j++){
    const i=j*stride;
    const diff=smooth(i+stride)-smooth(i-stride);
    const v=levels?diff-bias:smooth(i+stride)-2*smooth(i)+smooth(i-stride);
    sum+=(iq[2*j]=v*v);
  }
  if(sum/n<1e-5)return;
  for(let j=0;j<n;j++)iq[2*j]-=sum/n;
  const power=fftSpectrum(iq,n,0,true),mid=n/2;
  const lo=Math.max(74,n>>4),hi=Math.floor(n*.34);
  let best=lo,background=0;
  for(let k=lo;k<=hi;k++){
    if(power[mid+k]>power[mid+best])best=k;
    background+=power[mid+k];
  }
  const peak=power[mid+best];
  if(!(peak>15*background/(hi-lo+1)))return;
  const a=Math.log(power[mid+best-1]),b=Math.log(peak),c=Math.log(power[mid+best+1]);
  const delta=.5*(a-c)/(a+c-2*b);
  if(!Number.isFinite(delta)||Math.abs(delta)>.5)return;
  const omega=tau*(best+delta)/n;
  let x=0,y=0;
  for(let j=0;j<n;j++){
    x+=iq[2*j]*Math.cos(omega*j);
    y+=iq[2*j]*Math.sin(omega*j);
  }
  if(Math.hypot(x,y)<.063*sum)return;
  if(levels){x=-x;y=-y;}
  const period=tau*stride/omega;
  return {period,start:period*(1+Math.atan2(y,x)/tau),end:n*stride};
}

// Integrate the discriminator over the symbol interior. Measure edge
// rounding only on transitions flanked by two stable states on either side.
function checkClock(phase,clock,rate,integral){
  const {period,start,end}=clock;
  if(period<7||rate/period>200000)return;
  const count=Math.floor((end-start)/period);
  if(count<80)return;
  const radius=Math.floor(period*.07);
  function at(t){
    const i=Math.floor(t);
    const k=i+radius+1,l=i-radius;
    return (integral[k]-integral[l]+(t-i)*(phase[k]-phase[l]))/(2*radius+1);
  }
  const centers=new Float64Array(count);
  for(let j=0;j<count;j++){
    const t=start+j*period;
    centers[j]=(at(t+.84*period)-at(t+.16*period))/.68;
  }
  const sorted=centers.slice().sort();
  const center=(sorted[Math.floor(count*.18)]+sorted[Math.floor(count*.82)])/2;
  const states=centers.map(x=>x>center?1:-1);
  const patterns=new Uint32Array(8);
  let hi=0,lo=0,edges=0;
  for(let j=1;j<count-1;j++){
    const k=(states[j-1]+1)*2+states[j]+1+(states[j+1]+1)/2;
    patterns[k]++;
    if(k===0)lo+=centers[j];
    if(k===7)hi+=centers[j];
    if(states[j-1]!==states[j])edges++;
  }
  if(Math.min(...patterns)<Math.max(4,count*.025)||edges<count*.2||edges>count*.78)return;
  hi/=patterns[7];lo/=patterns[0];
  const half=(hi-lo)/2,mid=(hi+lo)/2;
  if(!(half>.32&&half<9))return;
  let residual=0,agreements=0;
  const transitions=[];
  for(let j=1;j<count-2;j++){
    const bit=states[j],level=(centers[j]-mid)*bit/half;
    if(level>.10&&level<1.5)agreements++;
    if(bit===states[j-1]&&bit===states[j+1])residual+=(level-1)**2;
    if(bit===states[j-1]&&bit!==states[j+1]&&states[j+1]===states[j+2]){
      const t=start+(j+1)*period;
      // Symmetric phase difference cancels carrier offset and averages both polarities.
      transitions.push(bit*(2*at(t)-at(t-.5*period)-at(t+.5*period))/half);
    }
  }
  const rms=Math.sqrt(residual/(patterns[0]+patterns[7]));
  if(rms>.23||agreements/(count-3)<.84||transitions.length<8)return;
  transitions.sort((a,b)=>a-b);
  const trim=Math.floor(transitions.length*.1);
  const middle=transitions.slice(trim,-trim);
  const edge=middle.reduce((a,b)=>a+b,0)/middle.length;
  const scatter=Math.sqrt(middle.reduce((a,b)=>a+(b-edge)**2,0)/middle.length);
  if(scatter>.23||edge<.19||edge>1.12)return;
  const baud=rate/period;
  const family=edge<.79?'GFSK':edge>.87?'FSK':null;
  if(!family)return;
  return {family,baud,symbols:count,lowHz:lo*baud/tau,highHz:hi*baud/tau,
    edgeRatio:edge,transitions:transitions.length,plateauRms:rms};
}

export function fskShape(iq,rate){
  const n=Math.min(65536,iq.length/2);
  if(n<2048)return;
  const phase=new Float64Array(n);
  for(let j=1;j<n;j++){
    const i=2*j,x=iq[i-2],y=iq[i-1],a=iq[i],b=iq[i+1];
    phase[j]=phase[j-1]+Math.atan2(x*b-y*a,x*a+y*b);
  }
  const integral=new Float64Array(n+1);
  for(let i=0;i<n;i++)integral[i+1]=integral[i]+phase[i];
  for(const levels of [true,false])for(let stride=2;stride*512<=n;stride*=2){
    const clock=edgeClock(phase,stride,integral,levels);
    const fit=clock&&checkClock(phase,clock,rate,integral);
    if(fit)return fit;
  }
}

