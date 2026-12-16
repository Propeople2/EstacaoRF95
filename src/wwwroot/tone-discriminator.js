export function toneDifferences(audio,rate,frequencies,width,stride){
  const [first,second]=frequencies.map(frequency=>2*Math.cos(2*Math.PI*frequency/rate));
  const result=new Float32Array(Math.max(0,Math.floor((audio.length-width)/stride)+1));
  function energy(offset,coefficient){
    let a=0,b=0;
    for(let j=0;j<width;j++){
      const value=audio[offset+j]+coefficient*a-b;
      b=a;a=value;
    }
    return Math.max(0,a*a+b*b-coefficient*a*b);
  }
  for(let index=0;index<result.length;index++){
    const offset=index*stride;
    const p=energy(offset,first),q=energy(offset,second),total=p+q;
    if(total>width*width*.000015)result[index]=(p-q)/total;
  }
  return result;
}
