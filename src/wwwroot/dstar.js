const headerBits=660,headerBytes=41;
const trellisSteps=headerBits/2;
const pulseSync=0x557650;
const dataSync=0xaab468,voiceFrameBits=96,cycleFrames=21,maximumSlowCycles=12;
export const dstarAudioRate=48000;
const samplesPerSymbol=dstarAudioRate/4800;
const bitCount=value=>{
  value-=(value>>>1)&0x55555555;
  value=(value&0x33333333)+((value>>>2)&0x33333333);
  return Math.imul((value+(value>>>4))&0x0f0f0f0f,0x01010101)>>>24;
};

const headerMask=new Uint8Array(headerBits);
headerMask.set([0,0,0,0,1,1,1]);
for(let i=7;i<headerMask.length;i++)headerMask[i]=headerMask[i-7]^headerMask[i-4];

function viterbiHeader(bits){
  let costs=[0,Infinity,Infinity,Infinity];
  const previous=new Uint8Array(trellisSteps*4);
  for(let step=0;step<trellisSteps;step++){
    const next=[Infinity,Infinity,Infinity,Infinity];
    for(let state=0;state<4;state++){
      const a=state&1,b=state>>1;
      for(let bit=0;bit<2;bit++){
        const destination=a*2+bit;
        const cost=costs[state]+(bits[step*2]^(bit^a^b))+(bits[step*2+1]^(bit^b));
        if(cost<next[destination]){
          next[destination]=cost;previous[step*4+destination]=state;
        }
      }
    }
    costs=next;
  }
  const bytes=new Uint8Array(headerBytes);
  let position=0;
  for(let step=trellisSteps-1;step>=0;step--){
    if(step<headerBytes*8)bytes[step>>3]|=(position&1)<<(step&7);
    position=previous[step*4+position];
  }
  return {bytes,errors:costs[0]};
}

function headerCrc(bytes){
  let crc=0xffff;
  for(let i=0;i<headerBytes-2;i++){
    crc^=bytes[i];
    for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0x8408:0);
  }
  return crc^0xffff;
}

function headerFields(bytes){
  const text=(start,length)=>Array.from(bytes.subarray(start,start+length),value=>value>=32&&value<=126?String.fromCharCode(value):'�')
    .join('').trimEnd();
  return {flags:Array.from(bytes.subarray(0,3)),destinationRepeater:text(3,8),sourceRepeater:text(11,8),
    destination:text(19,8),station:text(27,8),suffix:text(35,4),packetType:bytes[0]&0x80?'Dados':'Voz digital',
    relay:Boolean(bytes[0]&0x40),control:Boolean(bytes[0]&0x10),emergency:Boolean(bytes[0]&0x08)};
}

export function decodeDstarHeader(bits){
  if(bits.length!==headerBits)throw new Error('O cabeçalho RF D-STAR precisa de exatamente 660 bits.');
  const ordered=new Uint8Array(headerBits);
  let index=0;
  for(let row=0;row<24;row++)for(let column=row;column<headerBits;column+=24){
    ordered[column]=bits[index]^headerMask[index];index++;
  }
  const {bytes,errors}=viterbiHeader(ordered);
  const expected=headerCrc(bytes),received=bytes[39]|(bytes[40]<<8);
  const valid=expected===received;
  return {valid,expected,received,errors,fields:valid?headerFields(bytes):null};
}

export function dstarPackedBits(bytes,limit=bytes.length*8){
  return Uint8Array.from({length:limit},(_,index)=>(bytes[index>>3]>>(index&7))&1);
}

function slowMessages(bits,bodyStart,inverted,bitBase=0){
  const messages=[];
  const signal=position=>bits[position]^(inverted?1:0);
  const unit=position=>{
    const bytes=new Uint8Array(3);
    for(let n=0;n<24;n++)bytes[n>>3]|=(signal(position+n)^headerMask[n])<<(n&7);
    return bytes;
  };
  for(let cycle=0;cycle<maximumSlowCycles;cycle++){
    const body=bodyStart+cycle*cycleFrames*voiceFrameBits;
    if(body+voiceFrameBits>bits.length)break;
    let word=0;
    for(let bit=0;bit<24;bit++)word=(word<<1)|signal(body+72+bit);
    if(bitCount(word^dataSync)>1)break;
    const segments=new Map();
    let conflict=false,first=null;
    for(let frame=1;frame<cycleFrames-1;frame+=2){
      const left=body+frame*voiceFrameBits+72,right=left+voiceFrameBits;
      if(right+24>bits.length)break;
      const bytes=[...unit(left),...unit(right)];
      if((bytes[0]&0xfc)!==0x40||!bytes.slice(1).every(value=>value>=32&&value<=126))continue;
      const index=bytes[0]&3,text=String.fromCharCode(...bytes.slice(1));
      if(segments.has(index)&&segments.get(index)!==text)conflict=true;
      segments.set(index,text);first??=left;
    }
    if(conflict||segments.size!==4)continue;
    const text=[0,1,2,3].map(index=>segments.get(index)).join('').trimEnd();
    if(!text)continue;
    const previous=messages.at(-1);
    if(previous?.text===text&&previous.lastCycle===cycle-1){previous.repetitions++;previous.lastCycle=cycle;}
    else messages.push({text,bit:bitBase+first,cycle,lastCycle:cycle,repetitions:1});
  }
  return messages;
}

function groupVoice(bits,body,inverted,fields){
  if(fields.destination!=='CQCQCQ'||fields.packetType!=='Voz digital'||fields.control||fields.flags[0]&0x27)return null;
  const data=[];
  const byte=pos=>{
    let b=0;
    for(let i=0;i<8;i++)b|=(bits[pos+i]^Number(inverted))<<i;
    return b;
  };
  for(let pos=body;pos+96<=bits.length&&data.length<6000*9;pos+=96){
    const frame=data.length/9%21;
    const sync=byte(pos+72)===0x55&&byte(pos+80)===0x2d&&byte(pos+88)===0x16;
    if(sync!==(frame===0))break;
    if(frame%2===1&&((byte(pos+72)^0x70)&0xe0)===0x80)break;
    if(byte(pos)===0x55&&byte(pos+8)===0x55&&byte(pos+16)===0x55&&byte(pos+24)===0x55)break;
    for(let i=0;i<9;i++)data.push(byte(pos+i*8));
  }
  return data.length?Uint8Array.from(data):null;
}
export function scanDstarHeaders(bits,maxHeaders=256,withMessages=true){
  let reg=0,truncated=0,checked=0;
  const headers=[];
  for(let i=0;i<bits.length&&headers.length<maxHeaders&&checked<2000;i++){
    reg=((reg<<1)|bits[i])&0xffffff;
    if(i<23)continue;
    const normal=bitCount(reg^pulseSync),inverted=24-normal;
    const mistakes=Math.min(normal,inverted);
    if(mistakes>2)continue;
    if(i+1+headerBits>bits.length){truncated++;continue;}
    checked++;
    const header=bits.slice(i+1,i+1+headerBits);
    if(inverted<normal)for(let n=0;n<header.length;n++)header[n]^=1;
    const result=decodeDstarHeader(header);
    if(!result.valid)continue;
    const reverse=inverted<normal;
    const row={...result,bit:i-23,polarity:reverse?'Invertida':'Normal',syncErrors:mistakes};
    if(withMessages&&result.fields.packetType==='Voz digital'&&!result.fields.control)
      row.messages=slowMessages(bits,i+1+headerBits,reverse);
    headers.push(row);
    i+=headerBits;reg=0;
  }
  if(withMessages)headers.forEach((h,index)=>{
    h.voice=groupVoice(bits.subarray(0,headers[index+1]?.bit??bits.length),h.bit+24+headerBits,h.polarity==='Invertida',h.fields);
  });
  return {headers,bits:bits.length,checked,truncated,limited:headers.length>=maxHeaders||checked>=2000};
}

export function dstarExample(){
  const hex='88d6cbcadbfdca24a4106e043ac4b15b572773b77006c866d28373e6abca8b7c248314dc3f701bc3c278e2a47fa94fd8b19e677f7caf3c36a8ee4184d99751a9cebe4387e687cf811646a4fc4f761b3f4da60e';
  return Uint8Array.from(hex.match(/../g),value=>Number.parseInt(value,16));
}

export function inspectDstarAudio(samples){
  if(samples.length<684*samplesPerSymbol)throw new Error('Selecione ao menos 143 ms de áudio de discriminador D-STAR.');
  const headers=[];
  const window=Math.ceil(dstarAudioRate*.8),overlap=Math.ceil(dstarAudioRate*.17);
  let scanned=0,limited=false;
  for(let start=0;start<samples.length&&headers.length<256;start+=window){
    const end=Math.min(samples.length,start+window+overlap),values=[];
    for(let i=start;i<end;i+=13)values.push(samples[i]);
    values.sort((a,b)=>a-b);
    const low=values[Math.floor(values.length*.035)],high=values[Math.floor(values.length*.965)];
    if(!(high-low>.004))continue;
    const center=(low+high)/2;
    const average=sample=>((samples[sample-1]??samples[sample])+samples[sample]+(samples[sample+1]??samples[sample]))/3;
    const hits=[];
    for(let phase=0;phase<samplesPerSymbol;phase++){
      const first=start+phase;
      const count=Math.max(0,Math.floor((end-1-first)/samplesPerSymbol)+1);
      const bits=Uint8Array.from({length:count},(_,index)=>average(first+index*samplesPerSymbol)>center?1:0);
      const scan=scanDstarHeaders(bits,256,false);
      scanned+=scan.checked;limited||=scan.limited;
      for(const item of scan.headers){
        if(item.errors>110)continue;
        const sample=first+item.bit*samplesPerSymbol;
        let eye=0;
        for(let bit=0;bit<24;bit++)eye+=Math.abs(average(sample+bit*samplesPerSymbol)-center);
        hits.push({...item,bit:Math.round(sample/samplesPerSymbol),sample,audioSeconds:sample/dstarAudioRate,clockPhase:phase,
          eye:eye/(24*(high-low)),score:item.errors+item.syncErrors*3,center});
      }
    }
    hits.sort((a,b)=>a.score-b.score||b.eye-a.eye);
    for(const candidate of hits){
      const previous=headers.findIndex(item=>Math.abs(item.sample-candidate.sample)<=samplesPerSymbol*1.4);
      if(previous>=0){
        const item=headers[previous];
        if(item.score>candidate.score||(item.score===candidate.score&&item.eye<candidate.eye))headers[previous]=candidate;
      }else if(headers.length<256)headers.push(candidate);
      else limited=true;
    }
  }
  const sorted=headers.sort((a,b)=>a.sample-b.sample).map(({score,center,...header},index)=>{
    if(header.fields.packetType!=='Voz digital'||header.fields.control)return header;
    const body=header.sample+(24+headerBits)*samplesPerSymbol;
    const count=Math.min(6000*voiceFrameBits,Math.floor(((headers[index+1]?.sample??samples.length)-1-body)/samplesPerSymbol)+1);
    const bits=Uint8Array.from({length:Math.max(0,count)},(_,index)=>{
      const sample=body+index*samplesPerSymbol;
      return (samples[sample-1]+samples[sample]+(samples[sample+1]??samples[sample]))/3>center?1:0;
    });
    return {...header,messages:slowMessages(bits,0,header.polarity==='Invertida',header.bit+24+headerBits),
      voice:groupVoice(bits,0,header.polarity==='Invertida',header.fields)};
  });
  return {headers:sorted,bits:Math.floor(samples.length/samplesPerSymbol),checked:scanned,truncated:0,limited,
    duration:samples.length/dstarAudioRate,format:'wav'};
}
