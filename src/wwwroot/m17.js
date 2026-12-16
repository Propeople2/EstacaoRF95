import {decodeLich} from './m17-lich.js';
import {m17BertMeter} from './m17-bert.js';

const alphabet=' ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-/.';
const randomizer=[
  0xd6,0xb5,0xe2,0x30,0x82,0xff,0x84,0x62,0xba,0x4e,0x96,0x90,0xd8,0x98,0xdd,0x5d,
  0x0c,0xc8,0x52,0x43,0x91,0x1d,0xf8,0x6e,0x68,0x2f,0x35,0xda,0x14,0xea,0xcd,0x76,
  0x19,0x8d,0xd5,0x80,0xd1,0x33,0x87,0x13,0x57,0x18,0x2d,0x29,0x78,0xc3
];
const frameTypes=new Map([[0x55f7,'LSF'],[0xff5d,'Stream'],[0x75ff,'Pacote'],[0xdf55,'BERT']]);
const bitAt=(bytes,index)=>(bytes[index>>3]>>(7-(index&7)))&1;
const qpp=index=>(45*index+92*index*index)%368;
const parity=Uint8Array.from({length:32},(_,value)=>
  (value^(value>>1)^(value>>2)^(value>>3)^(value>>4))&1);

export function m17Crc(bytes){
  let crc=0xffff;
  for(const byte of bytes){
    crc^=byte<<8;
    for(let index=0;index<8;index++)crc=((crc<<1)^((crc&0x8000)?0x5935:0))&0xffff;
  }
  return crc;
}

function address(bytes){
  let code=0;
  for(const byte of bytes)code=code*256+byte;
  if(code===0)return 'Inválido';
  if(code===0xffffffffffff)return 'BROADCAST';
  if(code>=40**9)return '0x'+code.toString(16).toUpperCase();
  let text='';
  while(code){
    text+=alphabet[code%40];
    code=Math.floor(code/40);
  }
  return text;
}

function linkSetup(raw){
  if(m17Crc(raw)!==0)return null;
  const flags=raw[12]*256+raw[13];
  const version=flags>>12?'3':'2';
  const v3=version==='3';
  const data=v3?flags>>12:(flags>>1)&3;
  const packet=v3?data===15:!(flags&1);
  const protectedCode=v3?(flags>>9)&7:(flags>>3)&3;
  return {
    source:address(raw.subarray(6,12)),destination:address(raw.subarray(0,6)),version,flags,
    mode:packet?'Pacote':'Fluxo',payload:packet?'Dados em pacote':(['Reservado','Dados','Voz','Voz e dados'][data]??'Reservado'),
    can:v3?flags&15:(flags>>7)&15,protectedCode,
    protection:(v3?['Aberto','Scrambler 8','Scrambler 16','Scrambler 24','AES-128','AES-192','AES-256','Reservado']:
      ['Aberto','Scrambler','AES','Reservado'])[protectedCode],
    metaType:v3?(flags>>4)&15:(flags>>5)&3,crc:raw[28]*256+raw[29]
  };
}

export function viterbi(bits){
  let metrics=new Float64Array(16).fill(Infinity);
  let next=new Float64Array(16);
  const history=new Uint8Array(bits.length/2*16);
  metrics[0]=0;
  for(let time=0;time<bits.length/2;time++){
    next.fill(Infinity);
    const first=bits[2*time],second=bits[2*time+1];
    for(let state=0;state<16;state++){
      for(let bit=0;bit<2;bit++){
        const register=(state<<1)|bit,target=register&15;
        const cost=metrics[state]+Number(first>=0&&first!==parity[register&0x19])+
          Number(second>=0&&second!==parity[register&0x17]);
        if(cost<next[target]){
          next[target]=cost;
          history[time*16+target]=state;
        }
      }
    }
    [metrics,next]=[next,metrics];
  }
  let state=0;
  const result=new Uint8Array(Math.ceil(bits.length/16));
  for(let time=bits.length/2-1;time>=0;time--){
    result[time>>3]|=(state&1)<<(7-time%8);
    state=history[time*16+state];
  }
  return {bytes:result,corrections:metrics[0]};
}

function decodedAirBits(frame){
  const payload=frame.subarray(2);
  return Uint8Array.from({length:368},(_,index)=>{
    const shuffled=qpp(index);
    return bitAt(payload,shuffled)^bitAt(randomizer,shuffled);
  });
}

function depuncture(bits,total,omit){
  const output=new Int8Array(total).fill(-1);
  let cursor=0;
  for(let index=0;index<total&&cursor<bits.length;index++)if(!omit(index))output[index]=bits[cursor++];
  return output;
}

function airLinkSetup(frame){
  const expanded=depuncture(decodedAirBits(frame),488,index=>index%61%4===2);
  const decoded=viterbi(expanded);
  const fields=linkSetup(decoded.bytes.subarray(0,30));
  return fields?{...fields,corrections:decoded.corrections}:null;
}

function airStream(frame){
  const bits=decodedAirBits(frame),lich=decodeLich(bits.subarray(0,96));
  const decoded=viterbi(depuncture(bits.subarray(96),296,index=>index%12===11));
  const number=decoded.bytes[0]*256+decoded.bytes[1];
  return {number:number&0x7fff,last:Boolean(number&0x8000),lich,corrections:decoded.corrections,
    payload:decoded.bytes.subarray(2,18)};
}

const packetProtocols=['RAW','AX.25','APRS','6LoWPAN','IPv4','SMS','Winlink','TLE'];
function packetFields(raw){
  if(raw.length<3||m17Crc(raw)!==0)return null;
  const data=raw.subarray(0,-2);
  let id=data[0],width=1;
  if(id>=128){
    width=id>=0xf0?4:id>=0xe0?3:id>=0xc2?2:0;
    if(!width||id>=0xf8||width>data.length)return null;
    id&=(1<<(7-width))-1;
    for(let index=1;index<width;index++){
      if((data[index]&0xc0)!==0x80)return null;
      id=(id<<6)|(data[index]&0x3f);
    }
    if(id<[0,0,0x80,0x800,0x10000][width])return null;
  }
  const payload=data.subarray(width);
  let text=null;
  if(id===5){
    if(!payload.length||payload.at(-1)!==0||payload.subarray(0,-1).includes(0))return null;
    try{text=new TextDecoder('utf-8',{fatal:true}).decode(payload.subarray(0,-1));}
    catch{return null;}
    if(/[\x00-\x08\x0b-\x1f\x7f]/.test(text))return null;
  }
  return {id,protocol:packetProtocols[id]??'0x'+id.toString(16).toUpperCase(),bytes:payload.length,
    text,crc:raw.at(-2)*256+raw.at(-1)};
}

function packetCollector(){
  const buffer=new Uint8Array(825);
  let source=null,length=0,corrections=0;
  function start(context){
    source=context?.mode==='Pacote'&&!context.protectedCode?context:null;
    length=corrections=0;
  }
  function accept(frame){
    if(!source)return {invalid:false,result:null};
    const decoded=viterbi(depuncture(decodedAirBits(frame),420,index=>index%8===7));
    const meta=decoded.bytes[25],last=Boolean(meta&0x80),counter=(meta>>2)&31;
    const count=last?counter:25;
    if(count<1||count>25||length+count>buffer.length||(!last&&counter!==length/25)){
      start(null);
      return {invalid:true,result:null};
    }
    buffer.set(decoded.bytes.subarray(0,count),length);
    length+=count;
    corrections+=decoded.corrections;
    if(!last)return {invalid:false,result:null};
    const fields=packetFields(buffer.subarray(0,length));
    const result=fields?{...fields,source:source.source,destination:source.destination,corrections}:null;
    start(null);
    return {invalid:!result,result};
  }
  return {start,accept};
}

function lichCollector(){
  const candidates=[{shift:5,version:'2'},{shift:4,version:'3'}].map(candidate=>({...candidate,chunks:new Map()}));
  let previous=null,emitted=null;
  function reset(){
    previous=emitted=null;
    candidates.forEach(candidate=>candidate.chunks.clear());
  }
  function accept({number,last,lich}){
    if(previous!==null&&number!==((previous+1)&0x7fff))reset();
    previous=number;
    let result=null;
    if(lich)for(const {shift,version,chunks} of candidates){
      const marker=lich.bytes[5];
      const index=marker>>shift;
      if(index>5||marker&((1<<shift)-1))continue;
      chunks.set(index,lich);
      if(chunks.size<6)continue;
      const raw=new Uint8Array(30);
      let corrections=0;
      for(const [slot,chunk] of chunks){
        raw.set(chunk.bytes.subarray(0,5),slot*5);
        corrections+=chunk.corrected;
      }
      const fields=linkSetup(raw),identity=raw.toString();
      if(fields?.version===version&&identity!==emitted){
        emitted=identity;
        result={...fields,corrections,reassembled:true};
      }
    }
    if(last)reset();
    return result;
  }
  return {reset,accept};
}

function voiceCollector(){
  const voices=[];
  let context=null,segment=null,previous=null;
  function finish(){
    if(segment){
      const size=segment.rate===3200?16:8;
      const data=new Uint8Array(segment.chunks.length*size);
      segment.chunks.forEach((chunk,index)=>data.set(chunk,index*size));
      const {chunks,...info}=segment;
      voices.push({...info,frames:chunks.length,data});
    }
    segment=null;
    previous=null;
  }
  function start(link){
    finish();
    const rate=link?.payload==='Voz'?3200:link?.payload==='Voz e dados'?1600:0;
    context=rate&&link?.mode==='Fluxo'&&!link.protectedCode?{rate,source:link.source,destination:link.destination}:null;
  }
  function accept(frame,offset){
    if(!context)return;
    if(previous!==null&&frame.number!==((previous+1)&0x7fff))finish();
    segment??={...context,offset,firstFrame:frame.number,chunks:[]};
    segment.chunks.push(frame.payload.subarray(0,context.rate===3200?16:8));
    previous=frame.number;
    if(frame.last)start(null);
  }
  return {start,accept,finish,voices};
}

export function inspectM17(bytes,format){
  const frameSize=format==='air'?48:format==='lsf'?30:0;
  if(!frameSize||!bytes.length||bytes.length%frameSize||bytes.length>frameSize*10000)
    throw new Error('Escolha um arquivo com até 10.000 quadros M17 físicos de 48 bytes, ou LSF de 30 bytes, conforme o formato.');
  const rows=[],stream=[],packets=[],bert=[],collector=lichCollector(),packet=packetCollector(),voice=voiceCollector(),meter=m17BertMeter();
  const totals={LSF:0,Stream:0,Pacote:0,BERT:0,unknown:0,badCrc:0,badPacket:0};
  for(let offset=0;offset<bytes.length;offset+=frameSize){
    const frame=bytes.subarray(offset,offset+frameSize);
    const kind=frameSize===30?'LSF':frameTypes.get(frame[0]*256+frame[1]);
    if(kind!=='BERT')meter.reset();
    if(!kind){collector.reset();packet.start(null);voice.start(null);totals.unknown++;continue;}
    totals[kind]++;
    if(kind==='BERT'){
      collector.reset();
      packet.start(null);
      voice.start(null);
      const decoded=viterbi(depuncture(decodedAirBits(frame),402,index=>index%12===11));
      bert.push({offset,corrections:decoded.corrections,...meter.measure(decoded.bytes)});
      continue;
    }
    if(kind==='Pacote'){
      collector.reset();
      voice.start(null);
      const {invalid,result}=packet.accept(frame);
      if(invalid)totals.badPacket++;
      if(result)packets.push({offset,...result});
      continue;
    }
    if(kind==='Stream'){
      packet.start(null);
      const received=airStream(frame);
      const {number,last,corrections,lich}=received;
      stream.push({offset,number,last,corrections,lichCorrections:lich?.corrected??null});
      const item=collector.accept(received);
      if(item)rows.push({offset,...item});
      voice.accept(received,offset);
      continue;
    }
    collector.reset();
    if(kind!=='LSF'){packet.start(null);voice.start(null);continue;}
    const item=frameSize===48?airLinkSetup(frame):linkSetup(frame);
    packet.start(item);
    voice.start(item);
    if(item)rows.push({offset,...item});
    else totals.badCrc++;
  }
  voice.finish();
  return {format,totals,rows,stream,packets,bert,voices:voice.voices,frames:bytes.length/frameSize};
}
