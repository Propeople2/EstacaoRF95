import {demodulate,clamp} from './signal.js';

const flag=[0,1,1,1,1,1,1,0];
const baud=1200;

export function frameCheck(bytes) {
  let crc=0xffff;
  for(const value of bytes){
    crc^=value;
    for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0x8408:0);
  }
  return crc^0xffff;
}

export function hdlcFrameBytes(bits) {
  const values=[];
  let ones=0, value=0, index=0;
  for(const bit of bits){
    if(bit){
      if(++ones>5)return null;
    } else if(ones===5){
      ones=0;
      continue;
    } else ones=0;
    value|=bit<<(index%8);
    if(++index%8===0){values.push(value);value=0;}
  }
  return index%8===0?new Uint8Array(values):null;
}

export function aprsPosition(information){
  const kind=information[0];
  if(!['!','=','/','@'].includes(kind))return null;
  const stamped=kind==='/'||kind==='@';
  const tag=stamped?information.slice(1,8):null;
  if(stamped){
    if(!/^\d{6}[zh/]$/.test(tag))return null;
    const [a,b,c]=tag.slice(0,6).match(/../g).map(Number);
    if(tag.endsWith('h')?(a>23||b>59||c>59):(a<1||a>31||b>23||c>59))return null;
  }
  const body=information.slice(stamped?8:1);
  const fields=/^(\d{2})(\d{2}\.\d{2})([NS])([/\\A-Z0-9])(\d{3})(\d{2}\.\d{2})([EW])([!-~])/.exec(body);
  if(!fields)return compressedPosition(body,tag);
  const [,lat,latMinutes,hemisphere,table,lon,lonMinutes,direction,symbol]=fields;
  const latitude=(Number(lat)+Number(latMinutes)/60)*(hemisphere==='S'?-1:1);
  const longitude=(Number(lon)+Number(lonMinutes)/60)*(direction==='W'?-1:1);
  if(Number(latMinutes)>=60||Number(lonMinutes)>=60||Math.abs(latitude)>90||Math.abs(longitude)>180)return null;
  return {latitude,longitude,table,symbol,tag,compressed:false};
}

function compressedPosition(body,tag){
  const fields=/^([/\\A-Za-j])([!-{]{4})([!-{]{4})([!-~])(?:[!-{]{3}| [ -~]{2})/.exec(body);
  if(!fields)return null;
  const [,table,y,x,symbol]=fields;
  const base91=value=>Array.from(value).reduce((total,char)=>total*91+char.charCodeAt(0)-33,0);
  const latitude=90-base91(y)/380926;
  const longitude=-180+base91(x)/190463;
  if(Math.abs(latitude)>90||Math.abs(longitude)>180)return null;
  return {latitude,longitude,table,symbol,tag,compressed:true};
}

function micEPosition(destination,bytes){
  if(bytes.length<9||!/^[0-9A-JP-Y]{3}[0-9P-Y]{3}$/.test(destination))return null;
  const [,degrees,minutes,hundredths,speedCode,courseHigh,courseLow,symbolCode,tableCode]=bytes;
  if(degrees<38||degrees>127||minutes<38||minutes>97||hundredths<28||hundredths>127)return null;
  const symbol=String.fromCharCode(symbolCode),table=String.fromCharCode(tableCode);
  if(!/^[!-~]$/.test(symbol)||!/^[/\\A-Z0-9]$/.test(table))return null;
  const digits=Array.from(destination,char=>
    char.charCodeAt(0)-(char>='P'?80:char>='A'?65:48)).join('');
  const latMinutes=Number(digits.slice(2))/100;
  const latitude=(Number(digits.slice(0,2))+latMinutes/60)*(destination[3]>='P'?1:-1);
  if(latMinutes>=60||Math.abs(latitude)>90)return null;
  const encodedDegrees=degrees-28+(destination[4]>='P'?100:0);
  const longitudeDegrees=encodedDegrees>=190?encodedDegrees-190:encodedDegrees>=180?encodedDegrees-80:encodedDegrees;
  const longitudeMinutes=(minutes-28)%60+(hundredths-28)/100;
  const longitude=(longitudeDegrees+longitudeMinutes/60)*(destination[5]>='P'?-1:1);
  const position={latitude,longitude,table,symbol,tag:null,compressed:false,format:'mic-e'};
  if([speedCode,courseHigh,courseLow].some(code=>code<28||code>127))return position;
  position.speedKnots=(10*(speedCode-28)+Math.floor((courseHigh-28)/10))%800;
  const course=((courseHigh-28)%10*100+courseLow-28)%400;
  position.courseDegrees=course>=1&&course<=360?course:null;
  return position;
}

export function readAx25Frame(bytes) {
  if(!bytes||bytes.length<17||frameCheck(bytes.subarray(0,-2))!==
    (bytes.at(-2)|(bytes.at(-1)<<8)))return null;
  const addresses=[];
  let cursor=0;
  for(;cursor+7<=bytes.length-3&&addresses.length<10;cursor+=7){
    // Only the SSID octet may end an address. AX.25 padding is ASCII space.
    const encoded=bytes.subarray(cursor,cursor+6);
    if(encoded.some(x=>x&1))return null;
    const call=String.fromCharCode(...encoded.map(x=>x>>1)).replace(/ +$/,'');
    if(!/^[A-Z0-9]{1,6}$/.test(call))return null;
    const last=bytes[cursor+6], ssid=(last>>1)&15;
    addresses.push(ssid?call+'-'+ssid:call);
    if(last&1){cursor+=7;break;}
  }
  if(addresses.length<2||!(bytes[cursor-1]&1)||cursor>=bytes.length-2)return null;
  return {addresses,control:bytes[cursor],data:bytes.subarray(cursor+1,-2),fcs:bytes.at(-2)|(bytes.at(-1)<<8)};
}

export function parseFrame(bytes) {
  const frame=readAx25Frame(bytes);
  if(!frame||frame.control!==0x03||frame.data[0]!==0xf0)return null;
  const {addresses}=frame,rawInformation=frame.data.subarray(1);
  const information=new TextDecoder('windows-1252').decode(rawInformation);
  const position=rawInformation[0]===0x60||rawInformation[0]===0x27?
    micEPosition(addresses[0].split('-')[0],rawInformation):aprsPosition(information);
  return {destination:addresses[0],source:addresses[1],path:addresses.slice(2),information,...(position?{position}:{})};
}

function power(samples,start,end,coefficient){
  let previous=0, before=0;
  for(let i=start;i<end;i++){
    const value=samples[i]+coefficient*previous-before;
    before=previous;previous=value;
  }
  return previous*previous+before*before-coefficient*previous*before;
}

function frameCollector(decoded){
  let frames=0,previous,rolling=0,bits=[],inFrame=false,firstTime,symbol=0;
  let fcsPassed=0,fcsRejected=0;
  const levels=[];
  function add(level,time){
    const tone=level<0,bit=Number(tone===previous);
    previous=tone;
    symbol++;
    if(levels.length<480)levels.push(level);
    rolling=((rolling<<1)|bit)&255;
    if(inFrame){
      if(!bits.length)firstTime=time;
      bits.push(bit);
      if(bits.length>3500){inFrame=false;bits=[];}
    }
    if(rolling!==126||symbol<8)return;
    if(inFrame&&bits.length>8){
      const bytes=hdlcFrameBytes(bits.slice(0,-8));
      if(bytes?.length>=17){
        if(frameCheck(bytes.subarray(0,-2))===(bytes.at(-2)|(bytes.at(-1)<<8)))fcsPassed++;
        else fcsRejected++;
      }
      const frame=parseFrame(bytes);
      if(frame){
        frames++;
        const key=JSON.stringify(frame);
        if(!decoded.some(value=>value.key===key&&Math.abs(value.time-firstTime)<.02))
          decoded.push({...frame,time:firstTime,key});
      }
    }
    inFrame=true;
    bits=[];
  }
  return {add,levels,get frames(){return frames;},get integrity(){return {fcsPassed,fcsRejected};}};
}

function frameResult(decoded,reader){
  const packets=decoded.sort((a,b)=>a.time-b.time).map(({key,...frame})=>frame);
  return {packets,decisions:reader.levels,integrity:reader.integrity,rate:baud,accepted:packets.length,
    text:packets.map(p=>p.source+'>'+[p.destination,...p.path].join(',')+':'+p.information).join('\n')};
}

const toneCoefficients=sampleRate=>[1200,2200].map(frequency=>2*Math.cos(2*Math.PI*frequency/sampleRate));
function toneLevel(audio,start,end,[mark,space]){
  const a=power(audio,start,end,mark),b=power(audio,start,end,space);
  return (a-b)/Math.max(1e-9,a+b);
}

function decodeTiming(audio,sampleRate,symbolRate) {
  const coeff=toneCoefficients(sampleRate),perSymbol=sampleRate/symbolRate,decoded=[];
  let best;
  for(let eighth=0;eighth<8;eighth++){
    const shift=perSymbol*eighth/8,reader=frameCollector(decoded);
    for(let symbol=0;Math.round(shift+(symbol+1)*perSymbol)<=audio.length;symbol++){
      const time=shift+symbol*perSymbol;
      reader.add(toneLevel(audio,Math.round(time),Math.round(time+perSymbol),coeff),time/sampleRate);
    }
    if(!best||reader.frames>best.frames||reader.frames===best.frames&&reader.integrity.fcsPassed>best.integrity.fcsPassed||
      !reader.frames&&!best.frames&&!reader.integrity.fcsPassed&&!best.integrity.fcsPassed&&
      reader.integrity.fcsRejected>best.integrity.fcsRejected)best=reader;
  }
  return frameResult(decoded,best);
}

function decodeAdaptive(audio,sampleRate){
  const coeff=toneCoefficients(sampleRate),span=sampleRate/baud,radius=Math.round(span*.43);
  const decoded=[],reader=frameCollector(decoded),stride=2,nominal=stride/span;
  let rate=nominal,phase=0,lastTone,lastEdge=-Infinity;
  for(let index=radius;index+radius<=audio.length;index+=stride){
    const before=phase;
    phase=(phase+rate)%1;
    const level=toneLevel(audio,index-radius,index+radius,coeff);
    if(before<.5&&phase>=.5)reader.add(level,Math.max(0,index-span/2)/sampleRate);
    if(Math.abs(level)<.16)continue;
    const tone=level<0;
    if(tone!==lastTone&&index-lastEdge>span*.52){
      const error=phase>.5?phase-1:phase;
      // Use tone transitions as timing references. Phase centers decisions
      // within a symbol and the slower rate correction follows clock drift.
      phase=(phase-.32*error+1)%1;
      rate=clamp(rate-.027*nominal*error,.94*nominal,1.06*nominal);
      lastTone=tone;
      lastEdge=index;
    }
  }
  return frameResult(decoded,reader);
}

export function decode(capture,offsetHz=0,{clockSearch=false}={}) {
  const {audio,sampleRate}=demodulate(capture,'FM',{bandwidth:8000,channelWidth:18000,offsetHz});
  return decodeAfsk(audio,sampleRate,clockSearch);
}

export function decodeAudio(audio,sampleRate,{clockSearch=false}={}){
  if(!(audio instanceof Float32Array)||!Number.isFinite(sampleRate)||sampleRate<8000||sampleRate>96000||
    audio.length<sampleRate/10||audio.length>sampleRate*60)
    throw new Error('Use áudio AFSK de 0,1 a 60 s com taxa entre 8 e 96 kHz.');
  return decodeAfsk(audio,sampleRate,clockSearch);
}

function decodeAfsk(audio,sampleRate,clockSearch){
  const nominal=decodeTiming(audio,sampleRate,baud);
  if(!clockSearch)return nominal;
  if(nominal.accepted)return {...nominal,clockPpm:0};
  for(let delta=2500;delta<=15000;delta+=2500){
    for(const clockPpm of [-delta,delta]){
      const result=decodeTiming(audio,sampleRate,baud*(1+clockPpm/1e6));
      if(result.accepted)return {...result,clockPpm};
    }
  }
  const adaptive=decodeAdaptive(audio,sampleRate);
  if(adaptive.accepted)return {...adaptive,clockPpm:null,clockMode:'adaptive'};
  return {...nominal,clockPpm:null};
}

export function example(frequency,{badFcs=false,compressed=false,micE=false,rate=192000}={}) {
  if(![48000,96000,192000].includes(rate))throw Error('Taxa de exemplo AFSK inválida.');
  const payload=[];
  for(const [call,ssid] of [[micE?'493PPP':'APRS',0],['N0CALL',7]]){
    payload.push(...Array.from(call.padEnd(6),letter=>letter.charCodeAt(0)<<1),0x60|(ssid<<1)|(call==='N0CALL'?1:0));
  }
  const information=micE?'\x60(_fn"Oj/':compressed?'=/5L!!<*e7>7P[ RF 95 DEMO':'!4903.50N/07201.75W>RF 95 DEMO';
  payload.push(0x03,0xf0,...new TextEncoder().encode(information));
  const fcs=frameCheck(payload)^Number(badFcs);
  payload.push(fcs&255,fcs>>8);
  const bits=Array.from({length:24},()=>flag).flat();
  let ones=0;
  for(const byte of payload)for(let i=0;i<8;i++){
    const bit=(byte>>i)&1;
    bits.push(bit);
    ones=bit?ones+1:0;
    if(ones===5){bits.push(0);ones=0;}
  }
  bits.push(...flag,...flag);
  const span=rate/baud, pad=91;
  const iq=new Int8Array((bits.length*span+pad)*2);
  let rfPhase=0, afPhase=0, space=false;
  bits.forEach((bit,index)=>{
    if(!bit)space=!space;
    for(let i=0;i<span;i++){
      afPhase+=2*Math.PI*(space?2200:1200)/rate;
      rfPhase+=2*Math.PI*2300*Math.sin(afPhase)/rate;
      const start=(pad+index*span+i)*2;
      iq[start]=Math.round(clamp(83*Math.cos(rfPhase),-128,127));
      iq[start+1]=Math.round(clamp(83*Math.sin(rfPhase),-128,127));
    }
  });
  return {iq,rate,frequency,source:'Simulação · APRS 1200',time:new Date().toISOString()};
}
