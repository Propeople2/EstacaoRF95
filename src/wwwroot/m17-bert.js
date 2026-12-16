export function m17BertMeter(){
  const recent=new Uint8Array(128);
  let state=1,good=0,locked=false,offset=0,checked=0,recentErrors=0;
  function reset(){
    state=1;
    good=offset=checked=recentErrors=0;
    recent.fill(0);
    locked=false;
  }
  function measure(data){
    let errors=0,bits=0,relocks=0;
    for(let index=0;index<197;index++){
      const input=(data[index>>3]>>(7-(index&7)))&1;
      const predicted=((state>>8)^(state>>4))&1;
      const mismatch=input^predicted;
      if(!locked){
        state=((state<<1)|input)&511;
        good=!state||mismatch?0:good+1;
        if(good===18){locked=true;relocks++;}
        continue;
      }
      state=((state<<1)|predicted)&511;
      bits++;
      errors+=mismatch;
      recentErrors+=mismatch-recent[offset];
      recent[offset]=mismatch;
      offset=(offset+1)%128;
      checked++;
      if(checked>=128&&recentErrors>18)reset();
    }
    return {bits,errors,locked,relocks};
  }
  return {measure,reset};
}
