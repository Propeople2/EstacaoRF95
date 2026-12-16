// MetOp AVHRR/3 unsegmented CCSDS instrument packets. Image words follow
// SatDump 1.2.2 AVHRRReader::work_metop / line2image (five 10-bit slots).
import {ccsdsConventional,repairColumn} from './rs-column.js';

export const avhrrBands=['1','2','3A','3B','4','5'];
const width=2048,packetBytes=12966;
// AVHRR/3 scans at 6 Hz. A separation longer than 1.5 nominal periods
// indicates a discontinuity, irrespective of the AOS frame counters.
const scanGapUs=250000;
export const maxAvhrrBytes=2048*packetBytes;
export const maxMetopCaduBytes=48*1024*1024;
const randomizer=new Uint8Array(1020);
// CCSDS legacy 255-bit sequence, reset to all ones after each ASM.
for(let i=0,state=255;i<randomizer.length*8;i++){
  randomizer[i>>3]|=(state&1)<<(7-i%8);
  state=(state>>1)|(((state^(state>>3)^(state>>5)^(state>>7))&1)<<7);
}
// CCSDS (255,223) uses a dual basis on the wire. Transform each symbol
// to the conventional field representation used by repairColumn.
const dualBasis=[0x8d,0xef,0xec,0x86,0xfa,0x99,0xaf,0x7b];
const toDual=new Uint8Array(256),toConventional=new Uint8Array(256);
for(let value=0;value<256;value++){
  const dual=dualBasis.reduce((result,column,bit)=>value&(128>>bit)?result^column:result,0);
  toDual[value]=dual;toConventional[dual]=value;
}

function normalizeRawCadu(input){
  const bytes=input.slice();
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const codes=new Uint8Array(1020),discarded=new Set();
  let correctedFrames=0,correctedSymbols=0;
  for(let base=0;base<bytes.length;base+=1024){
    if(view.getUint32(base)!==0x1acffc1d)throw Error('Marcador ou versão AOS incompatível com CADU MetOp.');
    for(let i=0;i<codes.length;i++)codes[i]=toConventional[bytes[base+4+i]^randomizer[i]];
    let corrected=0;
    try{
      for(let col=0;col<4;col++)corrected+=repairColumn(codes,4,col,32,'Paridade CADU MetOp inválida.',ccsdsConventional);
    }catch(error){
      if(error.message!=='Paridade CADU MetOp inválida.')throw error;
      if(bytes[base+4]>>>6===1)throw Error('A representação CCSDS mudou entre os quadros CADU MetOp.');
      discarded.add(base);continue;
    }
    if(bytes[base+4]>>>6===1&&toDual[codes[0]]>>>6===2)
      throw Error('A representação CCSDS mudou entre os quadros CADU MetOp.');
    if(corrected){correctedFrames++;correctedSymbols+=corrected;}
    for(let i=0;i<codes.length;i++)bytes[base+4+i]=toDual[codes[i]];
  }
  return {bytes,discarded,reedSolomon:{checkedFrames:bytes.length/1024,correctedFrames,correctedSymbols,discardedFrames:discarded.size}};
}

export function openMetopCadu(bytes,recover=false){
  if(!bytes.length||bytes.length%1024||bytes.length>maxMetopCaduBytes)
    throw Error('CADU MetOp truncado ou tamanho incompatível.');
  let rawFrames=0,plainFrames=0;
  for(let base=0;base<Math.min(bytes.length,8*1024);base+=1024){
    const version=bytes[base+4]>>>6;
    if(version===2)rawFrames++;
    if(version===1)plainFrames++;
  }
  const checked=rawFrames>plainFrames?normalizeRawCadu(bytes):null;
  if(checked)bytes=checked.bytes;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const partial=new Uint8Array(65542),packets=[],offsets=[],gaps=[];
  let used=0,needed=0,packetOffset=0,previous=null,previousBase=null,spacecraft=null,frames=0,duplicates=0;
  let leadingBytes=0,acquired=false;
  function consume(begin,end,multiple){
    let pos=begin;
    while(pos<end){
      if(!used){packetOffset=pos;needed=6;}
      const count=Math.min(end-pos,needed-used);
      partial.set(bytes.subarray(pos,pos+count),used);pos+=count;used+=count;
      if(used<needed)break;
      if(needed===6){
        if(partial[0]>>5)throw Error('Versão de pacote incompatível no CADU MetOp.');
        needed=7+partial[4]*256+partial[5];continue;
      }
      const apid=(partial[0]&7)*256+partial[1];
      if(apid===103||apid===104){
        if(needed!==packetBytes||packets.length>=2048)throw Error('Tamanho ou quantidade de linhas AVHRR incompatível.');
        packets.push(partial.slice(0,needed));offsets.push(packetOffset);
      }
      used=needed=0;
      if(!multiple&&pos!==end)throw Error('Ponteiro CADU diverge do fim do pacote.');
    }
  }
  for(let base=0;base<bytes.length;base+=1024){
    if(checked?.discarded.has(base))continue;
    if(view.getUint32(base)!==0x1acffc1d||bytes[base+4]>>>6!==1)
      throw Error('Marcador ou versão AOS incompatível com CADU MetOp.');
    if((bytes[base+5]&63)!==9)continue;
    const scid=(bytes[base+4]&63)*4+(bytes[base+5]>>>6);
    if(![11,12,13].includes(scid)||spacecraft!==null&&spacecraft!==scid)
      throw Error('Identidade MetOp incompatível entre quadros.');
    spacecraft=scid;
    const sequence=view.getUint32(base+5)&0xffffff;
    if(previous!==null&&sequence!==((previous+1)&0xffffff)){
      if(!recover)throw Error('Lacuna ou repetição no canal virtual 9.');
      if(sequence===previous){
        // The ASM, header and packet zone must match. Parity has already been handled.
        if(!bytes.subarray(base,base+896).every((value,i)=>value===bytes[previousBase+i]))
          throw Error('Cópias divergentes do mesmo quadro no canal virtual 9.');
        duplicates++;continue;
      }
      const missing=(sequence-previous-1)&0xffffff;
      if(missing>0x7fffff)throw Error('Quadros fora de ordem no canal virtual 9.');
      gaps.push({boundary:packets.length,previousCounter:previous,nextCounter:sequence,
        nextFrameByteOffset:base,missingFrames:missing,abandonedBytes:used,skippedContinuationBytes:0});
      used=needed=0;acquired=false;
    }
    previous=sequence;previousBase=base;frames++;
    const pointer=view.getUint16(base+12)&2047,start=base+14,end=start+882;
    if(pointer===2046){
      if(used)throw Error('Pacote interrompido por quadro ocioso.');
      continue;
    }
    if(pointer!==2047&&pointer>=882)throw Error('Ponteiro de pacote CADU inválido.');
    const boundary=pointer===2047?end:start+pointer;
    if(used)consume(start,boundary,false);
    else if(boundary>start){
      if(acquired)throw Error('Continuação de pacote CADU sem cabeçalho.');
      if(gaps.length)gaps.at(-1).skippedContinuationBytes+=boundary-start;
      else leadingBytes+=boundary-start;
    }
    if(pointer!==2047){
      acquired=true;
      if(used)throw Error('Pacote interrompido pelo ponteiro CADU.');
      consume(boundary,end,true);
    }
  }
  if(!packets.length)throw Error('Sem linha AVHRR completa no canal virtual 9.');
  const joined=new Uint8Array(packets.length*packetBytes);
  packets.forEach((p,i)=>joined.set(p,i*packetBytes));
  const product=openAvhrr(joined);
  product.rows.forEach((row,i)=>{row.caduByteOffset=offsets[i];});
  product.transport={spacecraft,vcid:9,frames,leadingBytes,trailingBytes:used,
    ...(checked?{inputRandomized:true,reedSolomon:checked.reedSolomon}:{}),
    ...(recover?{recover:true,gaps,duplicates}:{})};
  setAvhrrSpans(product,gaps.map(gap=>gap.boundary));
  return product;
}

function setAvhrrSpans(product,frameBoundaries=[]){
  const bounds=[...new Set([0,...frameBoundaries,...product.scanGaps.map(gap=>gap.boundary),product.rows.length])].sort((a,b)=>a-b);
  if(bounds.length>2)product.spans=bounds.slice(0,-1).map((first,i)=>({first,end:bounds[i+1]}));
}

export function openAvhrr(bytes){
  if(!bytes.length||bytes.length>maxAvhrrBytes||bytes.length%packetBytes)
    throw Error('Tamanho de pacote AVHRR incompatível ou arquivo truncado.');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),rows=[],scanGaps=[];
  let previousTime=null;
  for(let start=0;start<bytes.length;start+=packetBytes){
    const header=view.getUint16(start),apid=header&2047,seq=view.getUint16(start+2);
    if(header>>>11!==1||![103,104].includes(apid)||seq>>>14!==3||view.getUint16(start+4)!==12959)
      throw Error('Pacote CCSDS incompatível com AVHRR MetOp (APID 103/104).');
    const day=view.getUint16(start+6),ms=view.getUint32(start+8),us=view.getUint16(start+12);
    if(ms>=86400000||us>=1000)throw Error('Hora do pacote AVHRR inválida.');
    const iso=new Date(Date.UTC(2000,0,1)+day*86400000+ms).toISOString().replace('Z',String(us).padStart(3,'0')+'Z');
    const timeUs=(day*86400000+ms)*1000+us;
    if(previousTime!==null){
      const elapsedUs=timeUs-previousTime;
      if(elapsedUs<=0)throw Error('Linhas AVHRR fora de ordem ou repetidas.');
      if(elapsedUs>scanGapUs)scanGaps.push({boundary:rows.length,previousUtc:rows.at(-1).utc,nextUtc:iso,elapsedUs});
    }
    previousTime=timeUs;
    rows.push({apid,sequence:seq&16383,utc:iso,offset:start});
  }
  const product={width,height:rows.length,rows,bytes,scanGaps};
  setAvhrrSpans(product);
  return product;
}

export function avhrrChannel(product,band){
  const slot={1:0,2:1,'3A':2,'3B':2,4:3,5:4}[band];
  if(slot===undefined)throw Error('Canal AVHRR inválido.');
  const pixels=new Uint16Array(product.width*product.height),valid=[];
  for(const [y,row] of product.rows.entries()){
    valid[y]=!(band==='3A'&&row.apid!==103||band==='3B'&&row.apid!==104);
    if(!valid[y])continue;
    for(let x=0;x<width;x++){
      const bit=(55+x*5+slot)*10,i=row.offset+20+(bit>>3);
      pixels[y*width+x]=((product.bytes[i]<<8|product.bytes[i+1])>>>(6-(bit&7)))&1023;
    }
  }
  return {pixels,valid};
}

export function avhrrPam(product,channel){
  const header=new TextEncoder().encode('P7\nWIDTH '+width+'\nHEIGHT '+product.height+'\nDEPTH 2\nMAXVAL 1023\nTUPLTYPE GRAYSCALE_ALPHA\nENDHDR\n');
  const data=new Uint8Array(header.length+4*channel.pixels.length);
  data.set(header);
  const view=new DataView(data.buffer,header.length);
  channel.pixels.forEach((v,i)=>{
    view.setUint16(4*i,v);view.setUint16(4*i+2,channel.valid[Math.floor(i/width)]?1023:0);
  });
  return data;
}
