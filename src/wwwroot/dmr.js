import {readAmbeChannelWord} from './ambe-channel.js';
const frameBytes=33;
const syncWordBits=24;
const syncWords=[
  ['755fd7df75f7','Base','voice',null],['dff57d75df5d','Base','data',null],
  ['7f7d5dd57dfd','Móvel','voice',null],['d5d7f77fd757','Móvel','data',null],
  ['5d577f7757ff','Direto','voice',1],['f7fdd5ddfd55','Direto','data',1],
  ['7dffd5f55d5f','Direto','voice',2],['d7557f5ff7f5','Direto','data',2]
].map(([hex,origin,kind,slot])=>{
  const dibits=Array.from({length:24},(_,index)=>(Number.parseInt(hex[index>>1],16)>>(index%2?0:2))&3);
  const levels=dibits.map(value=>value===1?1:-1);
  const mean=levels.reduce((sum,value)=>sum+value,0)/levels.length;
  return {hex,origin,kind,slot,high:Number.parseInt(hex.slice(0,6),16),low:Number.parseInt(hex.slice(6),16),
    signs:levels.reduce((word,value)=>(word<<1)|Number(value<0),0),levels,mean,energy:levels.length*(1-mean*mean)};
});
const dataTypes=['Cabeçalho PI','Cabeçalho de voz LC','Terminador LC','CSBK','Cabeçalho MBC',
  'Continuação MBC','Cabeçalho de dados','Dados 1/2','Dados 3/4','Ocioso','Dados taxa 1','USBD'];

function bitCount(word){
  let count=0;
  while(word){word&=word-1;count++;}
  return count;
}
// ETSI TS 102 361-1 Annex B.3.1, shortened extended Golay.
function slotCode(value){
  let parity=value<<11;
  for(let bit=18;bit>=11;bit--)if(parity&(1<<bit))parity^=0xc75<<(bit-11);
  const word=(value<<11)|parity;
  return (word<<1)|(bitCount(word)&1);
}
const slotCodes=Uint32Array.from({length:256},(_,value)=>slotCode(value));
function slotType(code){
  for(let value=0;value<slotCodes.length;value++){
    const corrected=bitCount(code^slotCodes[value]);
    if(corrected<=3){
      const id=value&15;
      return {colour:value>>4,dataType:id,label:dataTypes[id]??'Reservado',corrected};
    }
  }
  return null;
}
function field(read,offset,length){
  let value=0;
  for(let bit=0;bit<length;bit++)value=(value<<1)|read(offset+bit);
  return value;
}
export function dmrSync(high,low,tolerance=0){
  for(const pattern of syncWords){
    const errors=bitCount(high^pattern.high)+bitCount(low^pattern.low);
    if(errors<=tolerance)return {pattern,errors};
  }
  return null;
}
export function dmrBurst(read,match=dmrSync(field(read,108,syncWordBits),field(read,132,syncWordBits))){
  if(!match)return null;
  const {pattern,errors}=match;
  const {hex,origin,kind,slot}=pattern;
  const code=kind==='data'?(field(read,98,10)<<10)|field(read,156,10):null;
  const type=code===null?null:slotType(code);
  const link=type?dmrLinkControl(read,type.dataType):null;
  return {sync:hex,origin,kind,directSlot:slot,syncErrors:errors,slotType:type,...(link?{link}:{})};
}

function clearGroupVoice(header,row,read){
  if(!header?.link?.valid||header.slotType?.dataType!==1||header.link.call!=='group'||
    header.link.privacy||header.link.protectedLink||row.kind!=='voice'||
    row.origin!==header.origin||row.directSlot!==header.directSlot)return;
  return readVoiceBurst(read,header.link.destination);
}
function readVoiceBurst(read,group){
  const bytes=new Uint8Array(21);
  let corrections=0;
  for(let n=0;n<3;n++){
    const word=readAmbeChannelWord(i=>{
      const bit=n*72+i;
      return read(bit<108?bit:bit+48);
    });
    if(!word)return {error:'Paridade de voz inválida'};
    bytes.set(word.bytes,n*7);
    corrections+=word.corrections;
  }
  return {bytes,corrections,group};
}

const qrBasis=[0x273,0x4e5,0x9c9,0x11e2,0x21b7,0x411e,0x804f];
function embeddedCode(value){
  return qrBasis.reduce((code,basis,i)=>value&(1<<i)?code^basis:code,0);
}
const hammingChecks=[[0,1,2,3,5,7,8],[1,2,3,4,6,8,9],[2,3,4,5,7,9,10],
  [0,1,2,4,6,7,10],[0,2,5,6,8,9,10]];
function matchesEmbeddedLink(raw,header){
  const bits=new Uint8Array(128),data=new Uint8Array(9);
  for(let i=0;i<128;i++)bits[i===127?127:(16*i)%127]=raw[i];
  let next=0,checksum=0;
  for(let col=0;col<16;col++){
    let parity=0;
    for(let row=0;row<8;row++)parity^=bits[row*16+col];
    if(parity)return false;
  }
  for(let r=0;r<7;r++){
    const row=bits.subarray(16*r,16*r+16);
    if(hammingChecks.some((check,j)=>check.reduce((p,i)=>p^row[i],0)!==row[11+j]))return false;
    for(let i=0;i<(r<2?11:10);i++,next++)data[next>>3]|=row[i]<<(7-next%8);
    if(r>=2)checksum=2*checksum+row[10];
  }
  const addr=i=>data[i]*65536+data[i+1]*256+data[i+2];
  return data.reduce((a,b)=>a+b,0)%31===checksum&&data[0]===0&&data[1]===0&&!(data[2]&64)&&
    addr(3)===header.link.destination&&addr(6)===header.link.source;
}

function extendVoiceSuperframe(row,header,following){
  if(!row.voice?.bytes||following.length!==5)return false;
  const fragments=[],parts=[row.voice.bytes];
  let corrections=row.voice.corrections;
  for(let i=0;i<5;i++){
    const read=following[i];
    if(dmrSync(field(read,108,24),field(read,132,24)))return false;
    const emb=(field(read,108,8)<<8)|field(read,148,8);
    const expected=embeddedCode(header.slotType.colour*8+[1,3,3,2,0][i]);
    if(bitCount(emb^expected)>2)return false;
    if(i<4)for(let j=116;j<148;j++)fragments.push(read(j));
    const part=readVoiceBurst(read,row.voice.group);
    if(!part.bytes)return false;
    parts.push(part.bytes);corrections+=part.corrections;
  }
  if(!matchesEmbeddedLink(fragments,header))return false;
  const bytes=new Uint8Array(126);
  parts.forEach((part,i)=>bytes.set(part,21*i));
  row.voice={bytes,corrections,group:row.voice.group};
  return true;
}

function receiveVoice(row,read,following,header,continuation,start){
  if(!header)return false;
  row.voice=clearGroupVoice(header,row,read);
  if(!row.voice?.bytes)return false;
  const full=extendVoiceSuperframe(row,header,following);
  // A bare repeater sync has no slot or address. Require the embedded group LC.
  if(!full&&(continuation||!row.directSlot)){delete row.voice;return false;}
  row.voice.callStart=start;
  return full;
}

export function inspectDmrBinary(bytes,invert=false){
  if(!bytes.length||bytes.length%frameBytes!==0)
    throw new Error('Abra um arquivo com rajadas DMR de 33 bytes alinhadas, sem o CACH.');
  const rows=[];
  const bursts=bytes.length/frameBytes;
  let chain=null;
  for(let index=0;index<bursts;index++){
    const offset=index*frameBytes;
    const read=bit=>(((bytes[offset+(bit>>3)]>>(7-(bit&7)))&1)^(invert&&bit%2===0?1:0));
    const burst=dmrBurst(read);
    if(burst){
      const previous=rows.at(-1);
      const continuing=chain?.next===index;
      const header=continuing?chain.header:previous?.index===index-1?previous:null;
      const following=index+5>=bursts?[]:Array.from({length:5},(_,n)=>bit=>
        ((bytes[offset+(n+1)*frameBytes+(bit>>3)]>>(7-bit%8))&1)^(invert&&bit%2===0?1:0));
      chain=receiveVoice(burst,read,following,header,continuing,header?.index)?{header,next:index+6}:null;
      rows.push({index,...burst});
    }
  }
  return {format:'binary',bursts,unidentified:bursts-rows.length,polarity:invert?'inverted':'normal',rows};
}

export const dmrAudioRate=24000;
const samplesPerSymbol=5;
const frameSymbols=132;
const halfSyncOffset=54*samplesPerSymbol;

function thresholds(samples){
  const block=dmrAudioRate/4;
  const bias=new Float32Array(Math.ceil(samples.length/block));
  for(let index=0;index<bias.length;index++){
    const points=[];
    for(let offset=Math.max(0,index*block-block/2);offset<Math.min(samples.length,(index+1)*block+block/2);offset+=17)
      points.push(samples[offset]);
    points.sort((a,b)=>a-b);
    bias[index]=(points[Math.floor(points.length*.05)]+points[Math.floor(points.length*.95)])/2;
  }
  return {bias,block};
}
function fitDmrSync(samples,offset,pattern,polarity){
  let sum=0,energy=0,product=0;
  for(let index=0;index<24;index++){
    const value=samples[offset+index*samplesPerSymbol]*polarity;
    sum+=value;
    energy+=value*value;
    product+=value*(pattern.levels[index]-pattern.mean);
  }
  const gain=product/pattern.energy,dc=sum/24-gain*pattern.mean;
  if(gain<.004)return null;
  const residual=Math.max(0,energy-sum*sum/24-gain*product)/(24*gain*gain);
  return residual<=.085?{gain,dc,residual}:null;
}

export function inspectDmrAudio(samples,invert=false){
  const {bias,block}=thresholds(samples);
  const candidates=[];
  const polarity=invert?-1:1;
  for(let phase=0;phase<samplesPerSymbol;phase++){
    let signs=0;
    for(let sample=phase;sample<samples.length;sample+=samplesPerSymbol){
      signs=((signs<<1)|Number((samples[sample]-bias[Math.floor(sample/block)])*polarity<0))&0xffffff;
      const syncStart=sample-23*samplesPerSymbol;
      const frameStart=syncStart-halfSyncOffset;
      if(frameStart<0||frameStart+(frameSymbols-1)*samplesPerSymbol>=samples.length)continue;
      for(const pattern of syncWords){
        const errors=bitCount(pattern.signs^signs);
        if(errors>1)continue;
        const fit=fitDmrSync(samples,syncStart,pattern,polarity);
        if(!fit)continue;
        const read=bit=>{
          const value=(samples[frameStart+(bit>>1)*samplesPerSymbol]*polarity-fit.dc)/fit.gain;
          return bit%2===0?Number(value<0):Number(Math.abs(value)>=2/3);
        };
        const row=dmrBurst(read,{pattern,errors});
        if(errors&&row.kind==='data'&&!row.slotType)continue;
        candidates.push({row,frameStart,residual:fit.residual,outerLevel:fit.gain,read});
      }
    }
  }
  const chosen=[];
  const quality=candidate=>candidate.residual+candidate.row.syncErrors*.2+(candidate.row.kind==='data'?
    candidate.row.slotType?candidate.row.slotType.corrected*.02:.4:0);
  candidates.sort((a,b)=>a.frameStart-b.frameStart);
  for(const candidate of candidates){
    const prior=chosen.at(-1);
    if(!prior||candidate.frameStart-prior.frameStart>=4*samplesPerSymbol)chosen.push(candidate);
    else if(quality(candidate)<quality(prior))chosen[chosen.length-1]=candidate;
  }
  for(let i=1;i<chosen.length;i++){
    const current=chosen[i];
    // One TDMA slot repeats every 60 ms. The alternate slot may carry another call.
    const expected=current.frameStart-.06*dmrAudioRate;
    let j=i-1;
    while(j>=0&&chosen[j].frameStart>expected+samplesPerSymbol)j--;
    const slotPeriod=dmrAudioRate*.06;
    let previous=j>=0&&Math.abs(chosen[j].frameStart-expected)<=samplesPerSymbol?chosen[j]:null;
    let continuing=false;
    if(!previous?.row.link){
      const priorStart=current.frameStart-6*slotPeriod;
      let k=i-1;
      while(k>=0&&chosen[k].frameStart>priorStart+samplesPerSymbol)k--;
      if(k>=0&&Math.abs(chosen[k].frameStart-priorStart)<=samplesPerSymbol&&chosen[k].callHeader){
        previous=chosen[k].callHeader;continuing=true;
      }
    }
    const following=current.frameStart+5*slotPeriod+(frameSymbols-1)*samplesPerSymbol>=samples.length?[]:
      Array.from({length:5},(_,n)=>bit=>current.read(bit+(n+1)*slotPeriod*2/samplesPerSymbol));
    if(receiveVoice(current.row,current.read,following,previous?.row,continuing,previous?.frameStart))
      current.callHeader=previous;
  }
  return {format:'audio',bursts:null,unidentified:null,polarity:invert?'inverted':'normal',rate:dmrAudioRate,
    sampleCount:samples.length,duration:samples.length/dmrAudioRate,
    rows:chosen.map(({row,frameStart,residual,outerLevel},index)=>({index,sample:frameStart,
      offsetSeconds:frameStart/dmrAudioRate,fitError:Math.sqrt(residual),outerLevel,...row}))};
}
import {dmrLinkControl} from './dmr-link.js';

