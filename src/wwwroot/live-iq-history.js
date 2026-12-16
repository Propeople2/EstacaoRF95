// Absolute pair indices belong to one reception session.
export function liveIqHistory(rate,maxBytes=16*1024*1024,seconds=4){
  const pairs=Math.min(Math.floor(maxBytes/2),Math.ceil(rate*seconds));
  if(!Number.isSafeInteger(pairs)||pairs<1)throw Error('Capacidade I/Q inválida.');
  const ring=new Int8Array(pairs*2);
  let first=0,end=0;
  return {
    push(iq,start){
      if(!Number.isSafeInteger(start)||start<0||iq.length%2)throw Error('Bloco I/Q inválido.');
      if(start!==end)first=start;
      end=start+iq.length/2;first=Math.max(first,end-pairs);
      const kept=iq.subarray(Math.max(0,iq.length-ring.length));
      const pos=((end-kept.length/2)%pairs)*2,n=Math.min(kept.length,ring.length-pos);
      ring.set(kept.subarray(0,n),pos);ring.set(kept.subarray(n),0);
    },
    read(start,stop){
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(stop)||start<first||stop>end||stop<=start)
        throw Error('Trecho expirado ou indisponível no buffer de I/Q desta sessão.');
      const out=new Int8Array(2*(stop-start)),pos=(start%pairs)*2,n=Math.min(out.length,ring.length-pos);
      out.set(ring.subarray(pos,pos+n));out.set(ring.subarray(0,out.length-n),n);
      return out;
    },
    get first(){return first;},get end(){return end;},get bytes(){return ring.length;}
  };
}
