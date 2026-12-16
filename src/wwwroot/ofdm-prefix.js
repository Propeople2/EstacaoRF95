const tau=2*Math.PI;
const maximumPairs=196608;

export function prefixWindow(capture,position){
  const count=Math.min(capture.iq.length/2,maximumPairs);
  const offset=Math.round((capture.iq.length/2-count)*Math.max(0,Math.min(1,position)));
  return {iq:capture.iq.slice(offset*2,(offset+count)*2),rate:capture.rate,
    firstSample:(capture.firstSample??0)+offset};
}

function foldPrefix(iq,size,prefix){
  const period=size+prefix,count=iq.length/2;
  const sums=new Float64Array(period*4),visits=new Uint32Array(period);
  let re=0,im=0,left=0,right=0;
  for(let index=0;index<count-size;index++){
    const next=index*2,partner=next+size*2;
    const i=iq[next],q=iq[next+1],ni=iq[partner],nq=iq[partner+1];
    re+=i*ni+q*nq;im+=i*nq-q*ni;
    left+=i*i+q*q;right+=ni*ni+nq*nq;
    if(index>=prefix){
      const old=next-prefix*2,oldPartner=partner-prefix*2;
      const a=iq[old],b=iq[old+1],c=iq[oldPartner],d=iq[oldPartner+1];
      re-=a*c+b*d;im-=a*d-b*c;
      left-=a*a+b*b;right-=c*c+d*d;
    }
    if(index<prefix-1||left<prefix*12||right<prefix*12)continue;
    const at=(index+1-prefix)%period;
    visits[at]++;
    sums[at*4]+=re;sums[at*4+1]+=im;
    sums[at*4+2]+=left;sums[at*4+3]+=right;
  }
  const coherence=Array.from(visits,(count,at)=>{
    if(count<6)return null;
    const index=at*4;
    return Math.min(1,Math.hypot(sums[index],sums[index+1])/Math.sqrt(sums[index+2]*sums[index+3]));
  });
  return {coherence,sums};
}

function validatePrefix(iq,size,prefix,phase,expectedAngle){
  let checked=0,confirmed=0;
  for(let start=phase;start+size+prefix<=iq.length/2;start+=size+prefix){
    let re=0,im=0,a=0,b=0;
    for(let i=start;i<start+prefix;i++){
      const x=iq[2*i],y=iq[2*i+1],u=iq[2*(i+size)],v=iq[2*(i+size)+1];
      re+=x*u+y*v;im+=x*v-y*u;
      a+=x*x+y*y;b+=u*u+v*v;
    }
    if(a<prefix*12||b<prefix*12)continue;
    checked++;
    if(Math.hypot(re,im)/Math.sqrt(a*b)>=.72&&Math.cos(Math.atan2(im,re)-expectedAngle)>=.75)confirmed++;
  }
  return {checked,confirmed};
}

// Weak terrestrial TV: test only a requested ISDB-T timing, after the
// ordinary per-symbol detector has failed. Accumulate the complex lag BEFORE
// taking its magnitude. A constant lag (e.g. a tone) is not a cyclic prefix.
function cyclicPeak(re,im,prefix,power){
  const period=re.length,coherence=new Float64Array(period);
  let x=0,y=0;
  for(let i=0;i<period;i++){x+=re[i];y+=im[i];}
  x*=-prefix/period;y*=-prefix/period;
  const scale=period/(power*prefix);
  let phase=0,peak=0,angle=0;
  for(let i=0;i<period+prefix-1;i++){
    x+=re[i%period];y+=im[i%period];
    const at=i+1-prefix;
    if(at<0)continue;
    const v=coherence[at]=Math.hypot(x,y)*scale;
    if(v>peak){peak=v;phase=at;angle=Math.atan2(y,x);}
    x-=re[at];y-=im[at];
  }
  return {phase,peak,angle,coherence,median:coherence.slice().sort()[period>>1]};
}

function weakTvPrefix(iq,rate,firstSample,size,prefix){
  if(iq.length%2||!Number.isFinite(rate)||rate<6e6||!Number.isInteger(size)||size>8192||
    ![1,2,4].some(m=>Math.abs(rate*.000252*m-size)<=.01)||
    ![4,8,16,32].includes(size/prefix)||!Number.isInteger(prefix))return null;
  const period=size+prefix,pairs=iq.length/2,blocksChecked=4;
  // Leave room for initial receiver settling on long captures. Use only
  // complete periods so every lag is given the same weight, including wrap.
  const skip=Math.min(Math.floor(rate*.015),Math.max(0,pairs-size-32*period));
  const checked=Math.floor((pairs-skip-size)/period);
  if(checked<32)return null;
  const re=new Float64Array(period),im=new Float64Array(period),blocks=[];
  let power=0;
  for(let part=0;part<blocksChecked;part++){
    const from=Math.floor(part*checked/blocksChecked),until=Math.floor((part+1)*checked/blocksChecked);
    const left=2*(skip+from*period),right=2*(skip+until*period),count=until-from;
    let x=0,y=0;
    for(let j=left;j<right;j+=2){x+=iq[j];y+=iq[j+1];}
    x/=count*period;y/=count*period;
    const real=new Float64Array(period),imag=new Float64Array(period);
    let energy=0;
    for(let j=left;j<right;){
      for(let k=0;k<period;k++,j+=2){
        const a=iq[j]-x,b=iq[j+1]-y,c=iq[j+size*2]-x,d=iq[j+size*2+1]-y;
        real[k]+=a*c+b*d;imag[k]+=a*d-b*c;
        energy+=a*a+b*b;
      }
    }
    if(!(energy>0))return null;
    power+=energy;
    for(let k=0;k<period;k++){re[k]+=real[k];im[k]+=imag[k];}
    blocks.push({...cyclicPeak(real,imag,prefix,energy),count});
  }
  const {phase,angle,peak,median,coherence}=cyclicPeak(re,im,prefix,power);
  if(peak<Math.max(.06,8/Math.sqrt(checked*prefix))||peak<3*median)return null;
  let confirmed=0,blocksConfirmed=0;
  for(const b of blocks){
    const delta=Math.abs(b.phase-phase);
    if(Math.min(delta,period-delta)>prefix/4||Math.cos(b.angle-angle)<.85||
      b.peak<Math.max(.04,5/Math.sqrt(b.count*prefix),2.5*b.median))continue;
    confirmed+=b.count;blocksConfirmed++;
  }
  if(blocksConfirmed<3)return null;
  // Start the FFT slightly inside the guard to tolerate delayed paths.
  const advance=Math.min(Math.floor(prefix/4),Math.floor(size/100));
  const start=skip+(phase-advance+period)%period;
  return {method:'coherent-fold',size,prefix,phase:(skip+phase)%period,peak,median,confirmed,checked,
    blocksChecked,blocksConfirmed,advance,coherence:Array.from(coherence,(_,k)=>coherence[(k+period-skip%period)%period]),spacingHz:rate/size,
    residualHz:angle*rate/(tau*size),symbolHz:rate/period,
    firstSample:firstSample+start,sampleCount:pairs,alternatives:[]};
}

export function inspectOfdmPrefix({iq,rate,firstSample=0},useful=null,guard=null){
  const lengths=useful===null?[64,128,256,512,1024,2048]:[useful];
  const candidates=[];
  for(const size of lengths){
    if(!Number.isInteger(size)||size<32||size>8192)continue;
    const prefixes=guard===null?[size/4,size/8,size/16,size/32]:[guard];
    for(const prefix of prefixes){
      if(!Number.isInteger(prefix)||prefix<4||prefix>size/2||iq.length/2<7*(size+prefix))continue;
      const {coherence,sums}=foldPrefix(iq,size,prefix);
      const valid=coherence.filter(Number.isFinite).sort((a,b)=>a-b);
      const median=valid[Math.floor(valid.length/2)];
      let phase=0;
      for(let i=1;i<coherence.length;i++)if((coherence[i]??-1)>(coherence[phase]??-1))phase=i;
      const peak=coherence[phase];
      if(peak===null||peak<.78||median>.55||peak-median<.36)continue;
      const angle=Math.atan2(sums[phase*4+1],sums[phase*4]);
      const {confirmed,checked}=validatePrefix(iq,size,prefix,phase,angle);
      if(checked<6||confirmed/checked<.72)continue;
      candidates.push({size,prefix,phase,peak,median,confirmed,checked,coherence,
        score:(peak-median)*confirmed/checked,spacingHz:rate/size,
        residualHz:angle*rate/(tau*size),symbolHz:rate/(size+prefix),
        firstSample:firstSample+phase,sampleCount:iq.length/2});
    }
  }
  candidates.sort((a,b)=>b.score-a.score||b.confirmed-a.confirmed);
  const [best]=candidates;
  if(!best)return weakTvPrefix(iq,rate,firstSample,useful,guard);
  const {score,...result}=best;
  return {...result,alternatives:candidates.slice(1,5).map(({size,prefix,peak})=>({size,prefix,peak}))};
}
