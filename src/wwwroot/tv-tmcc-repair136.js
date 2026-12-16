// Shortened TMCC code: symbols 20..203, 102 data + 82 parity bits.
const polynomial=[82,77,76,71,67,66,56,52,48,40,36,34,24,22,18,10,4,0]
  .reduce((v,n)=>v|(1n<<BigInt(n)),0n);
const leading=1n<<82n;
function shift(x){
  const y=x<<1n;
  return y&leading?y^polynomial:y;
}
// Each column is the syndrome of flipping one protected bit, MSB first.
const columns=[];
for(let i=203,x=1n;i>=20;i--,x=shift(x))columns[i]=x;
function syndrome(bits){
  let s=0n;
  for(let i=20;i<204;i++)s=shift(s)^BigInt(bits[i]);
  return s;
}

// Ordered erasures, not a guaranteed bounded-distance decoder. A parity
// solution alone is insufficient: require strong agreement with observed votes.
export function repairTmcc136(votes){
  if(!(votes instanceof Float64Array)||votes.length!==204)return null;
  const bits=['0'],rank=[];
  let weight=0;
  for(let i=1;i<204;i++){
    const v=votes[i];
    if(!Number.isFinite(v)||v===0)return null;
    bits.push(v<0?'1':'0');
    if(i>=20){rank.push(i);weight+=Math.abs(v);}
  }
  const sync=bits.slice(1,17).join('');
  if(!['0011010111101110','1100101000010001'].includes(sync)||!Number.isFinite(weight))return null;
  const target=syndrome(bits);
  if(!target)return bits.join('');
  rank.sort((i,j)=>Math.abs(votes[i])-Math.abs(votes[j]));
  // Leave at least 18 independent parity constraints outside the erasure
  // space. Never force a solution by inverting the full 82-column matrix.
  const basis=new Map();
  function reduce(s,mask){
    while(s){
      const pivot=s&-s,row=basis.get(pivot);
      if(!row)break;
      s^=row.s;mask^=row.mask;
    }
    return {s,mask};
  }
  const mean=weight/184;
  let n=0;
  while(n<64&&Math.abs(votes[rank[n]])<mean){
    const row=reduce(columns[rank[n]],1n<<BigInt(n));
    if(!row.s)return null; // dependent erasures make the correction ambiguous
    basis.set(row.s&-row.s,row);
    n++;
  }
  if(!n)return null;
  let accepted=null;
  // Try the erasure space alone, then one extra weak position at a time.
  for(let j=n-1;j<82;j++){
    const extra=j<n?0:rank[j];
    if(extra&&Math.abs(votes[extra])>=mean)break;
    const {s,mask}=reduce(extra?target^columns[extra]:target,0n);
    if(s)continue;
    const corrections=extra?[extra]:[];
    let cost=extra?Math.abs(votes[extra]):0;
    for(let k=0;k<n;k++)if(mask&(1n<<BigInt(k))){
      corrections.push(rank[k]);cost+=Math.abs(votes[rank[k]]);
    }
    // Empirical rejection limits for a weak-signal fallback. No correction
    // of high-confidence bits, ties, or multiple plausible codewords.
    if(corrections.length>16||cost>.02*weight)continue;
    const candidate=bits.slice();
    for(const i of corrections)candidate[i]=bits[i]==='0'?'1':'0';
    if(syndrome(candidate)!==0n||accepted!==null)return null;
    accepted=candidate.join('');
  }
  return accepted;
}
