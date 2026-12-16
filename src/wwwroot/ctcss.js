export const ctcssTones=[
  67,69.3,71.9,74.4,77,79.7,82.5,85.4,88.5,91.5,94.8,97.4,100,103.5,107.2,110.9,
  114.8,118.8,123,127.3,131.8,136.5,141.3,146.2,151.4,156.7,159.8,162.2,165.5,167.9,
  171.3,173.8,177.3,179.9,183.5,186.2,189.9,192.8,196.6,199.5,203.5,206.5,210.7,218.1,
  225.7,229.1,233.6,241.8,250.3,254.1
];

export function createCtcssDetector(rate,tone){
  const stride=Math.max(1,Math.floor(rate/1600)),analysisRate=rate/stride;
  if(!ctcssTones.includes(tone)||analysisRate<1000)return null;
  const size=Math.round(.55*analysisRate);
  const weights=Float32Array.from({length:size},(_,index)=>.5-.5*Math.cos(2*Math.PI*index/size));
  const coefficients=[tone,tone-3,tone+3].map(frequency=>2*Math.cos(2*Math.PI*frequency/analysisRate));
  const history=new Float32Array(size);
  let offset=0,count=0,hop=0,total=0,samples=0,closed=0,locked=false;
  function update(){
    const average=history.reduce((sum,value)=>sum+value,0)/size;
    const power=new Float64Array(3);
    let energy=0;
    for(let i=0;i<size;i++){
      const input=(history[(offset+i)%size]-average)*weights[i];
      energy+=input*input;
    }
    for(let bin=0;bin<coefficients.length;bin++){
      const coefficient=coefficients[bin];
      let first=0,second=0;
      for(let i=0;i<size;i++){
        const input=(history[(offset+i)%size]-average)*weights[i];
        const value=input+coefficient*first-second;
        second=first;
        first=value;
      }
      power[bin]=first*first+second*second-coefficient*first*second;
    }
    const amplitude=4*Math.sqrt(Math.max(0,power[0]))/size;
    const present=amplitude>.002&&power[0]>Math.max(power[1],power[2])*4&&power[0]>energy*size*.0015;
    closed=present?0:closed+1;
    locked=present||(locked&&closed<2);
  }
  function push(value){
    total+=value;
    if(++samples!==stride)return locked;
    history[offset]=total/stride;
    offset=(offset+1)%size;
    samples=total=0;
    count=Math.min(count+1,size);
    if(++hop>=size/4&&count===size){hop=0;update();}
    return locked;
  }
  return {push,get locked(){return locked;}};
}
