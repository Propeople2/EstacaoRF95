import {fftSpectrum} from './signal.js';
import {signalPeaks70} from './memory-scanner.js';

// Estimate in-band signal relative to adjacent noise only if both shoulders
// are usable, consistent and free from dominant neighbors.
function estimate(frames,rate,offset,width){
  if(!frames.length||!width)return null;
  const n=frames[0].length,bin=rate/n;
  if(width<12*bin||Math.abs(offset)+width*1.2>rate*.45)return null;
  const left=[],right=[],inside=[];
  for(let k=0;k<n;k++){
    const x=((k-n/2)*bin-offset)/width;
    if(Math.abs(x)>1.2||Math.abs(x)>.5&&Math.abs(x)<.65)continue;
    if(Math.abs(k-n/2)<2&&Math.abs(x)>.5)return null;
    const mean=frames.reduce((s,f)=>s+10**(f[k]/10),0)/frames.length;
    (Math.abs(x)<=.5?inside:x<0?left:right).push(mean);
  }
  const avg=a=>a.reduce((s,x)=>s+x,0)/a.length;
  const a=avg(left),b=avg(right);
  if(!(a>2e-12&&b>2e-12)||Math.max(a,b)>2*Math.min(a,b)||
    Math.max(...left)>6*a||Math.max(...right)>6*b)return null;
  const ratio=avg(inside)/((a+b)/2)-1;
  return ratio>=2?10*Math.log10(ratio):null;
}
export function plan126(c){
  const center=Math.round(c.frequency*1e6),count=c.iq.length/2;
  const size=count>=81920?8192:count>=20480?2048:1024;
  const frames=count>=5*size?Array.from({length:5},(_,i)=>fftSpectrum(c.iq,size,Math.floor(i*(count-size)/4))):[];
  const list=[];
  function add(role,hz,width,mode){
    const offset=hz-center;
    // A narrow audio filter cannot preserve the short Mode S pulses.
    if(role!=='peak'&&Math.abs(hz-1090e6)<1000&&Math.abs(offset)+1e6<=c.rate/2)width=2e6;
    if(!Number.isFinite(hz)||!(width>0)||Math.abs(offset)+width/2>c.rate/2)return false;
    if(role==='peak'&&list.some(d=>Math.abs(hz-d.hz)<(width+d.width)/2))return false;
    list.push({role,hz,width,mode,snrDb:estimate(frames,c.rate,offset,width)});
    return true;
  }
  for(const d of c.targets||[])add(d.role,d.hz,d.width,d.mode);
  const fm=center>=76e6&&center<=108e6;
  const width=fm?180000:list[0]?.width||12500;
  // Keep MAIN and SUB first, but inspect a fully covered 1090 MHz channel
  // even when the listener is tuned elsewhere in the same I/Q window.
  if(list.length<3&&Math.abs(center-1090e6)+1e6<=c.rate/2&&
     !list.some(d=>Math.abs(d.hz-1090e6)<1000&&d.width>=2e6))add('1090',1090e6,2e6,null);
  if(!list.length&&fm&&c.rate>400000)add('center',center,width,null);
  if(!list.length)list.push({role:'window',hz:center,width:0,snrDb:null});
  if(frames.length&&width>=3*c.rate/size&&width<c.rate*.42){
    const limit=c.rate*.45-width/2;
    for(const x of signalPeaks70(frames,c,width,[center-limit,center+limit])){
      if(list.length>=3)break;
      // A resolved FM sideband can be much stronger than the carrier.
      // Recenter on the integrated power of the cluster before de-duplication.
      let hz=x.hz;
      if(fm){
        const step=c.rate/size;
        for(let pass=0;pass<2;pass++){
          let total=0,weighted=0;
          for(let i=0;i<size;i++){
            const f=center+(i-size/2)*step;
            if(Math.abs(f-hz)>width*.43||Math.abs(i-size/2)<=2)continue;
            const power=frames.reduce((s,frame)=>s+10**(frame[i]/10),0);
            total+=power;weighted+=power*f;
          }
          if(total>0)hz=Math.round(weighted/total);
        }
      }
      add('peak',hz,width,null);
    }
  }
  return list;
}
