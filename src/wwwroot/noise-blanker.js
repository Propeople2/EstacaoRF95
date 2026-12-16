export function createNoiseBlanker(rate,level,widthMs=0,rejectionDb=0){
  const ratio=[0,12,7,4.5][level];
  if(!ratio)return null;
  const alpha=1-Math.exp(-1/(rate*.035)),warmup=Math.ceil(rate*.005);
  const maxRun=Math.max(2,Math.round(rate*(widthMs||.16)/1000));
  const residual=rejectionDb?10**(-rejectionDb/20):0;
  let mean=0,seen=0,run=0,lastI=0,lastQ=0;
  const result={i:0,q:0,blanked:0,update(i,q){
    const power=i*i+q*q;
    if(seen>=warmup&&power>Math.max(.004,mean*ratio)&&run<maxRun){
      run++;result.blanked++;
      result.i=lastI+(i-lastI)*residual;
      result.q=lastQ+(q-lastQ)*residual;
      return;
    }
    if(run===maxRun)mean=power;
    else mean+= (seen<warmup?1/(seen+1):alpha)*(power-mean);
    seen=Math.min(seen+1,warmup);
    run=0;
    result.i=lastI=i;result.q=lastQ=q;
  }};
  return result;
}
