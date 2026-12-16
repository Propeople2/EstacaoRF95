function golayRemainder(word){
  for(let bit=22;bit>=11;bit--){
    if(word&(1<<bit))word^=0xc75<<(bit-11);
  }
  return word&0x7ff;
}

function bitCount(value){
  let count=0;
  while(value){value&=value-1;count++;}
  return count;
}

function syndrome(word){
  return (golayRemainder(word>>1)<<1)|(bitCount(word)&1);
}

const errors=new Int32Array(4096).fill(-1);
errors[0]=0;
for(let a=0;a<24;a++){
  const one=1<<a;
  errors[syndrome(one)]=one;
  for(let b=a+1;b<24;b++){
    const two=one|(1<<b);
    errors[syndrome(two)]=two;
    for(let c=b+1;c<24;c++){
      const three=two|(1<<c);
      errors[syndrome(three)]=three;
    }
  }
}

export function decodeGolayWord(coded){
  const error=errors[syndrome(coded)];
  return error<0?null:{value:(coded^error)>>>12,corrected:bitCount(error)};
}

export function decodeGolay24128(bits){
  const bytes=new Uint8Array(6);
  let corrected=0;
  for(let index=0;index<4;index++){
    let coded=0;
    for(let bit=0;bit<24;bit++)coded=(coded<<1)|bits[index*24+bit];
    const decoded=decodeGolayWord(coded);
    if(!decoded)return null;
    corrected+=decoded.corrected;
    const word=decoded.value;
    for(let bit=0;bit<12;bit++){
      const position=index*12+bit;
      bytes[position>>3]|=((word>>(11-bit))&1)<<(7-position%8);
    }
  }
  return {bytes,corrected};
}

export {decodeGolay24128 as decodeLich};
