import {decodeGolayWord} from './m17-lich.js';
export function readAmbeChannelWord(read){
  const bytes=new Uint8Array(7);
  // Four interleaved columns of 18 bits, read in column order.
  const bit=i=>read((i%18)*4+Math.floor(i/18));
  let a=0,b=0;
  for(let i=0;i<24;i++)a=a*2+bit(i);
  const first=decodeGolayWord(a);
  if(!first)return null;
  let state=16*first.value;
  for(let i=24;i<47;i++){
    state=(173*state+13849)&65535;
    b=b*2+(bit(i)^(state>>15));
  }
  // The second Golay word omits the parity bit. Choose the closest extension.
  const even=decodeGolayWord(b*2),odd=decodeGolayWord(b*2+1);
  const second=!even||odd&&odd.corrected<even.corrected?odd:even;
  if(!second)return null;
  const corrections=first.corrected+second.corrected;
  for(let i=0;i<49;i++){
    const value=i<12?(first.value>>(11-i))&1:i<24?(second.value>>(23-i))&1:bit(i+23);
    bytes[i>>>3]|=value<<(7-(i&7));
  }
  return {bytes,corrections};
}
