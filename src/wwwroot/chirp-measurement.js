function fitFrequency(points){
  const n=points.length;
  if(n<3)return null;
  let sx=0,sy=0;
  for(const {seconds,hz} of points){sx+=seconds;sy+=hz;}
  const meanX=sx/n,meanY=sy/n;
  let varianceX=0,varianceY=0,covariance=0;
  for(const {seconds,hz} of points){
    const x=seconds-meanX,y=hz-meanY;
    varianceX+=x*x;varianceY+=y*y;covariance+=x*y;
  }
  if(!varianceX)return null;
  const slope=covariance/varianceX,intercept=meanY-meanX*slope;
  const errors=points.reduce((sum,point)=>sum+(point.hz-intercept-slope*point.seconds)**2,0);
  return {intercept,slope,rms:Math.sqrt(errors/n),r2:varianceY>0?Math.max(0,1-errors/varianceY):0};
}

export function measureLinearChirp(capture,position,durationMs){
  const {iq,rate}=capture,total=iq.length/2;
  if(!Number.isFinite(durationMs)||durationMs<2||durationMs>2000)
    throw new Error('Selecione uma janela entre 2 e 2.000 ms.');
  const length=Math.min(total,Math.round(rate*durationMs/1000));
  if(length<256)throw new Error('O trecho deve ter pelo menos 256 pares I/Q.');
  const offset=Math.round((total-length)*Math.max(0,Math.min(1,position)));
  const bins=Math.min(512,Math.floor(length/16));
  const stride=Math.max(1,Math.ceil(length/350000)),rateScale=rate/(2*Math.PI);
  let clipped=0,examined=0;
  const points=Array.from({length:bins},(_,bin)=>{
    const first=offset+Math.floor(bin*length/bins),end=offset+Math.floor((bin+1)*length/bins);
    let re=0,im=0,left=0,right=0,count=0;
    for(let index=first;index<end-1;index+=stride){
      const i=iq[2*index],q=iq[2*index+1],ni=iq[2*index+2],nq=iq[2*index+3];
      const a=i*i+q*q,b=ni*ni+nq*nq;
      examined++;
      if(i<=-127||i>=127||q<=-127||q>=127)clipped++;
      if(a<64||b<64)continue;
      re+=i*ni+q*nq;im+=i*nq-q*ni;
      left+=a;right+=b;count++;
    }
    const coherence=count?Math.min(1,Math.hypot(re,im)/Math.sqrt(left*right)):null;
    const hz=coherence>=.38&&count>=3?Math.atan2(im,re)*rateScale:null;
    return {seconds:(first-offset+(end-first)/2)/rate,hz,coherence};
  });
  const valid=points.filter(point=>Number.isFinite(point.hz)),fit=fitFrequency(valid);
  const duration=length/rate;
  const from=fit?.intercept??null,to=fit?from+fit.slope*duration:null;
  const span=fit?Math.abs(to-from):null;
  const clippedPercent=examined?100*clipped/examined:0;
  const validFraction=valid.length/bins;
  const allowed=fit&&valid.length>=16&&validFraction>=.75&&clippedPercent<=3&&
    fit.r2>=.975&&span>=Math.max(50,fit.rms*7)&&Math.max(Math.abs(from),Math.abs(to))<rate*.46;
  return {offset:(capture.firstSample??0)+offset,length,duration,validFraction,clippedPercent,from,to,span,
    classification:allowed?(fit.slope>0?'Ascendente':'Descendente'):null,
    slope:fit?.slope??null,rms:fit?.rms??null,r2:fit?.r2??null,
    points:points.map(point=>({...point,residual:fit&&Number.isFinite(point.hz)?point.hz-from-fit.slope*point.seconds:null}))};
}
