const fftTables=new Map();

export function fftTable(size){
  const cached=fftTables.get(size);
  if(cached)return cached;
  const half=size/2,reverse=new Uint32Array(size),cos=new Float64Array(half),sin=new Float64Array(half);
  const shift=Math.log2(size)-1;
  for(let i=1;i<size;i++)reverse[i]=(reverse[i>>>1]>>>1)|((i&1)<<shift);
  for(let i=0;i<half;i++){
    const phase=-2*Math.PI*i/size;
    cos[i]=Math.cos(phase);sin[i]=Math.sin(phase);
  }
  const plan={reverse,cos,sin,windows:new Map()};
  if(size<=65536)fftTables.set(size,plan);
  return plan;
}

export function fftButterflies(real,imaginary,{cos,sin},inverse=false){
  const size=real.length,direction=inverse?-1:1;
  for(let range=2;range<=size;range<<=1){
    const stride=size/range,half=range/2;
    for(let base=0;base<size;base+=range){
      for(let i=0;i<half;i++){
        const c=cos[i*stride],s=direction*sin[i*stride],even=base+i,odd=even+half;
        const r=real[odd]*c-imaginary[odd]*s,q=imaginary[odd]*c+real[odd]*s;
        real[odd]=real[even]-r;imaginary[odd]=imaginary[even]-q;
        real[even]+=r;imaginary[even]+=q;
      }
    }
  }
}
