import {demodulate} from './signal.js';
import {hdlcFrameBytes,readAx25Frame,parseFrame,frameCheck} from './aprs.js';
import {readMrznTelemetry} from './mrzn.js';

const baud=9600,flag=0x7e,maximumFrameBits=3500;
const hex=bytes=>Array.from(bytes,byte=>byte.toString(16).toUpperCase().padStart(2,'0')).join('');

// Challenger's documented beacon has its on-air source and destination reversed.
function readUs01Beacon(frame){
  if(frame.addresses.length!==2||frame.addresses[0]!=='QBUS01'||frame.addresses[1]!=='CQ'||
    frame.control!==3||frame.data[0]!==0xf0||frame.data.length!==171)return null;
  const payload=frame.data.subarray(1);
  return {mission:'Challenger US01',norad:42721,identifier:'QBUS01',addressOrder:'reversed',
    payloadBytes:payload.length,payloadHex:hex(payload)};
}

function prefixMean(samples){
  const sums=new Float64Array(samples.length+1);
  for(let i=0;i<samples.length;i++)sums[i+1]=sums[i]+samples[i];
  const integrated=sample=>{
    const at=Math.min(samples.length,Math.max(0,sample)),index=Math.floor(at);
    return sums[index]+(samples[index]??0)*(at-index);
  };
  return (at,span)=>{
    const left=Math.max(0,at-span),right=Math.min(samples.length,at+span);
    return (integrated(right)-integrated(left))/Math.max(1,right-left);
  };
}

function checkedPacket(bits,start,end,sampleRate){
  const bytes=hdlcFrameBytes(bits);
  if(!bytes||bytes.length<17)return null;
  const fcs=bytes.at(-2)|(bytes.at(-1)<<8);
  if(frameCheck(bytes.subarray(0,-2))!==fcs)return {bad:true,time:start/sampleRate};
  const raw=readAx25Frame(bytes);
  if(!raw)return null;
  const mrzn=readMrznTelemetry(raw);
  const us01=readUs01Beacon(raw);
  const aprs=mrzn||us01?null:parseFrame(bytes);
  return {key:hex(bytes),time:start/sampleRate,end:end/sampleRate,source:raw.addresses[1],destination:raw.addresses[0],
    path:raw.addresses.slice(2),control:raw.control,length:bytes.length,fcs,information:aprs?.information??null,
    position:aprs?.position??null,bytes:hex(bytes),...(mrzn?{mrzn}:{}),...(us01?{us01}:{})};
}

function frameCandidates(samples,sampleRate,ppm,mean,packets,bad){
  const span=sampleRate/(baud*(1+ppm/1e6));
  let best={accepted:0,decisions:[]};
  for(let phase=0;phase<8;phase++){
    let history=0,previous=0,window=0,tracking=false,first=0,accepted=0;
    let bits=[];
    const decisions=[];
    const shift=span*phase/8;
    for(let index=0;shift+(index+1)*span<samples.length;index++){
      const position=shift+(index+.5)*span;
      const level=mean(position,span*.31)-mean(position,span*37);
      if(decisions.length<640)decisions.push(level);
      const mark=level>=0?1:0;
      const restored=mark^((history>>>11)&1)^((history>>>16)&1);
      history=((history<<1)|mark)&0x1ffff;
      const bit=Number(restored===previous);
      previous=restored;
      if(index<18)continue;
      window=((window<<1)|bit)&255;
      if(tracking){
        if(!bits.length)first=position;
        bits.push(bit);
        if(bits.length>maximumFrameBits){tracking=false;bits=[];}
      }
      if(window!==flag)continue;
      if(tracking&&bits.length>16){
        const end=position-7*span,packet=checkedPacket(bits.slice(0,-8),first,end,sampleRate);
        if(packet?.bad){
          if(!bad.some(time=>Math.abs(time-packet.time)<.003)&&bad.length<2000)bad.push(packet.time);
        }else if(packet){
          accepted++;
          if(!packets.some(value=>value.key===packet.key&&Math.abs(value.time-packet.time)<.003)&&packets.length<500)
            packets.push({...packet,clockPpm:ppm});
        }
      }
      tracking=true;bits=[];
    }
    if(accepted>best.accepted||phase===0)best={accepted,decisions};
  }
  return best;
}

export function decodeG3ruh(samples,sampleRate,{clockSearch=false}={}){
  if(!(samples instanceof Float32Array)||!Number.isInteger(sampleRate)||sampleRate<24000||sampleRate>96000||
    samples.length<sampleRate*.03||samples.length>sampleRate*60)
    throw new Error('Use áudio de discriminador de 30 ms a 60 s, entre 24 e 96 kHz.');
  const packets=[],bad=[],mean=prefixMean(samples);
  let result=frameCandidates(samples,sampleRate,0,mean,packets,bad);
  if(clockSearch){
    for(const ppm of [-1500,1500,-3000,3000]){
      const candidate=frameCandidates(samples,sampleRate,ppm,mean,packets,bad);
      if(candidate.accepted>result.accepted)result=candidate;
    }
  }
  return {duration:samples.length/sampleRate,sampleRate,baud,decisions:result.decisions,
    packets:packets.sort((a,b)=>a.time-b.time).map(({key,...packet})=>packet),
    rejectedFcs:bad.filter(time=>!packets.some(packet=>Math.abs(packet.time-time)<.003)).length};
}

export function decodeG3ruhIq(capture,offsetHz,settings){
  const {rate,iq}=capture;
  if(rate<32000||!Number.isInteger(offsetHz)||Math.abs(offsetHz)+12000>rate*.45)
    throw new Error('O filtro de 24 kHz precisa caber na captura I/Q a partir de 32 kS/s.');
  const result=demodulate({rate,iq},'FM',{offsetHz,bandwidth:15500,channelWidth:24000});
  return decodeG3ruh(result.audio,result.sampleRate,settings);
}
