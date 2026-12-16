const parity=Uint8Array.from({length:16},(_,value)=>value.toString(2).replaceAll('0','').length&1);
const preamble=Uint8Array.from('00111100'.repeat(10),Number);
export const bleCodedHeaderSymbols=80+37*8;
const advertisingAddress=0x8e89bed6;
const spread=[Uint8Array.of(0,0,1,1),Uint8Array.of(1,1,0,0)];
const outputs=register=>[parity[register],parity[register&13]];

function codedAddress(){
  const symbols=[];
  let state=0;
  for(let bit=0;bit<32;bit++){
    const register=(state<<1)|((advertisingAddress>>>bit)&1);
    for(const output of outputs(register))symbols.push(...spread[output]);
    state=register&7;
  }
  return symbols;
}
const addressSymbols=codedAddress();
export const bleCodedSyncWord=addressSymbols.slice(-32).reduce((value,symbol,index)=>(value|(symbol<<index))>>>0,0);

export function decodeBleFecBlock(symbols,scheme,terminated=false,inverted=false){
  if(scheme!==2&&scheme!==8)throw new Error('Use o código BLE S=2 ou S=8.');
  const pattern=scheme/2,count=Math.floor(symbols.length/scheme);
  const route=new Uint8Array(count*8);
  let metrics=new Int32Array(8).fill(0x3fffffff),next=new Int32Array(8);
  metrics[0]=0;
  for(let time=0;time<count;time++){
    const costs=[0,0];
    for(let output=0;output<2;output++){
      for(let index=0;index<pattern;index++){
        const observed=symbols[time*scheme+output*pattern+index]^Number(inverted);
        costs[output]+=Number(observed!==(pattern===1?0:spread[0][index]));
      }
    }
    for(let state=0;state<8;state++){
      const old=state|8;
      const score=register=>{
        const [a,b]=outputs(register);
        return metrics[register>>1]+(a?pattern-costs[0]:costs[0])+(b?pattern-costs[1]:costs[1]);
      };
      const recent=score(state),older=score(old);
      next[state]=Math.min(recent,older);
      route[time*8+state]=(recent<=older?state:old)>>1;
    }
    [metrics,next]=[next,metrics];
  }
  let state=terminated?0:metrics.indexOf(Math.min(...metrics));
  const symbolErrors=metrics[state],bits=new Uint8Array(count);
  for(let index=count-1;index>=0;index--){
    bits[index]=state&1;
    state=route[index*8+state];
  }
  return {bits,symbolErrors};
}

export function readBleCodedHeader(symbols,inverted){
  if(symbols.length<bleCodedHeaderSymbols)return {status:'incomplete'};
  let mismatches=0;
  for(let index=0;index<preamble.length;index++)mismatches+=Number((symbols[index]^Number(inverted))!==preamble[index]);
  if(mismatches>8)return {status:'preamble'};
  const {bits,symbolErrors}=decodeBleFecBlock(symbols.subarray(80,bleCodedHeaderSymbols),8,true,inverted);
  const address=bits.subarray(0,32).reduce((value,bit,index)=>(value|(bit<<index))>>>0,0);
  const indicator=bits[32]|bits[33]<<1;
  if(address!==advertisingAddress||indicator>1||symbolErrors>36)return {status:'coded-header'};
  return {status:'valid',scheme:indicator?2:8,symbolErrors};
}
