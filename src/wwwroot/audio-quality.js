function solveNormal(matrix,rhs){
  for(let col=0;col<rhs.length;col++){
    let pivot=col;
    for(let row=col+1;row<rhs.length;row++)if(Math.abs(matrix[row][col])>Math.abs(matrix[pivot][col]))pivot=row;
    if(Math.abs(matrix[pivot][col])<1e-10)throw new Error('O ajuste do tom é indeterminado nessa janela.');
    [matrix[col],matrix[pivot]]=[matrix[pivot],matrix[col]];
    [rhs[col],rhs[pivot]]=[rhs[pivot],rhs[col]];
    const divisor=matrix[col][col];
    for(let j=col;j<rhs.length;j++)matrix[col][j]/=divisor;
    rhs[col]/=divisor;
    for(let row=0;row<rhs.length;row++){
      if(row===col)continue;
      const factor=matrix[row][col];
      for(let j=col;j<rhs.length;j++)matrix[row][j]-=factor*matrix[col][j];
      rhs[row]-=factor*rhs[col];
    }
  }
  return rhs;
}

export function audioQuality({samples,rate},frequency,position){
  const count=Math.min(samples.length,rate*2);
  if(!Number.isFinite(frequency)||frequency<20||frequency>rate*.45||count<rate*.1||count/rate*frequency<8)
    throw new Error('Escolha um tom entre 20 Hz e 45% da taxa, com pelo menos oito ciclos no trecho.');
  const start=Math.round(position*(samples.length-count)),orders=Math.min(5,Math.floor(rate*.45/frequency));
  const basis=new Float64Array(1+orders*2);
  const matrix=Array.from(basis,()=>new Float64Array(basis.length));
  const rhs=new Float64Array(basis.length);
  basis[0]=1;
  const step=2*Math.PI*frequency/rate;
  function terms(index){
    const phase=index*step;
    for(let order=1;order<=orders;order++){
      basis[order*2-1]=Math.cos(order*phase);
      basis[order*2]=Math.sin(order*phase);
    }
  }
  let peak=0,clipped=0;
  for(let index=0;index<count;index++){
    const value=samples[start+index];
    terms(index);
    peak=Math.max(peak,Math.abs(value));
    if(Math.abs(value)>=32767/32768)clipped++;
    for(let row=0;row<basis.length;row++){
      rhs[row]+=basis[row]*value;
      for(let column=row;column<basis.length;column++)matrix[row][column]+=basis[row]*basis[column];
    }
  }
  for(let row=0;row<basis.length;row++)for(let col=0;col<row;col++)matrix[row][col]=matrix[col][row];
  const coefficients=solveNormal(matrix,rhs);
  const fundamental=(coefficients[1]**2+coefficients[2]**2)/2;
  if(fundamental<1e-12)throw new Error('O tom de referência está ausente ou abaixo do piso de medição.');
  let noise=0,noiseAndDistortion=0;
  for(let index=0;index<count;index++){
    terms(index);
    let fitted=0;
    for(let column=0;column<basis.length;column++)fitted+=coefficients[column]*basis[column];
    noise+=(samples[start+index]-fitted)**2;
    const main=coefficients[0]+coefficients[1]*basis[1]+coefficients[2]*basis[2];
    noiseAndDistortion+=(samples[start+index]-main)**2;
  }
  noise/=count;
  noiseAndDistortion/=count;
  const harmonics=[];
  let distortion=0;
  for(let order=2;order<=orders;order++){
    const power=(coefficients[order*2-1]**2+coefficients[order*2]**2)/2;
    distortion+=power;
    harmonics.push({order,hz:frequency*order,rms:Math.sqrt(power),dbc:power>1e-18?10*Math.log10(power/fundamental):null});
  }
  const db=power=>power>1e-18?10*Math.log10(fundamental/power):null;
  return {frequency,rate,start,count,peak,clipped,dc:coefficients[0],signalRms:Math.sqrt(fundamental),noiseRms:Math.sqrt(noise),
    noiseAndDistortionRms:Math.sqrt(noiseAndDistortion),snrDb:db(noise),sinadDb:db(noiseAndDistortion),
    thdPercent:harmonics.length?100*Math.sqrt(distortion/fundamental):null,
    thdnPercent:100*Math.sqrt(noiseAndDistortion/fundamental),harmonics};
}
