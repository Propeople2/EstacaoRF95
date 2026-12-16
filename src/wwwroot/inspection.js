import {clamp,inspectIQ} from './signal.js';

export function envelopeAlignment(selected,reference,position,referencePosition,requestedMs){
  const totalMs=capture=>capture.iq.length/(2*capture.rate)*1000;
  const duration=Math.min(totalMs(selected),totalMs(reference),requestedMs);
  const points=Math.min(512,Math.floor(duration*Math.min(selected.rate,reference.rate)/1000));
  if(points<128)return null;
  const a=inspectIQ(selected,position,duration,points).envelope;
  const b=inspectIQ(reference,referencePosition,duration,points).envelope;
  const maxLag=Math.floor(points/4),scores=[];
  for(let lag=-maxLag;lag<=maxLag;lag++){
    const first=Math.max(0,-lag),end=Math.min(points,points-lag),count=end-first;
    let x=0,y=0,xx=0,yy=0,xy=0;
    for(let i=first;i<end;i++){
      const sample=a[i],other=b[i+lag];
      x+=sample;y+=other;xx+=sample*sample;yy+=other*other;xy+=sample*other;
    }
    const varianceX=xx-x*x/count,varianceY=yy-y*y/count;
    if(varianceX/count<.000025||varianceY/count<.000025)continue;
    const correlation=(xy-x*y/count)/Math.sqrt(varianceX*varianceY);
    scores.push({lag,correlation});
  }
  scores.sort((a,b)=>b.correlation-a.correlation||Math.abs(a.lag)-Math.abs(b.lag));
  const best=scores[0];
  if(!best||best.correlation<.8)return null;
  const adjacent=Math.ceil(points/100);
  const alternate=scores.find(item=>Math.abs(best.lag-item.lag)>adjacent);
  if(alternate&&best.correlation-alternate.correlation<.04)return null;
  return {lagMs:best.lag*duration/points,score:best.correlation,duration,points};
}

export function envelopeTemplate(iq,firstSample,sampleCount){
  const stride=Math.max(1,Math.floor(sampleCount/96));
  const count=Math.floor(sampleCount/stride);
  if(count<32||firstSample+sampleCount>iq.length/2)return null;
  const pattern=bucketEnvelope(iq,firstSample,stride,count);
  const mean=pattern.reduce((total,value)=>total+value,0)/count;
  let energy=0;
  for(let i=0;i<count;i++){
    pattern[i]-=mean;
    energy+=pattern[i]**2;
  }
  return energy/count>=.000025?{pattern,energy,stride}:null;
}

function bucketEnvelope(iq,start,stride,count){
  const envelope=new Float32Array(count);
  for(let bucket=0;bucket<count;bucket++){
    let power=0;
    const first=start+bucket*stride;
    for(let i=first*2;i<(first+stride)*2;i+=2)power+=iq[i]**2+iq[i+1]**2;
    envelope[bucket]=Math.sqrt(power/stride)/128;
  }
  return envelope;
}

export function inspectSignalDynamics({iq,rate},first,end){
  const count=end-first;
  if(!Number.isInteger(first)||!Number.isInteger(end)||first<0||end>iq.length/2||count<128)
    throw new Error('Selecione pelo menos 128 pares I/Q válidos em A/B.');
  const stride=Math.ceil(count/1024),envelope=bucketEnvelope(iq,first,stride,Math.floor(count/stride));
  const phase=[],frequency=[],values=[];
  const usable=(i,q)=>i!==-128&&i!==127&&q!==-128&&q!==127&&i*i+q*q>=16;
  for(let sample=first+1;sample<end;sample+=stride){
    const i=iq[2*sample],q=iq[2*sample+1],pi=iq[2*sample-2],pq=iq[2*sample-1];
    phase.push(usable(i,q)?Math.atan2(q,i)*180/Math.PI:null);
    const hz=usable(i,q)&&usable(pi,pq)?Math.atan2(pi*q-pq*i,pi*i+pq*q)*rate/(2*Math.PI):null;
    frequency.push(hz);
    if(hz!==null)values.push(hz);
  }
  values.sort((a,b)=>a-b);
  const quantile=fraction=>values[Math.round((values.length-1)*fraction)];
  const deviation=values.length>=8?{medianHz:quantile(.5),lowHz:quantile(.05),highHz:quantile(.95)}:null;
  const correlation=[];
  for(let lag=0;lag<=Math.floor(envelope.length/3);lag++){
    const n=envelope.length-lag;
    let x=0,y=0,xx=0,yy=0,xy=0;
    for(let index=0;index<n;index++){
      const a=envelope[index],b=envelope[index+lag];
      x+=a;y+=b;xx+=a*a;yy+=b*b;xy+=a*b;
    }
    const vx=xx-x*x/n,vy=yy-y*y/n;
    correlation.push(vx/n<.000025||vy/n<.000025?null:clamp((xy-x*y/n)/Math.sqrt(vx*vy),-1,1));
  }
  const peak=correlation.findIndex((value,index)=>index>=2&&value>=.75&&
    Number.isFinite(correlation[index-1])&&Number.isFinite(correlation[index+1])&&
    value>=correlation[index-1]&&value>correlation[index+1]);
  return {stride,phase,frequency,correlation,deviation,validFrequency:values.length,
    repeat:peak<0?null:{samples:peak*stride,ms:peak*stride*1000/rate,correlation:correlation[peak]}};
}

export const envelopeSearchBudget=(stride,sampleCount)=>Math.max(sampleCount,Math.min(4_000_000,12_000*stride));

export function envelopeSearchRanges(sampleCount,budget,{pattern,stride},whole){
  const windowSamples=pattern.length*stride;
  const size=Math.floor(budget/stride)*stride;
  const ranges=[];
  for(let firstSample=0;firstSample+windowSamples<=sampleCount;firstSample+=size-windowSamples+stride){
    const count=Math.min(sampleCount-firstSample,size);
    ranges.push({firstSample,sampleCount:count});
    if(!whole||firstSample+count===sampleCount)break;
  }
  return ranges;
}

export function selectEnvelopeHits(peaks,windowSamples){
  const selected=[];
  peaks.sort((a,b)=>b.score-a.score||a.firstSample-b.firstSample);
  for(const candidate of peaks){
    if(selected.every(hit=>Math.abs(hit.firstSample-candidate.firstSample)>=windowSamples))
      selected.push(candidate);
    if(selected.length===8)break;
  }
  return selected;
}

export function scanEnvelope(iq,{pattern,energy,stride},start=0,budget=iq.length/2,exclude=null){
  const points=pattern.length,count=Math.floor(Math.min(iq.length/2-start,budget)/stride);
  const result={firstSample:start,sampleCount:count*stride,stride,windowSamples:points*stride,hits:[]};
  if(count<points)return result;
  const envelope=bucketEnvelope(iq,start,stride,count);
  const peaks=[];
  for(let offset=0;offset+points<=count;offset++){
    const candidate=start+offset*stride;
    if(exclude&&candidate<exclude.end&&candidate+points*stride>exclude.start)continue;
    let sum=0,squares=0,product=0;
    for(let i=0;i<points;i++){
      const value=envelope[offset+i];
      sum+=value;squares+=value*value;product+=pattern[i]*value;
    }
    const variance=squares-sum*sum/points;
    if(variance/points<.000025)continue;
    const score=clamp(product/Math.sqrt(energy*variance),-1,1);
    if(score>=.85)peaks.push({firstSample:candidate,score});
  }
  result.hits=selectEnvelopeHits(peaks,result.windowSamples);
  return result;
}

export function similarEnvelopeWindows({iq},firstSample,sampleCount){
  const template=envelopeTemplate(iq,firstSample,sampleCount);
  if(!template)return null;
  const {stride}=template,samples=iq.length/2,budget=envelopeSearchBudget(stride,sampleCount);
  const boundary=Math.max(0,Math.min(samples-budget,firstSample-Math.floor((budget-sampleCount)/2)));
  const start=firstSample-Math.floor((firstSample-boundary)/stride)*stride;
  return scanEnvelope(iq,template,start,budget,{start:firstSample,end:firstSample+sampleCount});
}

export function complexAlignment(selected,reference,position,referencePosition,requestedMs){
  const {rate}=selected;
  if(rate!==reference.rate||selected.frequency!==reference.frequency)
    throw new Error('Use capturas com a mesma frequência central e taxa I/Q para alinhar a fase.');
  const samplesA=selected.iq.length/2,samplesB=reference.iq.length/2;
  const count=Math.min(samplesA,samplesB,Math.round(requestedMs*rate/1000));
  if(count<128)return null;
  const firstA=Math.round((samplesA-count)*position),firstB=Math.round((samplesB-count)*referencePosition);
  return alignComplexWindow(selected,reference,firstA,firstB,count);
}

function alignComplexWindow(selected,reference,firstA,firstB,count){
  const rate=selected.rate,samplesB=reference.iq.length/2;
  const lagLimit=Math.min(2048,Math.floor(count/4));
  const step=Math.max(1,Math.floor((count-2*lagLimit)/384));
  const pairs=[];
  let energyA=0;
  for(let i=lagLimit;i<count-lagLimit;i+=step){
    const re=selected.iq[2*(firstA+i)],im=selected.iq[2*(firstA+i)+1];
    energyA+=re*re+im*im;
    pairs.push({i,re,im});
  }
  if(energyA<pairs.length*4)return null;
  const scores=[];
  const from=Math.max(-lagLimit,-firstB),to=Math.min(lagLimit,samplesB-count-firstB);
  for(let lag=from;lag<=to;lag++){
    let real=0,imaginary=0,energyB=0;
    for(const {i,re,im} of pairs){
      const index=2*(firstB+i+lag),bI=reference.iq[index],bQ=reference.iq[index+1];
      real+=re*bI+im*bQ;imaginary+=im*bI-re*bQ;
      energyB+=bI*bI+bQ*bQ;
    }
    if(energyB<pairs.length*4)continue;
    const score=clamp(Math.hypot(real,imaginary)/Math.sqrt(energyA*energyB),0,1);
    if(score>=.81)scores.push({lag,score,phase:Math.atan2(imaginary,real)});
  }
  scores.sort((a,b)=>b.score-a.score||Math.abs(a.lag)-Math.abs(b.lag));
  const best=scores[0];
  if(!best||best.score<.86)return null;
  const alternate=scores.find(candidate=>Math.abs(best.lag-candidate.lag)>1);
  if(alternate&&best.score-alternate.score<.04)return null;
  return {lagMs:best.lag/rate*1000,lagSamples:best.lag,phaseDegrees:best.phase*180/Math.PI,
    sampleCount:count,referenceFirstSample:firstB+best.lag,score:best.score,duration:count/rate*1000};
}

export function receiverClockDrift(selected,reference,firstA,firstB){
  if(selected.rate!==reference.rate||selected.frequency!==reference.frequency)
    throw Error('Use a mesma taxa e frequência central para medir a deriva.');
  const overlap=Math.min(selected.iq.length/2-firstA,reference.iq.length/2-firstB);
  // Compare short windows across the shared interval. The search margin is in B only.
  const sampleCount=Math.min(8192,Math.floor(overlap/12));
  if(sampleCount<128)throw Error('O trecho comum é curto demais para medir a deriva.');
  const margin=Math.floor(sampleCount/4);
  const span=overlap-sampleCount-2*margin;
  const windows=[];
  for(let index=0;index<7;index++){
    const offset=margin+Math.round(index*span/6);
    const a=firstA+offset,b=firstB+offset;
    const match=alignComplexWindow(selected,reference,a,b,sampleCount);
    windows.push({firstA:a,expectedFirstB:b,firstB:match?.referenceFirstSample??null,
      lagSamples:match?.lagSamples??null,score:match?.score??null,phaseDegrees:match?.phaseDegrees??null});
  }
  const matched=windows.filter(window=>window.lagSamples!==null);
  const measuredSpan=matched.length?matched.at(-1).firstA-matched[0].firstA:0;
  const report={windows,sampleCount,lagSearchSamples:margin,matched:matched.length,spanSamples:measuredSpan,
    ppm:null,quantizationPpm:null,maxResidualSamples:null};
  if(matched.length<5||measuredSpan<span*2/3)return {...report,state:'ambiguous'};
  const mean=(key)=>matched.reduce((sum,item)=>sum+item[key],0)/matched.length;
  const center=mean('firstA'),lag=mean('lagSamples');
  let covariance=0,variance=0;
  for(const item of matched){
    const relative=item.firstA-center;
    covariance+=relative*(item.lagSamples-lag);
    variance+=relative**2;
  }
  const slope=covariance/variance;
  const maxResidualSamples=Math.max(...matched.map(item=>Math.abs(item.lagSamples-lag-slope*(item.firstA-center))));
  if(maxResidualSamples>1.5)return {...report,state:'nonlinear',maxResidualSamples};
  return {...report,state:'measured',ppm:slope*1e6,quantizationPpm:1e6/measuredSpan,maxResidualSamples};
}

export function verifyReceiverClockCorrection(selected,reference,corrected,firstSample,measurement){
  const {windows,sampleCount,lagSearchSamples}=measurement;
  const correctedReference={rate:reference.rate,frequency:reference.frequency,iq:corrected};
  const checks=[];
  for(let i=1;i<windows.length;i++){
    const left=windows[i-1],right=windows[i];
    // Leave both fitting windows out of the check, including the lag margin.
    const available=right.firstA-left.firstA-sampleCount-2*lagSearchSamples;
    const count=Math.min(sampleCount,available);
    if(count<128)continue;
    const offset=sampleCount+lagSearchSamples+Math.floor((available-count)/2);
    const firstA=left.firstA+offset,firstB=left.expectedFirstB+offset;
    const before=alignComplexWindow(selected,reference,firstA,firstB,count);
    const after=alignComplexWindow(selected,correctedReference,firstA,firstB-firstSample,count);
    checks.push({firstA,expectedFirstB:firstB,sampleCount:count,
      beforeLag:before?.lagSamples??null,afterLag:after?.lagSamples??null,
      beforeScore:before?.score??null,afterScore:after?.score??null,
      afterPhaseDegrees:after?.phaseDegrees??null});
  }
  const matched=checks.filter(item=>item.beforeLag!==null&&item.afterLag!==null);
  const result={checks,matched:matched.length,beforePpm:null,afterPpm:null,quantizationPpm:null};
  if(matched.length<4||matched.at(-1).firstA-matched[0].firstA<
      (checks.at(-1).firstA-checks[0].firstA)*2/3)return {...result,state:'insufficient'};
  const span=matched.at(-1).firstA-matched[0].firstA;
  const before=(matched.at(-1).beforeLag-matched[0].beforeLag)*1e6/span;
  const after=(matched.at(-1).afterLag-matched[0].afterLag)*1e6/span;
  const residual=matched.map(item=>item.afterLag);
  const spread=Math.max(...residual)-Math.min(...residual);
  const quantizationPpm=1e6/span;
  const state=spread<=1?'within-resolution':Math.abs(after)+quantizationPpm<Math.abs(before)?'reduced':'inconclusive';
  return {...result,state,beforePpm:before,afterPpm:after,quantizationPpm,spreadSamples:spread};
}

export function estimateEnvelopeBaud({iq,rate},position=0,maximumPairs=Math.round(rate*.24)){
  const samples=iq.length/2;
  const length=Math.min(samples,maximumPairs);
  const offset=Math.round((samples-length)*clamp(position,0,1));
  const stride=Math.max(1,Math.ceil(length/36000));
  const count=Math.floor(length/stride);
  if(count<128)return null;
  const envelope=new Float32Array(count);
  for(let index=0;index<count;index++){
    const first=offset+index*stride;
    let power=0;
    for(let sample=first;sample<first+stride;sample++){
      const i=iq[2*sample],q=iq[2*sample+1];
      power+=i*i+q*q;
    }
    envelope[index]=Math.sqrt(power/stride)/128;
  }
  const sorted=envelope.slice().sort();
  const low=sorted[Math.floor(count*.1)],high=sorted[Math.floor(count*.9)];
  if(high-low<.055||low>high*.65)return null;
  const fit=transitionRate(envelope,low,high,rate/stride);
  return fit?{...fit,firstSample:offset,sampleCount:length}:null;
}

export function estimateFskBaud({iq,rate},position=0){
  const samples=iq.length/2;
  const length=Math.min(samples,Math.round(rate*.24));
  const offset=Math.round((samples-length)*clamp(position,0,1));
  const stride=Math.max(4,Math.ceil(length/36000));
  const count=Math.floor((length-1)/stride);
  if(count<128)return null;
  const real=new Float32Array(count),imaginary=new Float32Array(count);
  let energy=0;
  for(let index=0;index<count;index++){
    const first=offset+index*stride;
    for(let sample=first;sample<first+stride;sample++){
      const i=iq[2*sample],q=iq[2*sample+1],nextI=iq[2*sample+2],nextQ=iq[2*sample+3];
      real[index]+=i*nextI+q*nextQ;
      imaginary[index]+=i*nextQ-q*nextI;
      energy+=i*i+q*q;
    }
  }
  if(energy/(count*stride)<256)return null;
  const phase=Float32Array.from(real.subarray(1,-1),(_,index)=>{
    const x=real[index]+real[index+1]+real[index+2];
    const y=imaginary[index]+imaginary[index+1]+imaginary[index+2];
    return Math.atan2(y,x);
  });
  const sorted=phase.slice().sort();
  const quantile=fraction=>sorted[Math.floor((sorted.length-1)*fraction)];
  const low=(quantile(.1)+quantile(.25))/2,high=(quantile(.75)+quantile(.9))/2;
  const separation=high-low;
  if(separation<.002||separation>Math.PI||quantile(.25)-quantile(.1)>separation*.28||
    quantile(.9)-quantile(.75)>separation*.28)return null;
  const fit=transitionRate(phase,low,high,rate/stride);
  const hzPerRadian=rate/(2*Math.PI);
  return fit?{...fit,firstSample:offset,sampleCount:length,lowHz:low*hzPerRadian,highHz:high*hzPerRadian}:null;
}

function transitionRate(values,low,high,rate){
  const lower=low+.35*(high-low),upper=low+.65*(high-low);
  const gaps=[];
  let on=values[0]>(lower+upper)/2,last=null;
  for(let index=1;index<values.length;index++){
    if(on?values[index]>=lower:values[index]<=upper)continue;
    if(last!==null)gaps.push(index-last);
    last=index;
    on=!on;
  }
  if(gaps.length<12)return null;
  const ordered=gaps.slice().sort((a,b)=>a-b);
  const candidates=new Set();
  for(let sample=0;sample<18;sample++){
    const gap=ordered[Math.floor(sample*(ordered.length-1)/34)];
    for(let division=1;division<=8;division++){
      const period=gap/division,baud=rate/period;
      if(period>=8&&baud>=5&&baud<=200000)candidates.add(period);
    }
  }
  for(const period of [...candidates].sort((a,b)=>b-a)){
    let matches=0,single=0,weighted=0,squares=0;
    for(const gap of gaps){
      const factor=Math.round(gap/period);
      if(factor<1||Math.abs(gap-factor*period)>Math.max(2,period*.11))continue;
      matches++;
      if(factor===1)single++;
      weighted+=factor*gap;
      squares+=factor*factor;
    }
    if(matches<gaps.length*.83||single<4)continue;
    const fitted=weighted/squares;
    return {baud:rate/fitted,matched:matches,intervals:gaps.length};
  }
  return null;
}

export function eyeDiagram(capture,{baud,position=0,phase=0,component='i'}) {
  const {iq,rate}=capture;
  const symbol=rate/baud, size=iq.length/2;
  if(!Number.isFinite(symbol)||symbol<4||symbol*2>=size)return {traces:[],samplesPerSymbol:symbol};
  const span=symbol*2, points=72;
  const count=Math.min(96,Math.floor((size-span)/symbol)+1);
  const extent=span+(count-1)*symbol;
  const aligned=Math.max(0,(size-extent-symbol))*clamp(position,0,1);
  const base=aligned+(phase/100)*Math.min(symbol,Math.max(0,size-extent));
  function value(index){
    const left=Math.min(size-1,Math.floor(index)), right=Math.min(size-1,left+1), fraction=index-left;
    const i=(iq[2*left]+fraction*(iq[2*right]-iq[2*left]))/128;
    const q=(iq[2*left+1]+fraction*(iq[2*right+1]-iq[2*left+1]))/128;
    return component==='magnitude'?Math.hypot(i,q):component==='q'?q:i;
  }
  const traces=Array.from({length:count},(_,index)=> {
    const start=base+index*symbol;
    return Array.from({length:points},(_,point)=>value(start+span*point/(points-1)));
  });
  return {traces,samplesPerSymbol:symbol,firstSample:Math.round(base)};
}
