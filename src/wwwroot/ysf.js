import {viterbi} from './m17.js';
import {decodeGolay24128} from './m17-lich.js';
import {fmDiscriminatorAudio} from './fm-baseband.js';
import {readAmbeChannelWord} from './ambe-channel.js';
import {readImbeChannelWord} from './p25-voice.js';

export const ysfAudioRate=24000;
const sync=Uint8Array.of(0xd4,0x71,0xc9,0x63,0x4d),frameBytes=120;
const baud=4800,stride=ysfAudioRate/baud,levels=[1,3,-1,-3];
const whitening=Uint8Array.of(0x93,0xd7,0x51,0x21,0x9c,0x2f,0x6c,0xd0,0xef,0x0f,
  0xf8,0x3d,0xf1,0x73,0x20,0x94,0xed,0x1e,0x7c,0xd8);
const wireBit=(bytes,index)=>(bytes[index>>>3]>>>(7-(index&7)))&1;
const hex=bytes=>Array.from(bytes,value=>value.toString(16).toUpperCase().padStart(2,'0')).join('');

function crcGsm(bytes){
  let value=0;
  for(const byte of bytes){
    value^=byte<<8;
    for(let bit=0;bit<8;bit++)value=((value<<1)^((value&0x8000)?0x1021:0))&0xffff;
  }
  return value^0xffff;
}

function deinterleaveDibits(bytes,columns){
  return Uint8Array.from({length:bytes.length*8},(_,index)=>{
    const dibit=index>>>1;
    return wireBit(bytes,(dibit%columns)*40+Math.floor(dibit/columns)*2+(index&1));
  });
}

export function decodeYsfFich(bytes){
  if(!(bytes instanceof Uint8Array)||bytes.length!==25)return null;
  const convolution=viterbi(deinterleaveDibits(bytes,5));
  const bits=Uint8Array.from({length:96},(_,index)=>wireBit(convolution.bytes,index));
  const decoded=decodeGolay24128(bits);
  if(!decoded)return null;
  const [first,second,third,fourth,high,low]=decoded.bytes;
  const crc=(high<<8)|low;
  if(crcGsm(decoded.bytes.subarray(0,4))!==crc)return null;
  return {fi:first>>>6,cm:(first>>>2)&3,bn:first&3,bt:second>>>6,fn:(second>>>3)&7,ft:second&7,
    dt:third&3,mr:(third>>>3)&3,voip:Boolean(third&4),repeater:Boolean(third&0x40),dgId:fourth&0x7f,
    crc,convolutionCorrections:convolution.corrections,golayCorrections:decoded.corrected,informationHex:hex(decoded.bytes.subarray(0,4))};
}

function csdBlock(payload,lane){
  const coded=Uint8Array.from({length:45},(_,index)=>payload[Math.floor(index/9)*18+lane*9+index%9]);
  const {bytes,corrections}=viterbi(deinterleaveDibits(coded,9));
  const data=bytes.subarray(0,20),crc=(bytes[20]<<8)|bytes[21];
  if(crcGsm(data)!==crc)return {status:'crc',corrections};
  const plain=data.map((value,index)=>value^whitening[index]);
  const field=part=>{
    if(part.some(value=>value<32||value>126))return null;
    return String.fromCharCode(...part).trimEnd();
  };
  return {status:'valid',crc,corrections,rawHex:hex(plain),fields:[field(plain.subarray(0,10)),field(plain.subarray(10))]};
}

function headerData(payload,fi){
  if(fi!==0&&fi!==2)return null;
  if(payload.length!==90)return {status:'short'};
  const addressed=csdBlock(payload,0),routing=csdBlock(payload,1);
  return {status:'decoded',addressed,routing,destination:addressed.fields?.[0]??null,source:addressed.fields?.[1]??null,
    downlink:routing.fields?.[0]??null,uplink:routing.fields?.[1]??null};
}

function halfRateVoice(payload){
  const bytes=new Uint8Array(35);
  let corrections=0;
  for(let slot=0;slot<5;slot++){
    const base=(slot*18+5)*8;
    const bit=i=>wireBit(payload,base+(i%26)*4+Math.floor(i/26))^wireBit(whitening,i);
    for(let i=0;i<49;i++){
      let value;
      if(i<27){
        const count=bit(3*i)+bit(3*i+1)+bit(3*i+2);
        value=Number(count>=2);
        if(count===1||count===2)corrections++;
      }else value=bit(81+i-27);
      bytes[slot*7+(i>>>3)]|=value<<(7-(i&7));
    }
  }
  return {bytes,blocks:5,corrections,firstBlock:0,codec:'ysf49'};
}
function narrowVoice(payload){
  const bytes=new Uint8Array(35);
  let corrections=0;
  for(let slot=0;slot<5;slot++){
    const base=(slot*18+9)*8;
    const word=readAmbeChannelWord(i=>wireBit(payload,base+i));
    if(!word)return {error:'Paridade inválida no bloco de voz '+(slot+1)};
    bytes.set(word.bytes,slot*7);
    corrections+=word.corrections;
  }
  return {bytes,blocks:5,corrections,firstBlock:0,codec:'ysf49'};
}

function groupVoice(payload,info){
  if(info.fi!==1||info.dt===1||info.cm>1||info.fn>info.ft)return null;
  if(payload.length!==90)return {error:'Quadro de voz incompleto'};
  if(info.dt===0)return narrowVoice(payload);
  if(info.dt===2)return halfRateVoice(payload);
  const first=info.fn===0&&info.ft===1?3:0,blocks=5-first;
  const bytes=new Uint8Array(blocks*11);let corrections=0;
  for(let n=first;n<5;n++){
    const bits=Uint8Array.from({length:144},(_,i)=>wireBit(payload,n*144+i));
    const word=readImbeChannelWord(bits);
    if(!word)return {error:'Paridade inválida no bloco de voz '+(n+1)};
    bytes.set(word.bytes,(n-first)*11);corrections+=word.corrected;
  }
  return {bytes,blocks,corrections,firstBlock:first,codec:'imbe'};
}
export function inspectYsfBinary(bytes){
  if(!(bytes instanceof Uint8Array)||bytes.length>2_000_000)throw new Error('Use quadros YSF binários de até 2 MB.');
  const rows=[];
  let syncs=0,rejected=0,truncated=0;
  for(let offset=0;offset+sync.length<=bytes.length;offset++){
    if(!sync.every((value,index)=>value===bytes[offset+index]))continue;
    syncs++;
    if(offset+frameBytes>bytes.length){truncated++;break;}
    const info=decodeYsfFich(bytes.subarray(offset+5,offset+30));
    if(info){
      const payload=bytes.subarray(offset+30,offset+frameBytes);
      rows.push({offset,...info,csd:headerData(payload,info.fi),voice:groupVoice(payload,info)});offset+=frameBytes-1;
    }
    else rejected++;
    if(rows.length>=500)break;
  }
  return {format:'binary',rows,syncs,rejected,truncated};
}

export function ysfVoiceRun(rows,index){
  let first=index;
  while(first>0){
    const a=rows[first-1],b=rows[first];
    if(!a.voice?.bytes||!b.voice?.bytes||b.voice.firstBlock!==0||a.dgId!==b.dgId||a.cm!==b.cm||
      a.dt!==b.dt||a.ft!==b.ft||a.bt!==b.bt||a.bn!==b.bn||a.inverted!==b.inverted||b.fn!==(a.fn+1)%(a.ft+1))break;
    if(a.offset!=null?b.offset-a.offset!==120:Math.abs(b.seconds-a.seconds-.1)>.0002)break;
    first--;
  }
  return rows.slice(first,index+1).map(row=>row.voice?.bytes).filter(Boolean);
}

const syncLevels=Array.from({length:20},(_,index)=>levels[(sync[index>>>2]>>>(6-2*(index%4)))&3]);
const size=syncLevels.length;
const mean=syncLevels.reduce((sum,value)=>sum+value,0)/size;
const centered=syncLevels.map(value=>value-mean);
const energy=centered.reduce((sum,value)=>sum+value*value,0);

function fitSync(audio,offset){
  let sum=0,squares=0,cross=0;
  for(let symbol=0;symbol<size;symbol++){
    const value=audio[offset+symbol*stride];
    sum+=value;squares+=value*value;cross+=value*centered[symbol];
  }
  const gain=cross/energy;
  if(Math.abs(gain)<.002)return null;
  const error=Math.max(0,squares-sum*sum/size-gain*cross)/(gain*gain*size);
  return error<=.38?{gain,dc:sum/size-gain*mean,error}:null;
}

function symbolAt(audio,position,fit){
  const value=(audio[position]-fit.dc)/fit.gain;
  return (value<0?2:0)+(Math.abs(value)>=2?1:0);
}

export function inspectYsfAudio(audio){
  if(!(audio instanceof Float32Array)||audio.length>ysfAudioRate*120)
    throw new Error('Use áudio de discriminador C4FM de até dois minutos.');
  const rows=[],positions=[];
  const frameSamples=frameBytes*4*stride;
  const fichSamples=30*4*stride;
  const end=audio.length-size*stride;
  for(let offset=0;offset<=end;offset++){
    const fit=fitSync(audio,offset);
    if(!fit)continue;
    const fits=[{offset,...fit}];
    for(let shift=1;shift<stride;shift++){
      const candidate=offset+shift;
      if(candidate>end)break;
      const aligned=fitSync(audio,candidate);
      if(aligned)fits.push({offset:candidate,...aligned});
    }
    fits.sort((a,b)=>a.error-b.error);
    const prior=positions.at(-1);
    if(prior&&offset-prior.offset<stride*4)continue;
    const diagnostic={offset,status:'rejected'};
    positions.push(diagnostic);
    if(offset+fichSamples>audio.length){diagnostic.status='truncated';break;}
    // A gain change inside the FICH remains visible as an integrity failure.
    let verified=null;
    for(const current of fits){
      if(current.offset+fichSamples>audio.length)continue;
      const data=new Uint8Array(25);
      for(let dibit=0;dibit<100;dibit++)
        data[dibit>>>2]|=symbolAt(audio,current.offset+(size+dibit)*stride,current)<<(6-2*(dibit%4));
      const info=decodeYsfFich(data);
      if(info){verified={current,info};break;}
    }
    if(!verified)continue;
    const {current,info}=verified;
    offset=current.offset;
    const first=Math.max(0,offset-(stride-1)/2);
    diagnostic.status='valid';
    const shortFrame=offset+(frameBytes*4-1)*stride>=audio.length;
    const needsPayload=info.fi===0||info.fi===2||(info.fi===1&&info.dt!==1&&info.cm<=1);
    const payload=new Uint8Array(!shortFrame&&needsPayload?90:0);
    for(let dibit=0;dibit<payload.length*4;dibit++)
      payload[dibit>>>2]|=symbolAt(audio,offset+(120+dibit)*stride,current)<<(6-2*(dibit%4));
    rows.push({seconds:first/ysfAudioRate,inverted:current.gain<0,syncError:current.error,shortFrame,...info,
      csd:headerData(payload,info.fi),voice:groupVoice(payload,info)});
    offset+=frameSamples-stride*3;
    if(rows.length>=500)break;
  }
  return {format:'wave',rows,duration:audio.length/ysfAudioRate,syncs:positions.length,
    rejected:positions.filter(item=>item.status==='rejected').length,truncated:positions.filter(item=>item.status==='truncated').length};
}

export function inspectYsfIq(input,offsetHz){
  if(!Number.isInteger(offsetHz)||input.rate<32000||Math.abs(offsetHz)+7000>input.rate*.45)
    throw new Error('O canal C4FM precisa caber na captura I/Q a partir de 32 kS/s.');
  const {audio,delaySeconds}=fmDiscriminatorAudio(input,offsetHz,ysfAudioRate);
  const result=inspectYsfAudio(audio);
  return {...result,format:'iq',rows:result.rows.map(row=>({...row,seconds:row.seconds+delaySeconds}))};
}
