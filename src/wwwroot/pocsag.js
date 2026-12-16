// ITU-R M.584-2, Annex 1. Read-only, alphanumeric POCSAG.
const sync=0x7cd215d8,idle=0x7a89c197;
export const exampleWords=[sync,idle,idle,0x06073cb0,0xd1ca57b0,0xe0e18462,0xbe4120f2,0xd620a783,0xf56c0606,...Array(8).fill(idle)];

function intact(word){
  let parity=0,remainder=word>>>1;
  for(let x=word>>>0;x;x=x&(x-1))parity^=1;
  for(let bit=30;bit>=10;bit--)if(remainder&(1<<bit))remainder^=0x769<<(bit-10);
  return !parity&&!remainder;
}
export function readWords(words){
  if(!words.length||words.length>4096||words.length%17)throw Error('Use lotes completos de 17 palavras de 32 bits, começando pelo sincronismo.');
  const messages=[];
  let current=null,invalid=0,incomplete=0;
  function finish(){
    if(current&&current.bits.length){
      let text='';
      for(let i=0;i+7<=current.bits.length;i+=7){
        let code=0;
        for(let j=0;j<7;j++)code|=current.bits[i+j]<<j;
        if(code===0||code===3||code===4)break;
        text+=String.fromCharCode(code);
      }
      if(text)messages.push({address:current.address,func:current.func,wordIndex:current.wordIndex,text});
    }
    current=null;
  }
  for(let i=0;i<words.length;i++){
    const w=words[i];
    if(i%17===0){if(w!==sync)throw Error('Sincronismo POCSAG inválido.');continue;}
    if(!intact(w)){invalid++;current=null;continue;}
    if(w===idle){finish();continue;}
    if(!(w>>>31)){
      finish();current={address:(w>>>13)*8+Math.floor((i%17-1)/2),func:(w>>>11)&3,wordIndex:i,bits:[]};
    }else if(current){for(let b=30;b>=11;b--)current.bits.push((w>>>b)&1);}
  }
  if(current)incomplete++;
  return {batches:words.length/17,invalid,incomplete,messages};
}

export function readPagingIq(c,baud){
  if(![512,1200,2400].includes(baud)||!(c.iq instanceof Int8Array)||c.rate<baud*4||c.rate>192000||
     c.iq.length/2>c.rate*12)throw Error('Use CI8 de até 12 s, no máximo 192 kS/s e pelo menos quatro amostras por símbolo.');
  const span=c.rate/baud,total=c.iq.length/2,sum=new Float64Array(total+1);
  for(let n=1;n<total;n++){
    const i=c.iq[2*n],q=c.iq[2*n+1],a=c.iq[2*n-2],b=c.iq[2*n-1];
    sum[n+1]=sum[n]+Math.atan2(q*a-i*b,i*a+q*b);
  }
  let best=null,rank=-Infinity;
  for(let trial=0;trial<8;trial++){
    const phase=span*trial/8,bits=[];
    for(let t=phase;t+span<=total;t+=span)bits.push(Number(sum[Math.floor(t+span)]>sum[Math.floor(t)]));
    let shift=0;
    for(let i=0;i<bits.length;i++){
      shift=((shift<<1)|bits[i])>>>0;
      if(i<31||(shift!==sync&&shift!==(~sync>>>0)))continue;
      const invert=Number(shift!==sync),start=i-31,words=[];
      for(let pos=start;pos+544<=bits.length;pos+=544){
        const block=[];
        for(let j=0;j<17;j++){
          let v=0;for(let k=0;k<32;k++)v=(v<<1)|(bits[pos+j*32+k]^invert);
          block.push(v>>>0);
        }
        if(block[0]!==sync)break;
        words.push(...block);
      }
      if(!words.length)continue;
      const result=readWords(words),score=(16*result.batches-result.invalid)+result.messages.length;
      if(score>rank){rank=score;best={...result,baud,inverted:Boolean(invert),
        syncSample:(c.firstSample??0)+Math.round(phase+start*span)};}
      i=start+words.length*32-1;shift=0;
    }
  }
  return best??{batches:0,invalid:0,incomplete:0,messages:[],baud,syncSample:null};
}
