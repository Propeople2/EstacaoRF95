export function* dqpskSymbols(iq,rate,baud,offsetHz){
  const quarter=rate/(baud*4),bins=Math.floor(iq.length/2/quarter);
  const iBins=new Float32Array(bins),qBins=new Float32Array(bins);
  const step=-2*Math.PI*offsetHz/rate,c=Math.cos(step),s=Math.sin(step);
  let x=1,y=0,sample=0;
  for(let b=0;b<bins;b++){
    const end=Math.floor((b+1)*quarter);let u=0,v=0;
    while(sample<end){
      const i=iq[2*sample],q=iq[2*sample+1];sample++;
      u+=i*x-q*y;v+=i*y+q*x;const next=x*c-y*s;y=x*s+y*c;x=next;
    }
    iBins[b]=u/(end-Math.floor(b*quarter));qBins[b]=v/(end-Math.floor(b*quarter));
  }

  for(let phase=0;phase<4;phase++){
    const symbols=new Uint8Array(Math.max(0,Math.floor((bins-phase)/4)-1));
    let priorI=0,priorQ=0;
    for(let n=0;n<=symbols.length&&phase+4*n+3<bins;n++){
      const b=phase+4*n;
      const i=iBins[b]+iBins[b+1]+iBins[b+2]+iBins[b+3],q=qBins[b]+qBins[b+1]+qBins[b+2]+qBins[b+3];
      if(n){
        const re=i*priorI+q*priorQ,im=q*priorI-i*priorQ;
        symbols[n-1]=Math.abs(re)+Math.abs(im)<16?4:(re<0?1:0)+(im<0?2:0);
      }
      priorI=i;priorQ=q;
    }
    yield {symbols,phase,quarter};
  }
}
