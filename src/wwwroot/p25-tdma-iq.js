import {dqpskSymbols} from './dqpsk-symbols.js';
import {readP25Tdma,ischPrefixes,clearVoiceGroups,tdmaScrambler} from './p25-tdma.js';
const baud=6000;
const burstSymbols=180,burstBytes=45,maxBursts=4096;

function packBurst(symbols,start){
  if(start+burstSymbols>symbols.length)return null;
  const packet=new Uint8Array(burstBytes);
  for(let i=0;i<burstSymbols;i++){
    const dibit=symbols[start+i];
    if(dibit>3)return null;
    packet[i>>2]|=dibit<<(6-2*(i%4));
  }
  return packet;
}

function macAt(symbols,start,packet,sequence){
  const [row]=readP25Tdma(packet,sequence).rows;
  if(!sequence||!row?.mac?.scrambled||row.position!==null)return row;
  // S-ISCH does not carry a burst position. Use only contiguous earlier bursts.
  for(let preceding=1;preceding<=2&&start>=preceding*burstSymbols;preceding++){
    const bytes=new Uint8Array((preceding+1)*burstBytes);
    bytes.set(packet,preceding*burstBytes);
    for(let i=0;i<preceding;i++){
      const prior=packBurst(symbols,start-(preceding-i)*burstSymbols);
      if(!prior)return row;
      bytes.set(prior,i*burstBytes);
    }
    const result=readP25Tdma(bytes,sequence).rows.at(-1);
    if(result?.offset===preceding*burstBytes&&result.position!==null)return result;
  }
  return row;
}

function alignedVoice(symbols,start,phase,quarter,sequence){
  const packets=[];
  for(let i=0;i<maxBursts;i++){
    const packet=packBurst(symbols,start+i*burstSymbols);
    if(!packet||readP25Tdma(packet).rows[0]?.duid==null)break;
    packets.push(packet);
  }
  const bytes=new Uint8Array(packets.length*burstBytes);
  packets.forEach((packet,i)=>bytes.set(packet,i*burstBytes));
  const {rows}=readP25Tdma(bytes,sequence);
  for(const row of rows)
    row.sampleOffset=Math.round((phase+(start+row.offset/burstBytes*burstSymbols+1)*4)*quarter);
  return {bytes,rows,starts:clearVoiceGroups(rows).map(group=>group[0]),end:start+packets.length*burstSymbols};
}

export function readTdmaIq({iq,rate,offsetHz,seedHex}){
  if(rate<24000||!Number.isFinite(offsetHz)||Math.abs(offsetHz)+6500>rate*.45)
    throw Error('Use pelo menos 24 kS/s e deixe 6,5 kHz de margem para o canal.');
  const candidates=[],voice=[],sequence=tdmaScrambler(seedHex);
  for(const {symbols,phase,quarter} of dqpskSymbols(iq,rate,baud,offsetHz)){
    let prefix=0,valid=0,voiceEnd=0;
    for(let pos=0;pos<symbols.length;pos++){
      if(symbols[pos]>3){valid=0;continue;}
      prefix=((prefix<<2)|symbols[pos])&0xfffff;
      if(++valid<10||!ischPrefixes.has(prefix))continue;
      const start=pos-9;
      if(start+burstSymbols>symbols.length)break;
      const packet=packBurst(symbols,start);
      if(!packet)continue;
      const r=macAt(symbols,start,packet,sequence);
      if(!r?.mac?.valid)continue;
      const {offset,...fields}=r,sampleOffset=Math.round((phase+(start+1)*4)*quarter);
      candidates.push({...fields,sampleOffset,seconds:sampleOffset/rate});
      if(r.mac.call?.protection==='clear'&&r.slot!==null&&start>=voiceEnd){
        const run=alignedVoice(symbols,start-r.offset/burstBytes*burstSymbols,phase,quarter,sequence);
        voiceEnd=run.end;
        for(const row of run.starts)
          voice.push({bytes:run.bytes,rows:run.rows,offset:row.offset,sampleOffset:row.sampleOffset,slot:row.slot});
      }
    }
  }
  candidates.sort((a,b)=>a.sampleOffset-b.sampleOffset);
  const rows=[];
  for(const r of candidates){
    const last=rows.at(-1);
    if(!last||r.sampleOffset-last.sampleOffset>rate/baud){rows.push(r);continue;}
    if(r.mac.corrected+r.ischErrors<last.mac.corrected+last.ischErrors)rows[rows.length-1]=r;
  }
  voice.sort((a,b)=>a.sampleOffset-b.sampleOffset);
  const voiceGroups=[];
  for(const group of voice){
    const last=voiceGroups.at(-1);
    if(!last||last.slot!==group.slot||group.sampleOffset-last.sampleOffset>rate/baud)voiceGroups.push(group);
    else if(group.bytes.length>last.bytes.length)voiceGroups[voiceGroups.length-1]=group;
  }
  return {rows,bursts:rows.length,baud,voiceGroups,sequenceConfigured:!!sequence};
}
