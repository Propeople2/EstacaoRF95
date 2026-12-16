// HRPT MSU-MR instrument records, after the spacecraft transport has been removed.
const sync=[2,24,167,163,146,221,154,191];
const frameBytes=11850,width=1572;
export const maxMsumrBytes=frameBytes*2048;
const transportBytes=1024,payloadBytes=948;
export const maxMeteorCaduBytes=Math.ceil((maxMsumrBytes+frameBytes)/payloadBytes)*transportBytes;
export function openMeteorCadu(input){
  if(!input.length||input.length%transportBytes||input.length>maxMeteorCaduBytes)
    throw Error('Use CADUs Meteor completos de 1.024 bytes dentro do limite de 2.048 linhas.');
  const count=input.length/transportBytes,stream=new Uint8Array(count*payloadBytes);
  for(let n=0;n<count;n++){
    const start=n*transportBytes;
    if(input[start]!==26||input[start+1]!==207||input[start+2]!==252||input[start+3]!==29)
      throw Error('Marcador de transporte inválido no CADU '+(n+1)+'.');
    let position=n*payloadBytes;
    for(let part=0;part<4;part++){
      const from=start+22+256*part,size=part===3?234:238;
      stream.set(input.subarray(from,from+size),position);position+=size;
    }
  }
  // Look for the instrument marker at any bit phase. Require the following
  // marker at exactly one record interval before accepting a line.
  const byteAt=(i,phase)=>phase?((stream[i]<<phase)|(stream[i+1]>>>(8-phase)))&255:stream[i];
  let first=-1;
  for(let i=0;i<=Math.min(frameBytes,stream.length-sync.length)&&first<0;i++){
    for(let phase=0;phase<8;phase++){
      if(i+sync.length+(phase?1:0)>stream.length||byteAt(i,phase)!==sync[0])continue;
      if(!sync.every((v,k)=>byteAt(i+k,phase)===v))continue;
      first=i*8+phase;break;
    }
  }
  let last=first;
  if(first>=0)while(last+8*(frameBytes+sync.length)<=stream.length*8){
    const next=last+8*frameBytes;
    if(!sync.every((v,k)=>byteAt((next>>3)+k,next%8)===v))
      throw Error('Descontinuidade entre marcadores MSU-MR no transporte.');
    last=next;
  }
  if(first<0||last===first)throw Error('São necessários dois marcadores MSU-MR consecutivos para confirmar uma linha.');
  const bytes=new Uint8Array((last-first)/8);
  for(let i=0;i<bytes.length;i++)bytes[i]=byteAt((first>>3)+i,first%8);
  return {...openMsumr(bytes),transport:{count,firstBit:first,remainingBits:stream.length*8-last}};
}
export function openMsumr(bytes){
  if(!bytes.length||bytes.length%frameBytes||bytes.length>maxMsumrBytes)
    throw Error('Use de 1 a 2.048 linhas MSU-MR completas de 11.850 bytes.');
  const height=bytes.length/frameBytes,serial=bytes[12]>>4;
  for(let line=0;line<height;line++){
    const start=line*frameBytes;
    if(!sync.every((value,i)=>bytes[start+i]===value))throw Error('Sincronismo MSU-MR inválido na linha '+(line+1)+'.');
    if((bytes[start+12]>>4)!==serial)throw Error('O identificador do instrumento mudou entre linhas.');
  }
  return {bytes,height,width,serial};
}
export function msumrChannel(product,channel){
  if(!Number.isInteger(channel)||channel<1||channel>6)throw Error('Selecione um canal MSU-MR de 1 a 6.');
  const pixels=new Uint16Array(product.width*product.height);
  for(let y=0;y<product.height;y++){
    for(let x=0;x<width;x++){
      const bit=(x%4)*10,offset=y*frameBytes+50+Math.floor(x/4)*30+(channel-1)*5+(bit>>3);
      pixels[y*width+x]=((product.bytes[offset]*256+product.bytes[offset+1])>>(6-bit%8))&1023;
    }
  }
  return pixels;
}
export function msumrPgm(product,pixels){
  const data=new Uint8Array(pixels.length*2);
  pixels.forEach((value,i)=>{data[2*i]=value>>>8;data[2*i+1]=value&255;});
  return new Blob(['P5\n'+product.width+' '+product.height+'\n1023\n',data],{type:'image/x-portable-graymap'});
}
