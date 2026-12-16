function field(polynomial,step,firstRoot,order=255){
  const exp=new Uint8Array(order*2),log=new Uint8Array(order+1),base=new Uint8Array(order);
  for(let i=0,v=1;i<order;i++){
    base[i]=v;
    v<<=1;if(v&(order+1))v^=polynomial;
  }
  for(let i=0;i<order;i++){
    const value=base[(i*step)%order];exp[i]=exp[i+order]=value;log[value]=i;
  }
  return {exp,firstRoot,order,multiply:(a,b)=>a&&b?exp[log[a]+log[b]]:0,divide:(a,b)=>a?exp[log[a]+order-log[b]]:0};
}
export const p25Field=field(0x43,1,1,63);
const broadcast=field(0x11d,1,0);
export const ccsdsConventional=field(0x187,11,112);
function syndromes(sf,cols,col,parity,{exp,multiply,firstRoot}){
  const result=new Uint8Array(parity);
  for(let j=0;j<parity;j++)for(let p=col;p<sf.length;p+=cols)
    result[j]=multiply(result[j],exp[firstRoot+j])^sf[p];
  return result;
}
// Berlekamp-Massey locates errors in a shortened Reed–Solomon column.
export function repairColumn(sf,cols,col,parity,errorText,code=broadcast,erasures=[]){
  const {exp,multiply,divide,firstRoot,order}=code;
  const synd=syndromes(sf,cols,col,parity,code);
  if(!synd.some(Boolean))return 0;
  const invalid=()=>Error(errorText);
  // Eliminate each known absent symbol from the syndrome recurrence before
  // locating unknown errors. Positions count back from the final symbol.
  let reduced=synd;
  for(const power of erasures){
    const factor=exp[power];
    reduced=reduced.slice(1).map((value,i)=>value^multiply(factor,reduced[i]));
  }
  let locator=new Uint8Array(parity+1),prior=new Uint8Array(parity+1);
  locator[0]=prior[0]=1;
  let degree=0,shift=1,last=1;
  for(let n=0;n<reduced.length;n++){
    let delta=reduced[n];
    for(let j=1;j<=degree;j++)delta^=multiply(locator[j],reduced[n-j]);
    if(!delta){shift++;continue;}
    const saved=locator.slice(),scale=divide(delta,last);
    for(let j=shift;j<=parity;j++)locator[j]^=multiply(scale,prior[j-shift]);
    if(2*degree<=n){degree=n+1-degree;prior=saved;last=delta;shift=1;}
    else shift++;
  }
  if((!degree&&!erasures.length)||degree>reduced.length/2)throw invalid();
  const powers=[];
  for(let power=0;power<sf.length/cols;power++){
    const x=exp[order-power];let v=locator[degree];
    for(let j=degree-1;j>=0;j--)v=multiply(v,x)^locator[j];
    if(v===0)powers.push(power);
  }
  if(powers.length!==degree)throw invalid();
  if(powers.some(power=>erasures.includes(power)))throw invalid();
  powers.push(...erasures);
  degree=powers.length;
  // Solve the first syndromes for the symbol magnitudes in the selected field.
  const rows=powers.map((_,k)=>[...powers.map(p=>exp[(firstRoot+k)*p%order]),synd[k]]);
  for(let i=0;i<degree;i++){
    const pivot=rows[i][i];
    if(!pivot)throw invalid();
    for(let j=i;j<=degree;j++)rows[i][j]=divide(rows[i][j],pivot);
    for(let k=0;k<degree;k++)if(k!==i){
      const factor=rows[k][i];
      for(let j=i;j<=degree;j++)rows[k][j]^=multiply(factor,rows[i][j]);
    }
  }
  powers.forEach((p,j)=>{sf[(sf.length/cols-1-p)*cols+col]^=rows[j][degree];});
  if(syndromes(sf,cols,col,parity,code).some(Boolean))throw invalid();
  return degree-erasures.length;
}

