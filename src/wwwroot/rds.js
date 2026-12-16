import {createDemodulator} from './signal.js';

const symbolRate=1187.5;
const samplesPerSymbol=16;
const basebandRate=symbolRate*samplesPerSymbol;
const offsets=[0x0fc,0x198,0x168,0x1b4,0x350];

function polynomialRemainder(word){
  for(let shift=15;shift>=0;shift--)
    if(word&(0x400<<shift))word^=0x5b9<<shift;
  return word&0x3ff;
}

function searchGroups(bits){
  const words=new Uint32Array(bits.length);
  let word=0;
  for(let i=0;i<bits.length;i++){
    word=((word<<1)|bits[i])&0x3ffffff;
    words[i]=word;
  }
  const valid=(block,type)=>polynomialRemainder(block^offsets[type])===0;
  const groups=[];
  for(let start=0;start+103<bits.length;start++){
    const a=words[start+25],b=words[start+51],c=words[start+77],d=words[start+103];
    if(!valid(a,0)||!valid(b,1)||!valid(c,b&0x200000?4:2)||!valid(d,3))continue;
    groups.push({start,words:[a>>>10,b>>>10,c>>>10,d>>>10]});
    start+=103;
  }
  return groups;
}

function symbols(signalI,signalQ){
  const prefix=signal=>{
    const sum=new Float64Array(signal.length+1);
    for(let i=0;i<signal.length;i++)sum[i+1]=sum[i]+signal[i];
    return sum;
  };
  const first=prefix(signalI),second=prefix(signalQ);
  const width=samplesPerSymbol*.5;
  const length=~~(basebandRate*.85),step=~~(basebandRate*.73);
  const groups=[];
  for(let from=0;from+samplesPerSymbol*105<signalI.length;from+=step){
    let best=[],bestConfidence=0;
    for(let phase=0;phase<samplesPerSymbol;phase++){
      const bits=[];
      let previousI=0,previousQ=0,confidence=0;
      const origin=from+phase;
      for(let at=origin;at+samplesPerSymbol<=Math.min(signalI.length,from+length);at+=samplesPerSymbol){
        const end=at+samplesPerSymbol,mid=at+width;
        const i=2*first[mid]-first[at]-first[end];
        const q=2*second[mid]-second[at]-second[end];
        if(at!==origin){
          const correlation=previousI*i+previousQ*q;
          bits.push(Number(correlation<0));
          confidence+=Math.abs(correlation);
        }
        previousI=i;previousQ=q;
      }
      const decoded=searchGroups(bits);
      if(decoded.length>best.length||(decoded.length&&decoded.length===best.length&&confidence>bestConfidence)){
        best=decoded.map(group=>({sample:origin+(group.start+1)*samplesPerSymbol,words:group.words}));
        bestConfidence=confidence;
      }
    }
    for(const group of best){
      if(groups.length&&group.sample-groups.at(-1).sample<4*samplesPerSymbol)continue;
      groups.push(group);
    }
  }
  return groups;
}

function text(bytes){
  let decoded='';
  for(const byte of bytes){
    if(byte===13)return {value:decoded.trimEnd(),complete:true};
    decoded+=byte>=32&&byte<=126?String.fromCharCode(byte):'·';
  }
  return {value:decoded.trimEnd(),complete:false};
}
const pair=word=>[word>>>8,word&255];
const ertGroups=new Set([10,12,14,16,18,22,24,26]);
const ertDecoders={
  'UTF-8':new TextDecoder('utf-8',{fatal:true}),
  'UCS-2':new TextDecoder('utf-16be',{fatal:true})
};
function enhancedTextMessage(bytes,encoding,direction){
  const wide=encoding==='UCS-2';
  let end=0;
  for(;end<bytes.length;end+=wide?2:1){
    if(wide&&bytes[end]>=0xd8&&bytes[end]<=0xdf)return null;
    if(wide?bytes[end]===0&&bytes[end+1]===13:bytes[end]===13)break;
  }
  if(end===bytes.length&&bytes.length!==128)return null;
  try{
    const value=ertDecoders[encoding].decode(Uint8Array.from(bytes.slice(0,end)))
      .replace(/[\u0000-\u001f\u007f-\u009f]/g,' ').trimEnd();
    return {value,encoding,direction};
  }catch{return null;}
}
function readEnhancedText(messages){
  let group=null,encoding,direction,segments=[],previous=[],message=null;
  for(const {words:[,b,c,d]} of messages){
    const type=b>>>11;
    if(type===6){
      const advertised=b&31;
      if(d!==0x6552&&advertised!==group)continue;
      const next=d===0x6552&&ertGroups.has(advertised)&&(c&0xfffc)===0?advertised:null;
      const textEncoding=c&1?'UTF-8':'UCS-2',textDirection=c&2?'rtl':'ltr';
      if(group!==next||encoding!==textEncoding||direction!==textDirection){
        group=next;encoding=textEncoding;direction=textDirection;segments=[];previous=[];message=null;
      }
      continue;
    }
    if(type!==group)continue;
    const index=b&31,data=[...pair(c),...pair(d)];
    if(index===0)segments=[];
    const old=previous[index];
    if(message&&(!old||old.some((byte,i)=>byte!==data[i])))message=null;
    if(index!==segments.length){
      const duplicate=segments[index]?.every((byte,i)=>byte===data[i]);
      if(!duplicate){segments=[];message=null;}
      continue;
    }
    segments.push(data);
    const decoded=enhancedTextMessage(segments.flat(),encoding,direction);
    if(decoded){message=decoded;previous=segments.slice();}
  }
  return message?.value?message:null;
}

function radioTextMessage(slots,capacity){
  const bytes=[];
  for(let slot=0;slots.has(slot);slot++)bytes.push(...slots.get(slot));
  const message=text(bytes),end=bytes.indexOf(13);
  return {...message,complete:message.complete||capacity>0&&capacity===bytes.length,
    bytes:end<0?bytes:bytes.slice(0,end)};
}

const rtPlusNames={1:'title',2:'album',4:'artist'};
function radioTextPlusFields(b,c,d,message){
  if(!message.complete||!(b&8))return null;
  // IEC 62106-6 Annex A. The last tag has a five-bit length marker.
  const tags=[
    [((b&7)<<3)|(c>>>13),(c>>>7)&63,(c>>>1)&63],
    [((c&1)<<5)|(d>>>11),(d>>>5)&63,d&31]
  ];
  const fields={};
  for(const [type,start,lengthMarker] of tags){
    const field=rtPlusNames[type],end=start+lengthMarker+1;
    if(!field||end>message.bytes.length)continue;
    const value=text(message.bytes.slice(start,end)).value.trim();
    if(value)fields[field]=value;
  }
  return Object.keys(fields).length?fields:null;
}

export function rdsClockTime(b,c,d){
  if((b&0xf800)!==0x4000)return null;
  const mjd=((b&3)<<15)|(c>>>1);
  const hour=((c&1)<<4)|(d>>>12),minute=(d>>>6)&63;
  if(mjd<40587||hour>=24||minute>=60)return null;
  const offsetMinutes=(d&31)*30*(d&32?-1:1);
  const timestamp=(mjd-40587)*86_400_000+(hour*60+minute)*60000;
  return {mjd,utc:new Date(timestamp).toISOString(),localOffsetMinutes:offsetMinutes,
    local:new Date(timestamp+offsetMinutes*60000).toISOString().slice(0,16)};
}

function alternativeFrequencyList(messages){
  let active=null,complete=null,otherBand=false;
  for(const {words:[,b,c]} of messages){
    if((b&0xf800)!==0)continue;
    const codes=pair(c);
    if(codes[0]>=224&&codes[0]<=249){
      const declared=codes.shift()-224;
      if(active&&active.declared!==declared)complete=null;
      active={declared,frequenciesHz:[],otherBands:0};
      otherBand=false;
    }
    if(!active)continue;
    for(const code of codes){
      if(active.frequenciesHz.length+active.otherBands>=active.declared)break;
      if(otherBand){
        if(code>=1&&code<=204)active.otherBands++;
        otherBand=false;
      }else if(code===250)otherBand=true;
      else if(code>=1&&code<=204){
        const frequency=87500000+100000*code;
        if(!active.frequenciesHz.includes(frequency))active.frequenciesHz.push(frequency);
      }
    }
    if(active.frequenciesHz.length+active.otherBands===active.declared)complete={...active,frequenciesHz:active.frequenciesHz.slice()};
  }
  return complete?{...complete,complete:true}:active?{...active,complete:false}:null;
}

function stationDetails(groups){
  const byStation=new Map();
  for(const group of groups){
    const pi=group.words[0];
    if(!byStation.has(pi))byStation.set(pi,[]);
    byStation.get(pi).push(group);
  }
  const ranked=[...byStation].sort((a,b)=>b[1].length-a[1].length||a[0]-b[0]);
  const candidates=ranked.map(([pi,messages])=>({pi:pi.toString(16).padStart(4,'0').toUpperCase(),validGroups:messages.length}));
  const [pi,messages]=ranked[0]??[];
  const evidence={validGroups:groups.length,candidates};
  if(!messages)return {station:null,evidence:{...evidence,state:'no-valid-groups'}};
  if(ranked[1]?.[1].length===messages.length)return {station:null,evidence:{...evidence,state:'ambiguous-pi'}};
  const service=new Map();
  let radiotext=new Map(),rtFlag=null,rtSlots=0;
  let rtPlusGroup=null,rtPlusToggle=null,rtPlusAwaitingText=false,rtPlusBound=false,radioTextPlus=null;
  let trafficAnnouncement=null,clock=null;
  for(const {words:[,b,c,d]} of messages){
    const group=b>>>12;
    const versionB=Boolean(b&0x800);
    if(group===0){
      service.set(b&3,pair(d));
      trafficAnnouncement=Boolean(b&0x10);
    }
    if(group===2){
      const flag=b&0x810;
      const slot=b&15,data=versionB?pair(d):[...pair(c),...pair(d)];
      const previous=radiotext.get(slot);
      if(flag!==rtFlag||previous?.some((byte,i)=>byte!==data[i])){
        radiotext=new Map();rtFlag=flag;rtSlots=versionB?32:64;
        radioTextPlus=null;rtPlusAwaitingText=false;rtPlusBound=false;
      }
      radiotext.set(slot,data);
    }
    if(group===3&&!versionB){
      const announced=b&31;
      if(d===0x4bd7||announced===rtPlusGroup){
        const next=d===0x4bd7&&announced>=10&&!(c&0x1000)?announced:null;
        if(next!==rtPlusGroup){radioTextPlus=null;rtPlusToggle=null;rtPlusAwaitingText=false;rtPlusBound=false;}
        rtPlusGroup=next;
      }
    }
    if((b>>>11)===rtPlusGroup){
      const toggle=Boolean(b&16);
      if(rtPlusToggle!==null&&toggle!==rtPlusToggle&&rtPlusBound)rtPlusAwaitingText=true;
      rtPlusToggle=toggle;
      radioTextPlus=rtPlusAwaitingText?null:radioTextPlusFields(b,c,d,radioTextMessage(radiotext,rtSlots));
      if(radioTextPlus)rtPlusBound=true;
    }
    if(group===4&&!versionB)clock=rdsClockTime(b,c,d)??clock;
  }
  const message=radioTextMessage(radiotext,rtSlots);
  const block=messages.at(-1).words[1];
  return {evidence:{...evidence,state:'confirmed'},station:{
    pi:pi.toString(16).padStart(4,'0').toUpperCase(),
    service:service.size===4?text([0,1,2,3].flatMap(slot=>service.get(slot))).value:'',
    radiotext:message.value,textComplete:message.complete,radioTextPlus,enhancedRadioText:readEnhancedText(messages),
    groupCount:messages.length,groupsFound:groups.length,clock,alternatives:alternativeFrequencyList(messages),
    trafficProgram:Boolean(block&0x400),trafficAnnouncement, pty:(block>>>5)&31
  }};
}

const rdsWindowSeconds=12;
export const rdsSampleLimit=rate=>Math.min(rate*rdsWindowSeconds,20_000_000);

export function createRdsMonitor(rate){
  const capacity=basebandRate*rdsWindowSeconds;
  const signalI=new Float64Array(capacity),signalQ=new Float64Array(capacity);
  let received=0,index=0;
  const step=2*Math.PI*57000/rate;
  const rotorI=Math.cos(step),rotorQ=Math.sin(step);
  const alpha=1-Math.exp(-2*Math.PI*2750/rate);
  let cos=1,sin=0,ticks=0,phase=0;
  let filterI1=0,filterI2=0,downI=0,filterQ1=0,filterQ2=0,downQ=0;
  function push(value){
    filterI1+=alpha*(value*cos-filterI1);
    filterQ1+=alpha*(value*sin-filterQ1);
    filterI2+=alpha*(filterI1-filterI2);
    filterQ2+=alpha*(filterQ1-filterQ2);
    downI+=alpha*(filterI2-downI);downQ+=alpha*(filterQ2-downQ);
    if((phase+=basebandRate)>=rate){
      phase-=rate;signalI[index]=downI;signalQ[index]=downQ;
      index=(index+1)%capacity;received++;
    }
    const next=cos*rotorI-sin*rotorQ;
    sin=cos*rotorQ+sin*rotorI;cos=next;
    if(++ticks===4096){const length=Math.hypot(cos,sin);cos/=length;sin/=length;ticks=0;}
  }
  function ordered(series){
    if(received<capacity)return series.subarray(0,received);
    if(!index)return series;
    const output=new Float64Array(capacity);
    output.set(series.subarray(index));
    output.set(series.subarray(0,index),capacity-index);
    return output;
  }
  return {push,get seconds(){return received/basebandRate;},read(){
    const duration=Math.min(received,capacity)/basebandRate;
    return {...stationDetails(symbols(ordered(signalI),ordered(signalQ))),duration};
  }};
}

export function decodeRds(capture,{offsetHz=0,position=0}={}){
  if(capture.rate<128000)return {station:null,problem:'Use uma captura WFM com 128 kS/s ou mais.'};
  const rate=capture.rate/Math.max(1,Math.floor(capture.rate/320000));
  const maxSamples=rdsSampleLimit(capture.rate);
  const first=Math.floor(position*Math.max(0,capture.iq.length/2-maxSamples));
  const raw=capture.iq.subarray(first*2,(first+maxSamples)*2);
  const monitor=createRdsMonitor(rate);
  const demod=createDemodulator(capture.rate,'WFM',{offsetHz,channelWidth:220000,multiplexSink:monitor.push});
  demod.process(raw);
  return {...monitor.read(),duration:raw.length/(2*capture.rate),firstSample:first};
}

// Offline test signal used by the radio demonstration.
export function rdsDemonstration({rate=384000,seconds=4,pilotOffset=0,details=false}={}){
  const label='RF95 FM ';
  const message='ESTACAO RF 95 - RADIO DATA\r';
  const word=(value,index)=>(value.charCodeAt(index)||32)<<8|(value.charCodeAt(index+1)||32);
  const groups=[];
  const af=details?[0xe338,0x71b4,0xcdcd,0xcdcd]:[0xcdcd,0xcdcd,0xcdcd,0xcdcd];
  for(let i=0;i<8;i++){
    if(i<4)groups.push([0x7a95,0x0410|i,af[i],word(label,i*2)]);
    groups.push([0x7a95,0x2400|i,word(message,i*4),word(message,i*4+2)]);
  }
  if(details){
    const mjd=60901;
    groups.push([0x7a95,0x4400|(mjd>>>15),((mjd&0x7fff)<<1),0x7000|(29<<6)|0x27]);
  }
  const bits=groups.flatMap(words=>words.flatMap((value,block)=>{
    const data=value<<10;
    const encoded=data|(polynomialRemainder(data)^offsets[block]);
    return Array.from({length:26},(_,bit)=>(encoded>>>(25-bit))&1);
  }));
  const iq=new Int8Array(Math.round(rate*seconds)*2);
  let phase=0,absoluteSymbol=-1,differential=1;
  for(let at=0;at<iq.length/2;at++){
    const time=at/rate;
    const bitPosition=time*(symbolRate+pilotOffset/16);
    const bit=Math.floor(bitPosition);
    if(bit!==absoluteSymbol){absoluteSymbol=bit;if(bits[bit%bits.length])differential=-differential;}
    const pilot=2*Math.PI*(19000+pilotOffset)*time+.6;
    const smooth=Math.sin(2*Math.PI*(bitPosition-bit));
    const multiplex=.20*Math.sin(2*Math.PI*950*time)+.085*Math.sin(pilot)+.045*differential*smooth*Math.cos(3*pilot+.6);
    phase+=2*Math.PI*75000/rate*multiplex;
    iq[2*at]=Math.round(100*Math.cos(phase));iq[2*at+1]=Math.round(100*Math.sin(phase));
  }
  return iq;
}
