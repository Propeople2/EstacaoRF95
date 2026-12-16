import {runDsp} from './dsp-studio.js';
import {bleCodedHeaderSymbols,bleCodedSyncWord,decodeBleFecBlock,readBleCodedHeader} from './ble-coded.js';

export const bleChannels={...Object.fromEntries(Array.from({length:37},(_,channel)=>
  [channel,(2404+2*channel+(channel>=11?2:0))*1e6])),37:2402000000,38:2426000000,39:2480000000};
export const bleCaptureLimit=4_000_000;
const accessAddress=0x8e89bed6;
const pduTypes={0:'ADV_IND',2:'ADV_NONCONN_IND',4:'SCAN_RSP',6:'ADV_SCAN_IND'};
const maximumPduBits=(2+255+3)*8;
const extendedSizes=[6,6,1,2,3,18,1];
const auxiliaryPhys=['LE 1M','LE 2M','LE Coded'];
const byHex=bytes=>Array.from(bytes,byte=>byte.toString(16).toUpperCase().padStart(2,'0')).join('');

function crc24(pdu){
  let state=0x555555;
  for(const byte of pdu){
    for(let bit=0;bit<8;bit++){
      const feedback=((state>>>23)^(byte>>>bit))&1;
      state=((state<<1)&0xffffff)^(feedback?0x65b:0);
    }
  }
  return state;
}

function advertisingFields(data){
  const fields=[];
  for(let at=0;at<data.length;){
    const length=data[at++];
    if(!length)break;
    if(at+length>data.length)return {fields,malformed:true};
    const type=data[at],value=data.subarray(at+1,at+length);
    const details={type,hex:byHex(value)};
    if(type===8||type===9)details.name=new TextDecoder().decode(value);
    if(type===1&&value.length===1)details.flags=value[0];
    if(type===0xff&&value.length>=2)details.companyId=value[0]|(value[1]<<8);
    if((type===2||type===3)&&value.length>0&&value.length%2===0)details.uuid16=Array.from({length:value.length/2},(_,index)=>
      (value[2*index]|(value[2*index+1]<<8)).toString(16).toUpperCase().padStart(4,'0'));
    fields.push(details);
    at+=length;
  }
  return {fields,malformed:false};
}

function advertiser(bytes,random){
  if(!bytes)return {address:null,addressType:'Não anunciado'};
  const address=bytes.slice().reverse();
  const addressType=random?['Aleatório não resolvível','Aleatório resolvível','Reservado','Aleatório estático'][address[0]>>>6]:'Público';
  return {address:byHex(address).match(/../g).join(':'),addressType};
}

function extendedAdvertising(payload,flags){
  const headerLength=payload[0]&63,mode=payload[0]>>>6,end=1+headerLength;
  if(end>payload.length)return null;
  const headerFlags=headerLength?payload[1]:0;
  let cursor=headerLength?2:1;
  const parts=extendedSizes.map((size,index)=>{
    if(!(headerFlags&(1<<index)))return null;
    const part=payload.subarray(cursor,cursor+size);
    cursor+=size;
    return part;
  });
  if(cursor>end)return null;
  const [address,target,cte,adi,aux,sync,tx]=parts;
  let auxiliary=null;
  if(aux){
    const channel=aux[0]&63,unitsUs=aux[0]&0x80?300:30,phy=auxiliaryPhys[aux[2]>>>5]??null;
    const offset=(aux[1]|aux[2]<<8)&8191;
    auxiliary={channel,frequencyHz:channel<37?bleChannels[channel]:null,phy,unitsUs,offsetUs:offset*unitsUs,
      clockAccuracyPpm:aux[0]&0x40?50:500,packetAnnounced:offset>0,valid:channel<37&&phy!==null};
  }
  return {...advertiser(address,Boolean(flags&0x40)),data:payload.subarray(end),extended:{mode,headerLength,headerFlags,
    target:target?advertiser(target,Boolean(flags&0x80)):null,
    cte:cte?.[0]??null,sid:adi?adi[1]>>>4:null,did:adi?(adi[0]|(adi[1]&15)<<8):null,
    auxiliary,syncInfo:sync?byHex(sync):null,txPowerDbm:tx?(tx[0]<<24)>>24:null,
    additional:byHex(payload.subarray(cursor,end))}};
}

export function decodeBleAdvertising(bits,channel){
  if(!Object.hasOwn(bleChannels,channel))throw new Error('Escolha um canal BLE de 0 a 39.');
  if(bits.length<16)return {status:'incomplete'};
  let lfsr=channel|0x40,cursor=0;
  function next(){
    const chip=lfsr&1;
    lfsr=(lfsr>>>1)^(chip?0x44:0);
    return bits[cursor++]^chip;
  }
  function octet(){
    let byte=0;
    for(let index=0;index<8;index++)byte|=next()<<index;
    return byte;
  }
  const flags=octet(),length=octet(),type=flags&15,extended=type===7,primary=channel>=37;
  if(!extended&&(!primary||!pduTypes[type]))return {status:'unsupported'};
  if(extended?length<1:length<6||length>37)return {status:'length'};
  if(bits.length<(length+5)*8)return {status:'incomplete'};
  const pdu=new Uint8Array(2+length);
  pdu[0]=flags;pdu[1]=length;
  for(let i=2;i<pdu.length;i++)pdu[i]=octet();
  let received=0;
  for(let index=0;index<24;index++)received=(received<<1)|next();
  if(crc24(pdu)!==received)return {status:'crc'};
  const parsed=extended?extendedAdvertising(pdu.subarray(2),flags):
    {...advertiser(pdu.subarray(2,8),Boolean(flags&0x40)),data:pdu.subarray(8),extended:null};
  if(!parsed)return {status:'extended-header'};
  const {fields,malformed}=advertisingFields(parsed.data);
  const name=extended?(primary?'ADV_EXT_IND':'PDU estendido auxiliar'):pduTypes[type];
  return {status:'valid',type:name,length,crc:received.toString(16).toUpperCase().padStart(6,'0'),
    address:parsed.address,addressType:parsed.addressType,extended:parsed.extended,name:fields.find(field=>field.type===9)?.name??
      fields.find(field=>field.type===8)?.name??null,fields,malformed,pdu:byHex(pdu),bitsConsumed:cursor};
}

function channelPhase(input,tunedHz,symbolRate){
  const blocks=[];
  if(tunedHz!==input.center)blocks.push({type:'center',value:tunedHz-input.center});
  const outputRate=input.rate>=4*symbolRate?4*symbolRate:2*symbolRate;
  let rate=input.rate;
  for(const factor of [5,4,3,2]){
    while(Number.isInteger(rate/factor)&&rate/factor>=outputRate){
      blocks.push({type:'decimate',value:factor});rate/=factor;
    }
  }
  blocks.push({type:'lowpass',value:Math.round(.75*symbolRate)});
  const filtered=runDsp(input,{format:'estacao-rf95-dsp',version:1,blocks},bleCaptureLimit);
  const ratio=filtered.rate/outputRate;
  const size=Math.floor((filtered.iq.length/2-1)/ratio);
  const phase=new Float64Array(size),levels=new Float32Array(size);
  let previousI=0,previousQ=0;
  for(let index=0;index<size;index++){
    const at=index*ratio,pair=Math.floor(at),fraction=at-pair;
    const i=filtered.iq[2*pair]*(1-fraction)+filtered.iq[2*pair+2]*fraction;
    const q=filtered.iq[2*pair+1]*(1-fraction)+filtered.iq[2*pair+3]*fraction;
    if(index)phase[index]=phase[index-1]+Math.atan2(previousI*q-previousQ*i,previousI*i+previousQ*q);
    levels[index]=Math.hypot(i,q)/128;
    previousI=i;previousQ=q;
  }
  return {phase,levels,rate:outputRate,offset:filtered.offset};
}

function countBits(value){
  let bits=0;
  while(value){value&=value-1;bits++;}
  return bits;
}

export function scanBleAdvertising(input,channel,phy='LE 1M'){
  if(!Object.hasOwn(bleChannels,channel))throw new Error('Escolha um canal BLE de 0 a 39.');
  if(!['LE 1M','LE 2M','LE Coded'].includes(phy))throw new Error('Escolha uma camada física BLE disponível.');
  const coded=phy==='LE Coded',fast=phy==='LE 2M',symbolRate=fast?2e6:1e6;
  const preambleBits=fast?16:8,syncWord=coded?bleCodedSyncWord:accessAddress,syncLength=coded?336:32+preambleBits;
  const near=word=>coded?(word&(word-1))===0:word===0;
  if(fast&&channel>=37)throw new Error('Use um canal secundário de 0 a 36 para anúncios LE 2M.');
  const tunedHz=bleChannels[channel];
  if(!Number.isInteger(input.rate)||input.rate<2*symbolRate||Math.abs(tunedHz-input.center)+.8*symbolRate>input.rate*.45)
    throw new Error('Use I/Q a partir de '+(2*symbolRate/1e6)+' MS/s com o canal BLE inteiro dentro da janela.');
  const work=channelPhase(input,tunedHz,symbolRate),stride=work.rate/symbolRate;
  const tolerance=Math.ceil(input.rate/symbolRate);
  const origin=sample=>Math.round(work.offset+sample*input.rate/work.rate);
  const found=[],candidates=[];
  for(let phase=0;phase<stride&&found.length<500;phase++){
    const decisions=new Uint8Array(Math.max(0,Math.floor((work.phase.length-1-phase)/stride)));
    for(let bit=0;bit<decisions.length;bit++){
      const start=phase+bit*stride;
      decisions[bit]=Number(work.phase[start+stride]>work.phase[start]);
    }
    let register=0;
    for(let bit=0;bit<decisions.length;bit++){
      register=((register>>>1)|(decisions[bit]<<31))>>>0;
      if(bit<syncLength-1)continue;
      const difference=(register^syncWord)>>>0;
      const inverted=!near(difference);
      if(inverted&&!near((~difference)>>>0))continue;
      const begin=bit-syncLength+1;
      const start=phase+begin*stride,first=origin(start);
      if(work.levels[start]<.02)continue;
      let frame;
      if(coded){
        const header=readBleCodedHeader(decisions.subarray(begin),inverted);
        if(header.status==='preamble')continue;
        if(header.status!=='valid')frame=header;
        else{
          const from=begin+bleCodedHeaderSymbols;
          const tail=decisions.subarray(from,from+(maximumPduBits+3)*header.scheme);
          const data=decodeBleFecBlock(tail,header.scheme,false,inverted);
          frame=decodeBleAdvertising(data.bits,channel);
          if(frame.status==='valid'){
            const length=(frame.bitsConsumed+3)*header.scheme;
            if(!frame.extended)frame={status:'unsupported'};
            else if(tail.length<length)frame={status:'incomplete'};
            else{
              const final=decodeBleFecBlock(tail.subarray(0,length),header.scheme,true,inverted);
              frame=decodeBleAdvertising(final.bits,channel);
              if(frame.status!=='valid'||(frame.bitsConsumed+3)*header.scheme!==length)frame={status:'coded-end'};
              else Object.assign(frame,{coding:header.scheme,codedHeaderErrors:header.symbolErrors,codedBodyErrors:final.symbolErrors,
                airSymbols:bleCodedHeaderSymbols+length});
            }
          }
        }
      }else{
        let preamble=0;
        for(let index=0;index<preambleBits;index++)preamble|=(decisions[begin+index]^Number(inverted))<<index;
        if(countBits(preamble^(fast?0xaaaa:0xaa))>1)continue;
        const tail=decisions.subarray(bit+1,bit+1+maximumPduBits);
        frame=decodeBleAdvertising(inverted?tail.map(value=>value^1):tail,channel);
      }
      const duplicate=candidates.find(row=>Math.abs(row.first-first)<=tolerance);
      if(!duplicate)candidates.push({first,status:frame.status});
      else if(frame.status==='valid')duplicate.status='valid';
      if(frame.status!=='valid'||found.some(row=>Math.abs(row.first-first)<=tolerance))continue;
      const stop=Math.min(work.levels.length,start+(frame.airSymbols??syncLength+frame.bitsConsumed)*stride);
      let power=0;
      for(let i=start;i<stop;i++)power+=work.levels[i]*work.levels[i];
      const levelDbfs=power>0?10*Math.log10(power/(stop-start)):null;
      found.push({...frame,first,inverted,end:origin(stop),levelDbfs});
      if(found.length>=500)break;
    }
  }
  return {channel,tunedHz,rate:input.rate,centerHz:input.center,phy,rows:found.sort((a,b)=>a.first-b.first),
    candidates:candidates.length,invalidCrc:candidates.filter(row=>row.status==='crc').length,
    invalidExtended:candidates.filter(row=>row.status==='extended-header').length,
    invalidCoding:candidates.filter(row=>['coded-header','coded-end'].includes(row.status)).length,
    incomplete:candidates.filter(row=>row.status==='incomplete').length,
    unsupported:candidates.filter(row=>row.status==='unsupported').length,limitReached:found.length>=500};
}
