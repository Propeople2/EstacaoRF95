// A missing audio block is not silence. Require continuous observations on
// the new tuning before moving again. Absolute times use performance.now().
export function peakDwell149(start,minimum){
  let quiet=null,last=start,seen=null;
  return (now,valid,audible)=>{
    if(!valid){
      quiet=null;
      return now-last>=8000?'lost':'waiting';
    }
    if(now-last>500)quiet=null;
    last=now;
    seen??=now;
    if(audible){quiet=null;return 'active'}
    quiet??=now;
    return now-seen>=minimum&&now-quiet>=2000?'next':'quiet';
  };
}
