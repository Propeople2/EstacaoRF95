// Intersect a driver's decimal grid with the receiver's integer-Hz grid.
// Solve scale * Hz = origin (mod stride) without iterating over radio channels.
function grid(lo,step){
  if(!step)return [0,1];
  if(Number.isSafeInteger(lo)&&Number.isSafeInteger(step))return [lo,step];
  function decimal(value){
    const [mantissa,e='0']=String(value).split('e'),[whole,frac='']=mantissa.split('.');
    return [BigInt(whole+frac),Number(e)-frac.length];
  }
  const [a,i]=decimal(lo),[b,j]=decimal(step),places=Math.max(0,-i,-j);
  const scale=10n**BigInt(places),origin=a*10n**BigInt(places+i),stride=b*10n**BigInt(places+j);
  let u=scale,v=stride,x=1n,y=0n;
  while(v){
    const q=u/v;
    [u,v]=[v,u%v];
    [x,y]=[y,x-q*y];
  }
  if(origin%u)return null;
  const period=stride/u;
  return [Number(((origin/u*x)%period+period)%period),Number(period)];
}
export function fitReceiver142(raw,hz,rate){
  if(typeof raw!=='string'||raw.length>262144)return null;
  const ranges={F:[],R:[]};
  for(const line of raw.trim().split(/\r?\n/)){
    const [type,...values]=line.trim().split(/\s+/);
    const [lo,hi,step]=values.map(Number);
    if(!['F','R'].includes(type)||values.length!==3||
       !values.every(x=>/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(x)&&Number.isFinite(+x))||
       lo<0||hi<lo||step<0)return null;
    ranges[type].push([lo,hi,step]);
  }
  function nearest(type,wanted,min,max){
    if(!Number.isFinite(wanted))return;
    let best;
    for(const [lo,hi,step] of ranges[type]){
      const a=Math.max(Math.ceil(lo),min),b=Math.min(Math.floor(hi),max);
      if(a>b)continue;
      const lattice=grid(lo,step);
      if(!lattice)continue;
      const [origin,stride]=lattice;
      if(origin>b)continue;
      const first=Math.ceil((a-origin)/stride),last=Math.floor((b-origin)/stride);
      if(first>last)continue;
      const index=Math.max(first,Math.min(last,Math.round((wanted-origin)/stride)));
      const v=index?origin+stride*index:origin;
      if(!(v>=a&&v<=b))continue;
      if(best===undefined||Math.abs(wanted-v)<Math.abs(wanted-best))best=v;
    }
    return best;
  }
  const f=nearest('F',hz,1e6,4294e6),r=nearest('R',rate,192000,1e7);
  return f&&r?{hz:f,rate:r}:null;
}
