// Compare the same central carriers four symbols apart for each possible SP phase.
// A coherent comb must move by three bins per symbol. A stationary comb is ambiguous.
export function measurePilotGrid(iq,{first,size,prefix,rate,mode,residualHz}){
  const period=size+prefix,available=Math.floor((iq.length/2-first)/period);
  const symbols=Math.min(12,available),scores=[0,0,0,0],votes=[0,0,0,0];
  if(symbols<8)throw Error('Escolha um trecho com pelo menos oito símbolos completos.');
  const halfSegment=54*2**(mode-1),history=[];
  for(let symbol=0;symbol<symbols;symbol++){
    const start=first+symbol*period+prefix,row=[];
    // A 108-carrier slice starting on the lower edge of the centre segment.
    for(let k=0;k<108;k+=3){
      const angle=-2*Math.PI*((k-halfSegment)/size+residualHz/rate);
      const cos=Math.cos(angle),sin=Math.sin(angle);
      let re=0,im=0,x=1,y=0;
      for(let i=start*2;i<(start+size)*2;i+=2){
        re+=iq[i]*x-iq[i+1]*y;im+=iq[i]*y+iq[i+1]*x;
        const next=x*cos-y*sin;y=x*sin+y*cos;x=next;
      }
      row.push([re,im]);
    }
    if(symbol>=4){
      const previous=history[symbol%4],cycle=[];
      for(let phase=0;phase<4;phase++){
        let re=0,im=0,a=0,b=0,peak=0;
        for(let i=(symbol+phase)%4;i<row.length;i+=4){
          const [x,y]=row[i],[u,v]=previous[i],p=x*x+y*y;
          re+=x*u+y*v;im+=y*u-x*v;a+=p;b+=u*u+v*v;peak=Math.max(peak,p);
        }
        const score=a&&b&&peak<a*.5?Math.hypot(re,im)/Math.sqrt(a*b):0;
        cycle.push(score);scores[phase]+=score;
      }
      votes[cycle.indexOf(Math.max(...cycle))]++;
    }
    history[symbol%4]=row;
  }
  const ranked=scores.map((s,phase)=>({phase,coherence:s/(symbols-4)})).sort((a,b)=>b.coherence-a.coherence);
  const [best,second]=ranked;
  return {confirmed:best.coherence>=.8&&best.coherence-second.coherence>=.2&&votes[best.phase]>=(symbols-4)*.75,
    phase:best.phase,coherence:best.coherence,margin:best.coherence-second.coherence,symbols};
}