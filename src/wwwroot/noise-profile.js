// Keep a separate profile for each receiver, band, bin grid and hour.
// Each bin is null, up to four warm-up samples, a baseline in dB, or
// {b:baseline, s:0|1|2 (idle, pending, latched), t:last notification in ms}.
// Idle bins return to a single number after cooldown. No sweep history is kept.
const maxBins=8192,cooldown=60000;
const round=x=>Math.round(x*100)/100;
function median(xs){
  xs.sort((a,b)=>a-b);
  const mid=xs.length>>1;
  return xs.length%2?xs[mid]:(xs[mid-1]+xs[mid])/2;
}

export function learnNoise(profile,values,now,margin=9){
  if(!profile||typeof profile!=='object'||!values?.length||!Number.isFinite(now))return [];
  const size=values.length;
  if(!Number.isInteger(size)||size>maxBins)throw new RangeError('Use até 8.192 setores por perfil de ruído.');
  if(!Number.isFinite(margin)||margin<=0)margin=9;
  if(profile.version!==1||!Array.isArray(profile.bins)||profile.bins.length!==size){
    // Changing the grid invalidates both calibration and previously indexed masks.
    if(profile.version===1)profile.ignored=[];
    Object.assign(profile,{version:1,bins:Array(size).fill(null),count:0,floor:null});
  }
  const muted=new Uint8Array(size);
  if(Array.isArray(profile.ignored))for(const i of profile.ignored){
    if(Number.isInteger(i)&&i>=0&&i<size)muted.fill(1,Math.max(0,i-1),i+2);
  }
  const hits=[],baselines=[];
  let observed=false;
  for(let bin=0;bin<size;bin++){
    const value=values[bin],cell=profile.bins[bin];
    const valid=Number.isFinite(value);
    if(valid)observed=true;
    if(cell==null||Array.isArray(cell)){
      if(!valid)continue;
      const start=cell??[];
      start.push(round(value));
      if(start.length<5){profile.bins[bin]=start;continue;}
      const b=median(start);
      profile.bins[bin]=b;
      baselines.push(b);
      continue;
    }
    let b=typeof cell==='number'?cell:cell.b,s=cell.s??0,t=cell.t??null;
    if(!Number.isFinite(b)){profile.bins[bin]=null;continue;}
    const delta=value-b;
    if(!valid||muted[bin]){
      // Missing data interrupt confirmation, but cannot prove a latched signal fell.
      if(s===1)s=0;
    }else if(delta>=margin){
      if(s===0)s=1;
      else if(s===1&&(t===null||now-t>=cooldown)){
        hits.push({bin,level:value,baseline:b});
        s=2;t=now;
      }
    }else if(s!==2||delta<=margin-Math.min(3,margin/2))s=0;
    // Do not fold a new carrier into the noise estimate. Track slow background
    // drift with bounded corrections so a single deep fade cannot lower the floor.
    if(valid&&s===0&&delta<margin)b=round(b+Math.max(-.4,Math.min(.2,delta/12)));
    if(t!==null&&now-t>=cooldown)t=null;
    profile.bins[bin]=s||t!==null?{b,s,t}:b;
    baselines.push(b);
  }
  if(observed)profile.count=Math.min(Number.MAX_SAFE_INTEGER,profile.count+1);
  profile.floor=baselines.length?round(median(baselines)):null;
  return hits;
}
