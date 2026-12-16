// HDU contains 36 shortened extended Golay symbols protected by RS(36,20).
// Count Golay corrections and require all sixteen outer syndromes to vanish.
export function weight(word){
  let count=0;
  while(word){word&=word-1;count++;}
  return count;
}
export function golay23(value){
  let remainder=value<<11;
  for(let i=22;i>=11;i--)if(remainder&(1<<i))remainder^=0xc75<<(i-11);
  return (value<<11)|remainder;
}
const alphabet=Array.from({length:64},(_,value)=>{
  const code=golay23(value);
  return (code<<1)|(weight(code)%2);
});
function multiply(a,b){
  let result=0;
  while(b){
    if(b&1)result^=a;
    a<<=1;if(a&64)a^=0x43;b>>=1;
  }
  return result;
}
export function rsValid(symbols,checks){
  let root=1;
  for(let n=0;n<checks;n++){
    root=multiply(root,2);
    if(symbols.reduce((acc,v)=>multiply(acc,root)^v,0)!==0)return false;
  }
  return true;
}
export function readP25Hdu(dibit,statusSymbols=true){
  const symbols=[],data=new Uint8Array(15);
  let bit=0,word=0,corrected=0;
  for(let pair=statusSymbols?57:56;symbols.length<36;pair++){
    if(statusSymbols&&pair%36===35)continue;
    const value=dibit(pair);
    if(value==null)return {valid:false,reason:'HDU truncada'};
    word=(word<<2)|value;bit+=2;
    if(bit!==18)continue;
    const decoded=alphabet.findIndex(code=>weight(word^code)<=3);
    if(decoded<0)return {valid:false,reason:'Golay HDU inválido'};
    corrected+=weight(word^alphabet[decoded]);symbols.push(decoded);bit=0;word=0;
  }
  if(!rsValid(symbols,16))return {valid:false,reason:'Paridade RS da HDU inválida'};
  for(let i=0;i<120;i++)data[i>>3]|=((symbols[Math.floor(i/6)]>>(5-i%6))&1)<<(7-i%8);
  return {valid:true,algorithmId:data[10],clear:data[10]===0x80,keyId:data[11]*256+data[12],
    manufacturer:data[9],group:data[13]*256+data[14],corrected};
}
