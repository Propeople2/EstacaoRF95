import {runDsp} from './dsp-studio.js';

const chipRate=2_000_000,chipsPerSymbol=32,directionMask=0x7fffffff;
export const ieee154RateMinimum=4_000_000;
export const ieee154InputLimit=4_000_000;
export const ieee154Center=channel=>2405000000+(channel-11)*5000000;

function countBits(value){
  let count=0;
  while(value){value&=value-1;count++;}
  return count;
}

// In each half of the 2450 MHz alphabet, consecutive chip patterns rotate by four chips.
const patterns=Array.from({length:16},(_,symbol)=>{
  const root=symbol<8?0xd9c3522e:0x8c96077b;
  const shift=4*(symbol%8),chips=(root>>>shift)|(root<<(32-shift));
  let mask=0;
  for(let index=0;index<31;index++){
    const from=(chips>>>(31-index))&1,to=(chips>>>(30-index))&1;
    mask=(mask<<1)|Number((from===to)===(index%2===0));
  }
  return mask;
});

export function ieee154Fcs(bytes){
  let fcs=0;
  for(const byte of bytes){
    fcs^=byte;
    for(let bit=0;bit<8;bit++)fcs=fcs&1?(fcs>>>1)^0x8408:fcs>>>1;
  }
  return fcs;
}

function nearestSymbol(mask){
  let best=32,runnerUp=32,value=-1;
  for(let symbol=0;symbol<patterns.length;symbol++){
    const distance=countBits(mask^patterns[symbol]);
    if(distance<best){runnerUp=best;best=distance;value=symbol;}
    else runnerUp=Math.min(runnerUp,distance);
  }
  return best<=6&&runnerUp>best?{value,errors:best}:null;
}

function channelTrace(input,tunedHz){
  const rate=input.rate,offset=tunedHz-input.center;
  const blocks=[];
  if(offset)blocks.push({type:'center',value:offset});
  const sampleRate=rate>=8e6?8e6:4e6;
  // Keep the wanted band followed by enough timing phases for the matched chips.
  blocks.push({type:'lowpass',value:1_600_000});
  const filtered=runDsp(input,{format:'estacao-rf95-dsp',version:1,blocks},ieee154InputLimit);
  const ratio=filtered.rate/sampleRate;
  if(ratio===1)return {...filtered,timingPhases:sampleRate/chipRate};
  const count=Math.floor((filtered.iq.length/2-1)/ratio),iq=new Float32Array(count*2);
  for(let index=0;index<count;index++){
    const position=index*ratio,source=Math.floor(position),fraction=position-source;
    iq[2*index]=filtered.iq[2*source]*(1-fraction)+filtered.iq[2*source+2]*fraction;
    iq[2*index+1]=filtered.iq[2*source+1]*(1-fraction)+filtered.iq[2*source+3]*fraction;
  }
  return {iq,rate:sampleRate,offset:filtered.offset,timingPhases:sampleRate/chipRate};
}

function parsePpdu(masks,sfd,polarity){
  const symbol=position=>nearestSymbol(masks[position]^polarity);
  const getByte=position=>{
    if(position+chipsPerSymbol>=masks.length)return null;
    const low=symbol(position),high=symbol(position+chipsPerSymbol);
    return low&&high?{value:low.value|(high.value<<4),errors:low.errors+high.errors}:null;
  };
  const header=getByte(sfd+2*chipsPerSymbol);
  if(!header||header.value<2||header.value>127)return {status:'phr'};
  const bytes=new Uint8Array(header.value);
  let decisions=header.errors;
  for(let index=0;index<bytes.length;index++){
    const field=getByte(sfd+(4+2*index)*chipsPerSymbol);
    if(!field)return {status:'incomplete'};
    bytes[index]=field.value;decisions+=field.errors;
  }
  const fcs=bytes.at(-2)|(bytes.at(-1)<<8),valid=ieee154Fcs(bytes.subarray(0,-2))===fcs;
  return valid?{status:'valid',bytes:Array.from(bytes),fcs,decisions}:{status:'fcs'};
}

function inspectTiming(channel,phase,origin,frames,diagnostics){
  const {iq,timingPhases}=channel;
  const count=Math.floor((iq.length/2-phase)/timingPhases)-1;
  const masks=new Uint32Array(Math.max(0,count-30));
  const weak=new Uint8Array(masks.length);
  let word=0,invalid=0;
  for(let chip=0;chip<count;chip++){
    const index=2*(phase+chip*timingPhases),next=index+2*timingPhases;
    const i=iq[index],q=iq[index+1],ni=iq[next],nq=iq[next+1];
    word=((word<<1)|Number(i*nq-q*ni>0))&directionMask;
    invalid=((invalid<<1)|Number(i*i+q*q<20||ni*ni+nq*nq<20))&directionMask;
    if(chip>=30){masks[chip-30]=word;weak[chip-30]=countBits(invalid);}
  }
  const runs=new Uint8Array(2*chipsPerSymbol);
  for(let chip=0;chip<masks.length-3*chipsPerSymbol;chip++){
    const timing=chip%chipsPerSymbol;
    for(const polarity of [0,directionMask]){
      const index=polarity?timing+chipsPerSymbol:timing;
      if(weak[chip]>4||countBits(masks[chip]^patterns[0]^polarity)>4){runs[index]=0;continue;}
      if(++runs[index]!==5)continue;
      let candidate=chip+chipsPerSymbol;
      while(candidate<masks.length&&weak[candidate]<=4&&countBits(masks[candidate]^patterns[0]^polarity)<=4)
        candidate+=chipsPerSymbol;
      if(candidate+chipsPerSymbol>=masks.length||
        countBits(masks[candidate]^patterns[7]^polarity)>4||countBits(masks[candidate+chipsPerSymbol]^patterns[10]^polarity)>4)continue;
      const sfd=origin(phase+candidate*timingPhases);
      const prior=diagnostics.find(row=>Math.abs(row.sfd-sfd)<=origin(timingPhases*2)-origin(0));
      const data=parsePpdu(masks,candidate,polarity);
      if(!prior)diagnostics.push({sfd,status:data.status});
      else if(data.status==='valid'||data.status==='fcs'&&prior.status!=='valid')prior.status=data.status;
      if(data.status!=='valid')continue;
      const last=frames.find(frame=>Math.abs(frame.sfd-sfd)<=origin(timingPhases*2)-origin(0));
      if(last&&last.decisions<=data.decisions)continue;
      const preamble=Math.max(0,candidate-8*chipsPerSymbol);
      const record={first:origin(phase+preamble*timingPhases),sfd,
        end:origin(phase+(candidate+(4+2*data.bytes.length)*chipsPerSymbol)*timingPhases),
        inverted:polarity!==0,length:data.bytes.length,...data};
      if(last)frames[frames.indexOf(last)]=record;
      else frames.push(record);
      if(frames.length>=500)return;
    }
  }
}

export function scanIeee154(input,channel){
  if(!Number.isInteger(channel)||channel<11||channel>26)throw new Error('Escolha um canal IEEE 802.15.4 entre 11 e 26.');
  const tunedHz=ieee154Center(channel);
  if(!Number.isInteger(input.rate)||input.rate<ieee154RateMinimum||Math.abs(tunedHz-input.center)+1.6e6>input.rate*.45)
    throw new Error('Use I/Q a partir de 4 MS/s com o canal inteiro dentro da janela.');
  const reduced=channelTrace(input,tunedHz);
  const origin=position=>Math.round(reduced.offset+position*input.rate/reduced.rate);
  const frames=[],diagnostics=[];
  for(let phase=0;phase<reduced.timingPhases&&frames.length<500;phase++)inspectTiming(reduced,phase,origin,frames,diagnostics);
  return {channel,tunedHz,centerHz:input.center,rate:input.rate,workingRate:reduced.rate,
    frames:frames.sort((a,b)=>a.first-b.first),detected:diagnostics.length,
    invalidFcs:diagnostics.filter(row=>row.status==='fcs').length,
    incomplete:diagnostics.filter(row=>row.status==='incomplete').length,
    invalidPhr:diagnostics.filter(row=>row.status==='phr').length,limitReached:frames.length>=500};
}

export function ieee154Pcap(frames,utc,sourceOffset,rate){
  const startMs=Date.parse(utc);
  if(!Number.isFinite(startMs)||startMs<0||startMs>=0xffffffff*1000||!Number.isSafeInteger(sourceOffset)||
    sourceOffset<0||!Number.isFinite(rate)||rate<=0||!frames.length)
    throw new Error('Escolha quadros íntegros de uma captura com horário válido.');
  const bytes=new Uint8Array(24+frames.reduce((size,frame)=>size+16+frame.bytes.length,0));
  const output=new DataView(bytes.buffer);
  output.setUint32(0,0xa1b2c3d4,true);
  output.setUint16(4,2,true);
  output.setUint16(6,4,true);
  output.setUint32(16,127,true);
  output.setUint32(20,195,true); // LINKTYPE_IEEE802_15_4_WITHFCS
  let cursor=24;
  for(const frame of frames){
    const clockUs=startMs*1000+Math.round((sourceOffset+frame.first)*1e6/rate);
    if(!Number.isSafeInteger(clockUs)||clockUs<0||clockUs>=0x100000000*1e6||
      frame.status!=='valid'||frame.bytes.length<2||frame.bytes.length>127)
      throw new Error('Horário ou quadro inválido na exportação PCAP.');
    const size=frame.bytes.length;
    output.setUint32(cursor,Math.floor(clockUs/1e6),true);
    output.setUint32(cursor+4,clockUs%1e6,true);
    output.setUint32(cursor+8,size,true);
    output.setUint32(cursor+12,size,true);
    bytes.set(frame.bytes,cursor+16);
    cursor+=16+size;
  }
  return bytes;
}
