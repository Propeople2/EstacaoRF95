import {golay23,rsValid,weight} from './p25-hdu.js';

const voiceStarts=[114,262,452,640,830,1020,1208,1398,1578];
const linkStarts=[410,600,788,978,1168,1356];
const hamming10=[0b111001,0b110101,0b101110,0b011110];
const hamming15=[0b11111110000,0b11110001110,0b11001101101,0b10101011011];
function hamming(value,masks){
  return masks.reduce((word,mask)=>word*2+(weight(value&mask)%2),value);
}
function syndromeReader(width,length,encode,twoBits=false){
  const shift=length-width,repairs=new Map();
  const syndrome=code=>encode(code>>>shift)^code;
  for(let a=0;a<length;a++){
    const single=1<<a;repairs.set(syndrome(single),single);
    if(twoBits)for(let b=0;b<a;b++){
      const pair=single|(1<<b);repairs.set(syndrome(pair),pair);
    }
  }
  return code=>{
    const difference=syndrome(code);
    const mask=difference?repairs.get(difference):0;
    return mask===undefined?null:{value:(code^mask)>>>shift,corrected:weight(mask)};
  };
}
const readGolay=syndromeReader(12,23,golay23,true);
const readHamming15=syndromeReader(11,15,data=>hamming(data,hamming15));
const readHamming10=syndromeReader(6,10,data=>hamming(data,hamming10));
function slice(dibit,start,length){
  const bits=[];
  for(let pair=start/2;bits.length<length;pair++){
    if(pair%36===35)continue;
    const value=dibit(pair);
    if(value==null)return null;
    bits.push(value>>1,value&1);
  }
  return bits;
}
function word(bits,start,length){
  let value=0;for(let i=start;i<start+length;i++)value=2*value+bits[i];
  return value;
}
function linkData(dibit,duid){
  const symbols=[];let corrected=0;
  for(const start of linkStarts){
    const bits=slice(dibit,start,40);
    if(!bits)return null;
    for(let n=0;n<40;n+=10){
      const value=readHamming10(word(bits,n,10));
      if(!value)return null;
      corrected+=value.corrected;symbols.push(value.value);
    }
  }
  if(!rsValid(symbols,duid===5?12:8))return null;
  const data=new Uint8Array(duid===5?9:12);
  for(let n=0;n<data.length*8;n++)data[n>>3]|=((symbols[Math.floor(n/6)]>>(5-n%6))&1)<<(7-n%8);
  return {data,corrected};
}
export function readImbeChannelWord(bits){
  const ordered=new Uint8Array(144);
  for(let i=0;i<144;i++){
    const row=Math.floor(i/24),col=i%24;
    ordered[i]=bits[col*6+(col%2?(row^1):row)];
  }
  const seed=readGolay(word(ordered,0,23));
  if(!seed)return null;
  let state=16*seed.value;
  for(let i=23;i<137;i++){
    state=(173*state+13849)&65535;ordered[i]^=state>>15;
  }
  const out=new Uint8Array(11);let position=0,corrected=0;
  for(const [start,width,size] of [[0,12,23],[23,12,23],[46,12,23],[69,12,23],[92,11,15],[107,11,15],[122,11,15],[137,7,7]]){
    const code=word(ordered,start,size);
    const decoded=start===0?seed:size===23?readGolay(code):size===15?readHamming15(code):{value:code,corrected:0};
    if(!decoded)return null;
    corrected+=decoded.corrected;
    for(let i=width-1;i>=0;i--,position++)out[position>>3]|=((decoded.value>>i)&1)<<(7-position%8);
  }
  return {bytes:out,corrected};
}
export function readClearLdu(dibit,frame,prev,distanceSymbols,tolerance=0){
  if(!prev||prev.nac!==frame.nac||prev.inverted!==frame.inverted)return;
  const fromHeader=prev.duid===0&&prev.hdu?.clear&&prev.hdu.keyId===0&&frame.duid===5;
  if(!fromHeader&&!(prev.voice?.bytes&&((prev.duid===5&&frame.duid===10)||(prev.duid===10&&frame.duid===5))))return;
  if(Math.abs(distanceSymbols-(fromHeader?396:864))>tolerance)return;
  const group=fromHeader?prev.hdu.group:prev.voice.group;
  if(dibit(863)==null)return {error:'Unidade de voz truncada'};
  const link=linkData(dibit,frame.duid);
  if(!link)return {error:'Paridade inválida na sinalização de voz'};
  const {data}=link;
  if(frame.duid===5&&(data[0]!==0||data[1]!==0||(data[2]&0x40)||data[4]*256+data[5]!==group))
    return {error:'Controle de enlace incompatível ou protegido'};
  if(frame.duid===10&&(data[9]!==0x80||data[10]!==0||data[11]!==0))return {error:'Continuidade em claro não confirmada'};
  const bytes=new Uint8Array(99);let corrected=0;
  for(let i=0;i<voiceStarts.length;i++){
    const decoded=readImbeChannelWord(slice(dibit,voiceStarts[i],144));
    if(!decoded)return {error:'Paridade inválida em quadro de voz '+(i+1)};
    bytes.set(decoded.bytes,i*11);corrected+=decoded.corrected;
  }
  return {bytes,group,sequence:fromHeader?1:prev.voice.sequence+1,voiceCorrections:corrected,linkCorrections:link.corrected};
}
