import {dqpskSymbols} from './dqpsk-symbols.js';
import {readBschAir,tetraWhitening} from './tetra-bsch.js';

const baud=18000;
const training=[3,0,0,1,2,1,3,0,3,2,2,1,3,0,0,1,2,1,3];
function* syncBursts(symbols){
  for(let start=0;start+255<=symbols.length;start++){
    if(symbols[start+107]!==3||!training.every((d,i)=>d===symbols[start+107+i]))continue;
    const slot=symbols.subarray(start,start+255);
    if(slot.includes(4))continue;
    const packed=new Uint8Array(64);
    for(let k=0;k<255;k++)packed[k>>2]|=slot[k]<<(6-2*(k%4));
    const row=readBschAir(packed).rows.find(item=>item.bitOffset===0);
    if(row){yield {start,row};start+=254;}
  }
}
export function readBschIq({iq,rate,offsetHz}){
  if(rate<72000||!Number.isFinite(offsetHz)||Math.abs(offsetHz)+12500>rate*.45)
    throw Error('Use I/Q a partir de 72 kS/s com margem de 12,5 kHz para o canal TETRA.');
  const found=[];
  for(const {symbols,phase,quarter} of dqpskSymbols(iq,rate,baud,offsetHz)){
    for(const {start,row} of syncBursts(symbols)){
      const {bitOffset,offset,...fields}=row;
      found.push({...fields,sampleOffset:Math.round((phase+4*(start+1))*quarter)});
    }
  }
  const rows=[];
  for(const r of found.sort((a,b)=>a.sampleOffset-b.sampleOffset)){
    const last=rows.at(-1);
    if(!last||r.sampleOffset-last.sampleOffset>rate/baud)rows.push(r);
    else if(r.distance<last.distance)rows[rows.length-1]=r;
  }
  return {rows,baud};
}

const tail='1011011100000110101101';
const normal='1101000011101001110100';
// EN 300 392-2 §8.2.3.2. Systematic (30,14) parity, most-significant bit first.
const accessParity=[0x9b60,0x2de0,0xfc20,0xe03c,0x983a,0x5436,0x2c2e,0xffdf,0x8339,0x42b5,0x21ad,0x1273,0x096b,0x04e7];
function assignedMarker(bits){
  let parity=0,marker=0;
  for(let i=0;i<14;i++)if(bits[i])parity^=accessParity[i];
  for(let i=0;i<16;i++)if(bits[14+i]!==((parity>>>(15-i))&1))return null;
  for(let i=2;i<8;i++)marker=2*marker+bits[i];
  return (bits[0]||bits[1])&&marker>=4?marker:null;
}

export function readTetraTestVoice({iq,rate,offsetHz}){
  if(!Number.isInteger(rate)||rate<72000||rate>384000||!Number.isFinite(offsetHz)||Math.abs(offsetHz)+12500>rate*.45||
    iq.length%2||iq.length>rate*6||iq.length<2*rate*.10)
    throw Error('Use de 0,10 a 3 s de I/Q CI8 entre 72 e 384 kS/s, com margem de 12,5 kHz no canal.');
  let best=null,testSync=false;
  for(const {symbols,phase,quarter} of dqpskSymbols(iq,rate,baud,offsetHz)){
    for(const {start,row} of syncBursts(symbols)){
      // TS 100 394-1 Annex E test network. Anchor TN1 of frame 18 to the following TN3 traffic.
      if(row.mcc!==1||row.mnc!==1||!row.colour||row.slot!==1||row.frame!==18)continue;
      testSync=true;
      const seed=((1<<22)|(1<<8)|(row.colour<<2)|3)>>>0;
      const voiceMask=tetraWhitening(432,seed),accessMask=tetraWhitening(30,seed);
      const channel=new Uint8Array(17*864),slots=[];
      let stopReason='Fim da alocação de teste';
      for(let index=0;index<17;index++){
        const first=start+(6+4*index)*255;
        if(first+255>symbols.length){stopReason='Fim do recorte';break;}
        const burst=symbols.subarray(first,first+255);
        const bit=i=>(burst[i>>1]>>>(1-i%2))&1;
        const equal=(sequence,offset)=>Array.from(sequence).every((value,i)=>bit(offset+i)===Number(value));
        if(burst.includes(4)||!equal(normal,244)||!equal(tail.slice(10),0)||!equal(tail.slice(0,10),500)){
          stopReason='Rajada ausente ou sem treinamento de voz em slot inteiro';break;
        }
        const access=Uint8Array.from(accessMask,(mask,k)=>mask^bit(k<14?230+k:252+k));
        const marker=assignedMarker(access);
        if(marker===null||(slots.length&&marker!==slots[0].marker)){stopReason='Atribuição AACH inválida ou alterada';break;}
        for(let k=0;k<432;k++)channel[index*864+2*k]=voiceMask[k]^bit(k<216?k+14:k+66);
        slots.push({frame:index+1,slot:3,marker,sampleOffset:Math.round((phase+4*(first+1))*quarter)});
      }
      if(slots.length&&(!best||slots.length>best.slots.length)){
        best={channel:channel.slice(0,slots.length*864),slots,colour:row.colour,mcc:row.mcc,mnc:row.mnc,
          stopReason,syncSampleOffset:Math.round((phase+4*(start+1))*quarter)};
      }
    }
  }
  if(!best)throw Error(testSync?'Sem rajadas TCH/S válidas na alocação ETSI TN3.':'Sem BSCH válido da célula de ensaio ETSI no recorte.');
  return best;
}
