const utcEpoch=Date.UTC(1858,10,17);
const uint16=(bytes,offset)=>bytes[offset]*256+bytes[offset+1];
const length12=(bytes,offset)=>uint16(bytes,offset)&4095;
const accents={
  0xc1:'\u0300',0xc2:'\u0301',0xc3:'\u0302',0xc4:'\u0303',0xc5:'\u0304',0xc6:'\u0306',
  0xc7:'\u0307',0xc8:'\u0308',0xca:'\u030a',0xcb:'\u0327',0xcd:'\u030b',0xce:'\u0328',0xcf:'\u030c'
};
const encodings={0x11:'utf-16be',0x12:'euc-kr',0x13:'gb18030',0x14:'big5',0x15:'utf-8'};
const latinBroadcastText=new TextDecoder('iso-8859-15');

function brazilText(bytes,trim=true){
  // The Brazilian broadcast profile uses Latin-9 and may prefix text with SO.
  const text=bytes[0]===0x0e?bytes.subarray(1):bytes;
  if(text.some(byte=>byte<0x20||(byte>=0x7f&&byte<0xa0)))return null;
  const decoded=latinBroadcastText.decode(text);
  return trim?decoded.trim():decoded;
}

export function dvbText(bytes,trim=true){
  if(!bytes.length)return '';
  const first=bytes[0];
  let text='';
  if(first<0x20){
    const three=first===0x10&&bytes[1]===0;
    const page=three?bytes[2]:first>=1&&first<=11?first+4:null;
    const encoding=page?'iso-8859-'+page:encodings[first];
    if(!encoding)return '';
    try {text=new TextDecoder(encoding).decode(bytes.subarray(three?3:1));}
    catch {return '';}
  }else{
    for(let index=0;index<bytes.length;index++){
      const code=bytes[index],next=bytes[index+1];
      if(code>=0x20&&code<=0x7e)text+=String.fromCharCode(code);
      else if(code===0x8a)text+=' ';
      else if(code===0x86||code===0x87)continue;
      else if(accents[code]&&next>=0x41&&next<=0x7a){
        text+=(String.fromCharCode(next)+accents[code]).normalize('NFC');
        index++;
      }else if(code===0xa0)text+=' ';
      else if(code===0xa4)text+='€';
      else text+='�';
    }
  }
  const cleaned=text.replace(/[\u0000-\u001f\u007f-\u009f]/g,' ');
  return trim?cleaned.trim():cleaned;
}

function loopDescriptors(bytes,start,end,visit){
  let offset=start;
  for(;offset+2<=end;){
    const tag=bytes[offset],stop=offset+2+bytes[offset+1];
    if(stop>end)return false;
    visit(tag,bytes.subarray(offset+2,stop));
    offset=stop;
  }
  return offset===end;
}

export function readDvbServices(bytes){
  const end=bytes.length-4;
  if(end<11)return null;
  const services=[];
  let offset=11;
  const transportId=uint16(bytes,3),networkId=uint16(bytes,8);
  for(;offset+5<=end;){
    const id=uint16(bytes,offset),flags=bytes[offset+3];
    const start=offset+5,stop=start+length12(bytes,offset+3);
    if(stop>end)return null;
    let name='',provider='',type=null,brazilName=null,brazilProvider=null;
    const valid=loopDescriptors(bytes,start,stop,(tag,data)=>{
      if(tag!==0x48||data.length<3)return;
      const nameOffset=2+data[1],nameLength=data[nameOffset];
      if(nameOffset>=data.length||nameOffset+1+nameLength>data.length)return;
      type=data[0];
      const providerBytes=data.subarray(2,nameOffset),nameBytes=data.subarray(nameOffset+1,nameOffset+1+nameLength);
      provider=dvbText(providerBytes);
      name=dvbText(nameBytes);
      brazilProvider=brazilText(providerBytes);
      brazilName=brazilText(nameBytes);
    });
    if(!valid)return null;
    services.push({id,name,provider,brazilName,brazilProvider,type,conditional:!!(flags&0x10),running:flags>>5});
    offset=stop;
  }
  return offset===end?{transportId,networkId,services}:null;
}

export function readTimeOffsetCountries(bytes){
  const end=bytes.length-4;
  if(end<10||10+length12(bytes,8)!==end)return null;
  const countries=[];
  const valid=loopDescriptors(bytes,10,end,(tag,data)=>{
    if(tag!==0x58||data.length%13)return;
    for(let i=0;i<data.length;i+=13){
      const code=String.fromCharCode(data[i],data[i+1],data[i+2]);
      if(/^[A-Z]{3}$/.test(code))countries.push(code);
    }
  });
  return valid?countries:null;
}

function fromBcd(byte){
  const a=byte>>4,b=byte&15;
  return a<10&&b<10?a*10+b:null;
}

function timeParts(bytes,offset){
  const hours=fromBcd(bytes[offset]),minutes=fromBcd(bytes[offset+1]),seconds=fromBcd(bytes[offset+2]);
  if(hours===null||minutes===null||seconds===null||minutes>59||seconds>59)return null;
  return {hours,seconds:3600*hours+60*minutes+seconds};
}

function extendedEventPart(data){
  if(data.length<6)return null;
  const part=data[0]>>4,last=data[0]&15,language=String.fromCharCode(...data.subarray(1,4));
  const itemsEnd=5+data[4],textEnd=itemsEnd+1+data[itemsEnd];
  if(part>last||!/^[a-z]{3}$/i.test(language)||textEnd!==data.length)return null;
  const items=[];
  for(let at=5;at<itemsEnd;){
    const labelEnd=at+1+data[at],valueEnd=labelEnd+1+data[labelEnd];
    if(labelEnd>=itemsEnd||valueEnd>itemsEnd)return null;
    items.push({label:data.subarray(at+1,labelEnd),value:data.subarray(labelEnd+1,valueEnd)});
    at=valueEnd;
  }
  return {part,last,language,items,text:data.subarray(itemsEnd+1,textEnd),raw:data};
}

function addExtendedEventPart(groups,part){
  const group=groups.get(part.language)??{last:part.last,parts:new Map(),conflict:false};
  groups.set(part.language,group);
  const previous=group.parts.get(part.part)?.raw;
  if(group.last!==part.last||previous&&(previous.length!==part.raw.length||
    previous.some((value,index)=>value!==part.raw[index])))group.conflict=true;
  if(!previous)group.parts.set(part.part,part);
}

function extendedEventDescription(group,decoder){
  const parts=Array.from({length:group.last+1},(_,number)=>group.parts.get(number));
  return {
    description:parts.map(part=>decoder(part.text,false)).join('').trim(),
    items:parts.flatMap(part=>part.items.map(({label,value})=>({label:decoder(label),value:decoder(value)})))
  };
}

export function readDvbEvents(bytes){
  const end=bytes.length-4;
  if(end<14)return null;
  const transportId=uint16(bytes,8),networkId=uint16(bytes,10),serviceId=uint16(bytes,3);
  const current=bytes[0]===0x4e,events=[];
  let offset=14;
  for(;offset+12<=end;){
    const id=uint16(bytes,offset),mjd=uint16(bytes,offset+2);
    const startClock=timeParts(bytes,offset+4),duration=timeParts(bytes,offset+7);
    const at=offset+12,stop=at+length12(bytes,offset+10),flags=bytes[offset+10],texts=new Map(),details=new Map();
    if(stop>end)return null;
    const valid=loopDescriptors(bytes,at,stop,(tag,data)=>{
      if(tag===0x4e){
        const part=extendedEventPart(data);
        if(part)addExtendedEventPart(details,part);
        return;
      }
      if(tag!==0x4d||data.length<5)return;
      const language=String.fromCharCode(...data.subarray(0,3));
      const nameEnd=4+data[3],textLength=data[nameEnd];
      if(!/^[a-z]{3}$/i.test(language)||nameEnd>=data.length||nameEnd+1+textLength>data.length)return;
      const name=data.subarray(4,nameEnd),summary=data.subarray(nameEnd+1,nameEnd+1+textLength);
      texts.set(language,{language,name:dvbText(name),summary:dvbText(summary),
        brazilName:brazilText(name),brazilSummary:brazilText(summary)});
    });
    if(!valid)return null;
    for(const [language,group] of details){
      if(group.conflict||group.parts.size!==group.last+1)continue;
      const short=texts.get(language)??{language,name:'',summary:''};
      const extended=extendedEventDescription(group,dvbText);
      const brazilExtended=extendedEventDescription(group,(bytes,trim)=>brazilText(bytes,trim)??dvbText(bytes,trim));
      texts.set(language,{...short,extended,brazilExtended});
    }
    const starts=startClock&&startClock.hours<24&&mjd>=15000&&mjd!==65535?
      new Date(utcEpoch+mjd*86400000+startClock.seconds*1000).toISOString():null;
    events.push({id,serviceId,transportId,networkId,starts,durationSeconds:duration?.seconds??null,
      running:flags>>5,conditional:!!(flags&0x10),current,texts:[...texts.values()]});
    offset=stop;
  }
  return offset===end?{transportId,networkId,serviceId,events}:null;
}

function decimalDigits(bytes,count){
  let value=0;
  for(let index=0;index<count;index++){
    const byte=bytes[index>>1],digit=index&1?byte&15:byte>>4;
    if(digit>=10)return null;
    value=value*10+digit;
  }
  return value;
}

function satelliteDelivery(data){
  if(data.length!==11)return null;
  const frequency=decimalDigits(data,8),orbital=decimalDigits(data.subarray(4),4);
  const symbols=decimalDigits(data.subarray(7),7),flags=data[6],fec=data[10]&15;
  if(!frequency||orbital===null||!symbols)return null;
  return {system:flags&4?'DVB-S2':'DVB-S',frequencyHz:frequency*10000,orbitalDegrees:orbital/10,
    longitudeEast:!!(flags&128),polarization:['H','V','Circular E','Circular D'][(flags>>5)&3],
    modulation:['Automática','QPSK','8PSK','16-QAM'][flags&3],symbolRate:symbols*100,
    rollOff:flags&4?[.35,.25,.20,null][(flags>>3)&3]:.35,
    fec:['—','1/2','2/3','3/4','5/6','7/8','8/9','3/5','4/5','9/10'][fec]??'—'};
}

function terrestrialDelivery(data,isdb){
  if(isdb){
    if(data.length<4||data.length%2)return [];
    const mode=data[1]&3,frequencies=[];
    for(let i=2;i<data.length;i+=2){
      const channel=uint16(data,i);
      if(channel)frequencies.push({system:'ISDB-T',frequencyHz:Math.round(channel*1e6/7),areaCode:uint16(data,0)>>4,
        guard:['1/32','1/16','1/8','1/4'][(data[1]>>2)&3],mode:mode<3?mode+1:null});
    }
    return frequencies;
  }
  if(data.length!==11)return [];
  const frequency=new DataView(data.buffer,data.byteOffset,data.byteLength).getUint32(0,false)*10;
  return frequency?[{system:'DVB-T',frequencyHz:frequency,bandwidthHz:([8,7,6,5][data[4]>>5]??0)*1e6||null}]:[];
}

export function readDvbNetwork(bytes){
  const end=bytes.length-4;
  if(end<12)return null;
  const networkId=uint16(bytes,3),networkEnd=10+length12(bytes,8);
  if(networkEnd+2>end)return null;
  let networkName='';
  if(!loopDescriptors(bytes,10,networkEnd,(tag,data)=>{if(tag===0x40)networkName=dvbText(data);}))return null;
  const transportEnd=networkEnd+2+length12(bytes,networkEnd);
  if(transportEnd!==end)return null;
  const transports=[];
  let offset=networkEnd+2;
  for(;offset+6<=end;){
    const transportId=uint16(bytes,offset),originalNetworkId=uint16(bytes,offset+2);
    const start=offset+6,stop=start+length12(bytes,offset+4);
    if(stop>end)return null;
    const delivery=[],partialServices=[];
    let remoteKey=null;
    const valid=loopDescriptors(bytes,start,stop,(tag,data)=>{
      if(tag===0x43){
        const satellite=satelliteDelivery(data);
        if(satellite)delivery.push(satellite);
      }
      if(tag===0x5a||tag===0xfa)delivery.push(...terrestrialDelivery(data,tag===0xfa));
      if(tag===0xcd&&data.length>=2)remoteKey=data[0]||null;
      if(tag===0xfb&&data.length%2===0)
        for(let i=0;i<data.length;i+=2)partialServices.push(uint16(data,i));
    });
    if(!valid)return null;
    const isdb=delivery.some(row=>row.system==='ISDB-T');
    transports.push({transportId,originalNetworkId,delivery,
      remoteKey:isdb?remoteKey:null,partialServices:isdb?partialServices:[]});
    offset=stop;
  }
  return offset===end?{networkId,networkName,transports}:null;
}

export function lnbIntermediate(rfMHz,loMHz){
  if(!Number.isFinite(rfMHz)||!Number.isFinite(loMHz)||rfMHz<=0||loMHz<=0)return null;
  return {frequencyMHz:Math.abs(rfMHz-loMHz),inverted:loMHz>rfMHz};
}

export function lnbPlan(rfMHz,loMHz,symbolRate,rollOff,capture,limits=[1,6000]){
  const intermediate=lnbIntermediate(rfMHz,loMHz);
  if(!intermediate||!Number.isFinite(symbolRate)||symbolRate<=0||symbolRate>100e6||
    !Number.isFinite(rollOff)||rollOff<0||rollOff>.5)return null;
  const bandwidthHz=symbolRate*(1+rollOff),halfMHz=bandwidthHz/2e6;
  const {frequencyMHz}=intermediate,folded=frequencyMHz<=halfMHz;
  const startMHz=Math.max(0,frequencyMHz-halfMHz),endMHz=frequencyMHz+halfMHz;
  const fitsReceiver=!folded&&startMHz>=limits[0]&&endMHz<=limits[1];
  let coverage=null;
  if(capture&&Number.isFinite(capture.frequency)&&capture.rate>0){
    const usable=capture.rate*.45/1e6;
    const begin=capture.frequency-usable,end=capture.frequency+usable;
    const matching=Math.max(0,Math.min(end,endMHz)-Math.max(begin,startMHz));
    coverage={startMHz:begin,endMHz:end,ratio:folded?null:Math.min(1,matching/(2*halfMHz))};
  }
  return {...intermediate,bandwidthHz,startMHz,endMHz,folded,fitsReceiver,limits,coverage};
}
