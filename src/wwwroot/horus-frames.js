const v3Sizes=[32,48,64,96,128];
const sortedAlphabet=chars=>[...chars].sort().join('');
const callsignAlphabet=sortedAlphabet('-/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
const sensorAlphabet=sortedAlphabet('abcdefghijklmnopqrstuvwxyz0123456789-');
const customAlphabet=sortedAlphabet('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_ +/=-.');
const hex=bytes=>Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('').toUpperCase();

function crc16(bytes){
  let crc=0xffff;
  for(const byte of bytes){
    crc^=byte<<8;
    for(let i=0;i<8;i++)crc=((crc<<1)^(crc&32768?0x1021:0))&65535;
  }
  return crc;
}

class PackedBits{
  constructor(bytes){this.bytes=bytes;this.offset=0;}

  read(width){
    if(this.offset+width>this.bytes.length*8)throw Error('Campo UPER truncado.');
    let value=0;
    for(let i=0;i<width;i++){
      const bit=this.offset++;
      value=value*2+(this.bytes[bit>>3]>>(7-bit%8)&1);
    }
    return value;
  }

  range(min,max){
    const value=min+this.read(Math.ceil(Math.log2(max-min+1)));
    if(value>max)throw Error('Valor fora do intervalo ASN.1.');
    return value;
  }

  octets(length){
    if(length*8>this.bytes.length*8-this.offset)throw Error('Campo UPER truncado.');
    return Uint8Array.from({length},()=>this.read(8));
  }

  length(){
    const first=this.read(8);
    if(first<128)return first;
    if(first<192)return (first&63)*256+this.read(8);
    throw Error('Comprimento UPER fragmentado fora do quadro Horus.');
  }

  string(alphabet,min,max){
    const count=this.range(min,max);
    return Array.from({length:count},()=>alphabet[this.range(0,alphabet.length-1)]).join('');
  }

  integer(){
    const bytes=this.octets(this.length());
    if(!bytes.length)throw Error('Inteiro ASN.1 vazio.');
    let value=BigInt(bytes[0]>=128?bytes[0]-256:bytes[0]);
    for(const byte of bytes.subarray(1))value=value*256n+BigInt(byte);
    const number=Number(value);
    return Number.isSafeInteger(number)?number:value.toString();
  }

  real(){
    const bytes=this.octets(this.length());
    if(!bytes.length)return 0;
    const code=bytes[0];
    if(bytes.length===1&&code>=64&&code<=67)
      return ['+INF','-INF','NaN',0][code-64];
    if(!(code&128)){
      const text=String.fromCharCode(...bytes.subarray(1)).trim().replace(',','.');
      const value=Number(text);
      if(code<1||code>3||!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(text)||
        !Number.isFinite(value))throw Error('REAL ASN.1 inválido.');
      return value;
    }
    const base=[2,8,16][(code>>4)&3];
    const extended=(code&3)===3,first=extended?2:1;
    const count=extended?bytes[1]:(code&3)+1;
    if(!base||!count||first+count>=bytes.length)throw Error('REAL ASN.1 binário inválido.');
    let exponent=bytes[first]>=128?bytes[first]-256:bytes[first],mantissa=0;
    for(const byte of bytes.subarray(first+1,first+count))exponent=exponent*256+byte;
    for(const byte of bytes.subarray(first+count))mantissa=mantissa*256+byte;
    const value=(code&64?-1:1)*mantissa*2**((code>>2)&3)*base**exponent;
    if(!Number.isFinite(value))throw Error('REAL ASN.1 acima do intervalo numérico.');
    return value;
  }
}

function fields(bits,keys,decode){
  const flags=keys.map(()=>bits.read(1)),data={};
  for(const [index,key] of keys.entries())if(flags[index])data[key]=decode();
  return data;
}

function sensor(bits){
  const [named,hasValue]=[bits.read(1),bits.read(1)],result={};
  if(named)result.name=bits.string(sensorAlphabet,1,20);
  if(!hasValue)return result;
  const kind=bits.read(2);
  result.kind=['string','integer','real','flags'][kind];
  if(kind===0)result.value=bits.string(customAlphabet,0,255);
  else if(kind===3)result.value=Array.from({length:8},()=>Boolean(bits.read(1)));
  else result.value=Array.from({length:bits.range(1,4)},()=>kind===1?bits.integer():bits.real());
  return result;
}

// Unaligned PER for the published HorusBinaryV3 Telemetry sequence.
function decodeV3(payload){
  const bits=new PackedBits(payload),extended=bits.read(1);
  const optional=Array.from({length:11},()=>bits.read(1));
  const callsign=bits.string(callsignAlphabet,1,15),sequence=bits.read(16);
  const time=bits.range(-1,86400),latitude=bits.range(-9000000,9000000)/100000;
  const longitude=bits.range(-18000000,18000000)/100000,altitude=bits.range(-1000,50000);
  const frame={version:3,callsign,sequence,utcSeconds:time<0?null:time,latitude,longitude,
    altitudeM:altitude===-1000?null:altitude};
  const readOptional=[
    ['sensors',()=>Array.from({length:bits.range(1,4)},()=>sensor(bits))],
    ['speedKmh',()=>bits.range(0,512)],
    ['satellites',()=>bits.range(0,31)],
    ['ascentMs',()=>bits.range(-32767,32767)/100],
    ['pressureHpa',()=>bits.range(0,12000)/10],
    ['temperaturesC',()=>fields(bits,['internal','external','custom1','custom2'],()=>bits.range(-1023,1023)/10)],
    ['humidityPercent',()=>bits.range(0,100)],
    ['voltagesV',()=>fields(bits,['battery','solar','custom1','custom2'],()=>bits.read(14)/1000)],
    ['counts',()=>Array.from({length:bits.range(1,8)},()=>bits.integer())],
    ['gnssPowerSaveState',()=>['psmNotActive','enabled','acquisition','tracking','optimised','inactive'][bits.range(0,5)]],
    ['customHex',()=>hex(bits.octets(bits.read(8)))],
  ];
  for(const [index,[key,read]] of readOptional.entries())if(optional[index])frame[key]=read();
  if(extended){
    const large=bits.read(1),count=(large?bits.length():bits.read(6)+1);
    const present=Array.from({length:count},()=>bits.read(1));
    for(const [index,yes] of present.entries())if(yes){
      const bytes=bits.octets(bits.length());
      if(index===0){
        if(bytes.length!==1||bytes[0]&31)throw Error('Extensão Via inválida.');
        frame.via=['sondehub','nohub'][bytes[0]>>5]??'desconhecido';
      }else (frame.otherExtensions??=[]).push({index,hex:hex(bytes)});
    }
  }
  while(bits.offset<payload.length*8)if(bits.read(1))throw Error('Preenchimento Horus v3 com bits não nulos.');
  return frame;
}

function decodeV2(bytes,view){
  let frame;
  if(bytes.length===16){
    const fixed=offset=>((bytes[offset]<<8)|(bytes[offset+1]<<16)|(bytes[offset+2]<<24))*1e-7;
    frame={payloadId:bytes[0],sequence:bytes[1],utcSeconds:view.getUint16(2,true)*2,
      latitude:fixed(4),longitude:fixed(7),altitudeM:view.getUint16(10,true),
      batteryV:bytes[12]*5/255,flags:bytes[13]};
  }else{
    const [hours,minutes,seconds]=bytes.subarray(4,7);
    if(hours>=24||minutes>=60||seconds>60||(seconds===60&&(hours!==23||minutes!==59)))
      throw Error('Horário Horus v2 inválido.');
    frame={payloadId:view.getUint16(0,true),sequence:view.getUint16(2,true),utcSeconds:hours*3600+minutes*60+seconds,
      latitude:view.getFloat32(7,true),longitude:view.getFloat32(11,true),altitudeM:view.getUint16(15,true),
      speedKmh:bytes[17],satellites:bytes[18],temperatureC:view.getInt8(19),batteryV:bytes[20]*5/255,
      customHex:hex(bytes.subarray(21,30)),...(seconds===60?{leapSecond:true}:{})};
  }
  if(frame.utcSeconds>86400)throw Error('Horário Horus v2 inválido.');
  return {version:2,...frame};
}

export function decodeHorusFrame(bytes){
  if(bytes.length!==16&&!v3Sizes.includes(bytes.length))throw Error('Tamanho Horus v2/v3 inválido.');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const head=v3Sizes.includes(bytes.length)&&view.getUint16(0,true)===crc16(bytes.subarray(2));
  const tail=(bytes.length===16||bytes.length===32)&&
    view.getUint16(bytes.length-2,true)===crc16(bytes.subarray(0,-2));
  if(head&&tail)throw Error('Quadro ambíguo: o CRC coincide nos dois formatos.');
  if(!head&&!tail)throw Error('CRC Horus inválido.');
  const frame=head?decodeV3(bytes.subarray(2)):decodeV2(bytes,view);
  if(!Number.isFinite(frame.latitude)||Math.abs(frame.latitude)>90||
    !Number.isFinite(frame.longitude)||Math.abs(frame.longitude)>180)throw Error('Coordenadas Horus inválidas.');
  return {...frame,positionAvailable:frame.latitude!==0||frame.longitude!==0,bytes:bytes.length,rawHex:hex(bytes)};
}

export function readHorusFile(bytes,text){
  const records=text?new TextDecoder('utf-8',{fatal:true}).decode(bytes).split(/\r?\n/):[bytes];
  const frames=[],rejected=[];
  let count=0;
  for(const [index,record] of records.entries()){
    const value=text?record.trim():record;
    if(text&&!value)continue;
    if(++count>512)throw Error('O arquivo Horus tem mais de 512 quadros.');
    const line=text?index+1:null;
    try{
      if(text&&!/^(?:[a-f\d]{2}){1,128}$/i.test(value))throw Error('Linha hexadecimal inválida.');
      const data=text?Uint8Array.from(value.match(/../g),pair=>parseInt(pair,16)):value;
      frames.push({line,...decodeHorusFrame(data)});
    }catch(error){rejected.push({line,reason:error.message});}
  }
  if(count===0)throw Error('Arquivo Horus vazio.');
  return {frames,rejected};
}
