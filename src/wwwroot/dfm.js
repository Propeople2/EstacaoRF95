// Graw DFM wire format: 2,500 chips/s, Manchester, a 16-bit sync and
// three independently interleaved extended Hamming (8,4) blocks.
export const dfmAudioRate=50_000;
const chip=20,frameChips=560,syncSize=32,sync=0x9a995a55;
const parityMasks=[7,11,13,14];
const nibbleWords=Array.from({length:16},(_,nibble)=>{
  let code=nibble<<4;
  parityMasks.forEach((mask,index)=>{
    const bits=nibble&mask;
    code|=(bits.toString(2).replaceAll('0','').length%2)<<(3-index);
  });
  return code;
});
const decodedWords=Array(256).fill(null);
for(const [value,code] of nibbleWords.entries()){
  decodedWords[code]={value,corrected:0};
  for(let bit=0;bit<8;bit++)decodedWords[code^(1<<bit)]={value,corrected:1};
}

function block(bits,start,nibbles){
  const values=[];
  let corrected=0;
  for(let nibble=0;nibble<nibbles;nibble++){
    let code=0;
    for(let plane=0;plane<8;plane++){
      const at=2*(start+plane*nibbles+nibble);
      if(bits[at]===bits[at+1])return null;
      code=(code<<1)|bits[at+1];
    }
    const word=decodedWords[code];
    if(!word)return null;
    values.push(word.value);corrected+=word.corrected;
  }
  return {values,corrected};
}
const join=(values,start,length)=>values.slice(start,start+length).reduce((word,value)=>word*16+value,0);
const contains=(value,low,high)=>value>=low&&value<=high;
const dfmConfigMaxAge=5*dfmAudioRate;
const dfmIdentityWindow=20*dfmAudioRate;
// Channel A also appears on later sondes. Use the legacy profile only
// for the serial range supported by its resistor layout.
const dfmProfile=(channel,serial)=>channel===10&&serial<1000000?'DFM-09':channel===11?'DFM-17':null;
const serialFromParts=parts=>parts.find(part=>part.half===0).word*65536+parts.find(part=>part.half===1).word;
function sensorData(bank,serial,channel,sample,notBefore=0){
  if(!serial)return null;
  const profile=dfmProfile(channel,serial);
  if(!profile)return null;
  const current=key=>{
    const item=bank.get(key);
    return item&&item.sample>=notBefore&&sample-item.sample<=dfmConfigMaxAge?item:null;
  };
  const voltage=current(5),board=current(6);
  const battery=(voltage?.raw>>>4&65535)/1000;
  const boardTemperature=((board?.raw>>>4&65535)<<16>>16)/100;
  const sources=[0,3,4].map(current);
  let temperature=null,thermistorOhms=null;
  if(sources.every(Boolean)){
    const [sensor,zero,reference]=sources.map(({raw})=>(raw&0xfffff)/2**(raw>>>20));
    const resistance=(sensor-zero)*(profile==='DFM-17'?332000:220000)/reference;
    if(reference>0&&zero>0&&resistance>0){
      // Common EPCOS NTC approximation used by the open Graw decoder.
      const x=Math.log(resistance);
      const measured=1/(.00109698417+x*(.000239564629+x*(.00000248821437+x*.0000000584354921)))-273.15;
      if(contains(measured,-100,70)){temperature=measured;thermistorOhms=resistance;}
    }
  }
  const validBattery=voltage&&contains(battery,.1,8),validBoard=board&&contains(boardTemperature,-80,110);
  if(temperature===null&&!validBattery&&!validBoard)return null;
  return {profile,temperature,thermistorOhms,method:temperature===null?null:'EPCOS NTC approximate',
    battery:validBattery?battery:null,boardTemperature:validBoard?boardTemperature:null,
    sourceAudioSamples:{...(temperature!==null?{thermistor:sources.map(item=>item.sample)}:{}),
      ...(validBattery?{battery:voltage.sample}:{}),...(validBoard?{boardTemperature:board.sample}:{})}};
}
// U.S. Standard Atmosphere 1976, lower-atmosphere layers. Input is meters above MSL.
export function dfmStandardPressure(altitude,reference){
  if(reference!=='MSL'||!Number.isFinite(altitude)||altitude< -600||altitude>60000)return null;
  const earthRadius=6356766;
  const height=earthRadius*altitude/(earthRadius+altitude);
  const boundaries=[0,11000,20000,32000,47000,51000,71000];
  const lapseRates=[-.0065,0,.001,.0028,0,-.0028];
  const gravityOverGas=9.80665*28.9644/8314.32;
  let temperature=288.15,pressure=1013.25;
  for(const [layer,lapse] of lapseRates.entries()){
    const rise=Math.min(height,boundaries[layer+1])-boundaries[layer];
    const nextTemperature=temperature+lapse*rise;
    pressure*=lapse===0?Math.exp(-gravityOverGas*rise/temperature):
      (nextTemperature/temperature)**(-gravityOverGas/lapse);
    if(height<=boundaries[layer+1])break;
    temperature=nextTemperature;
  }
  return pressure;
}

function readNavigation(packets){
  const header=packets.get(0),time=packets.get(8);
  if(!header||!time)return null;
  const mode=join(header,4,2);
  if(![2,3,4].includes(mode))return null;
  const [a,b,c]=mode===2?[2,3,4]:[1,2,3];
  if(![a,b,c].every(key=>packets.has(key))||(mode===2&&!packets.has(1)))return null;
  const lat=packets.get(a),lon=packets.get(b),alt=packets.get(c);
  const latitude=(join(lat,0,8)|0)/1e7,longitude=(join(lon,0,8)|0)/1e7,altitude=(join(alt,0,8)|0)/100;
  const milliseconds=mode===2?join(packets.get(1),8,4):join(header,0,4);
  const clock=join(time,0,8);
  const year=clock>>>20,month=clock>>>16&15,day=clock>>>11&31,hour=clock>>>6&31,minute=clock&63;
  if(!contains(latitude,-90,90)||!contains(longitude,-180,180)||!contains(altitude,-1000,60000)||
      !contains(year,2000,2100)||!contains(month,1,12)||!contains(day,1,31)||hour>23||minute>59||milliseconds>=60000)return null;
  const date=new Date(Date.UTC(year,month-1,day,hour,minute,0,milliseconds));
  if(date.getUTCMonth()!==month-1||date.getUTCDate()!==day)return null;
  const signed16=n=>(n<<16)>>16;
  const speed=signed16(join(mode===2?lat:header,8,4))/100;
  const course=join(mode===2?lon:lat,8,4)/100;
  const rise=signed16(join(mode===2?alt:lon,8,4))/100;
  const altitudeReference=mode===2?'GPS-ellipsoid':'MSL';
  return {mode,utc:date.toISOString(),frame:join(header,6,2),latitude,longitude,altitude,altitudeReference,
    standardAtmospherePressureHpa:dfmStandardPressure(altitude,altitudeReference),
    speed:contains(speed,0,350)?speed:null,course:contains(course,0,360)?course:null,
    rise:contains(rise,-250,250)?rise:null,satellites:join(time,8,2)};
}

function integrate(frames){
  const fixes=[],identities=[],sensorBank=new Map();
  let packets=new Map(),lastSample=null,cycleStart=null,serialParts=[],serialChannel=null,identity=null,pendingFixes=[];
  for(const frame of frames){
    if(lastSample!==null&&frame.sample-lastSample>frameChips*chip*1.4){
      packets.clear();sensorBank.clear();serialParts=[];serialChannel=null;identity=null;pendingFixes=[];
    }
    lastSample=frame.sample;
    const config=frame.config?.values;
    if(!config)sensorBank.clear();
    else if(config[0]<=8){
      if(frame.config.corrected)sensorBank.delete(config[0]);
      else sensorBank.set(config[0],{raw:join(config,1,6),sample:frame.sample});
    }
    if(config&&!frame.config.corrected&&[10,11,12,13].includes(config[0])&&config[1]===12&&config[6]<2){
      const [channel,,,,,,half]=config;
      const word=join(config,2,4);
      const previous=serialParts.find(part=>part.half===half);
      const confirmedPart=identity?.fragments.find(part=>part.half===half);
      if((serialChannel!==null&&serialChannel!==channel)||(previous&&previous.word!==word)||
        (confirmedPart&&confirmedPart.word!==word)){
        serialParts=[];identity=null;sensorBank.clear();pendingFixes=[];
      }
      serialChannel=channel;
      serialParts=serialParts.filter(part=>frame.sample-part.sample<=dfmIdentityWindow);
      if(serialParts.at(-1)?.half===half)serialParts.pop();
      serialParts.push({half,word,sample:frame.sample});
      if(serialParts.length===3){
        // Three alternating uncorrected fragments reconstruct the same number
        // from both adjacent pairs. Duplicates of a single half do not confirm.
        const serial=serialFromParts(serialParts);
        if(serial&&!identity){
          identity={serial,channel,profile:dfmProfile(channel,serial),fragments:[...serialParts]};
          identities.push(identity);
          // In a file, a later confirmation can annotate fixes already seen
          // between the second and third fragments of that continuous run.
          for(const pending of pendingFixes){
            if(pending.serial===serial&&pending.fix.firstSample>=serialParts[1].sample){
              Object.assign(pending.fix,{serial,sensors:pending.sensors,identityConfirmedAt:frame.sample});
            }
          }
          pendingFixes=[];
        }
        serialParts.shift();
      }
    }
    for(const packet of frame.navigation){
      if(!packet){packets.clear();continue;}
      const {values}=packet,id=values[12];
      if(id===0){packets.clear();cycleStart=frame.sample;}
      if(id===8||id===packets.size){
        packets.set(id,values);
        if(id!==8)continue;
        const fix=readNavigation(packets);
        const serial=identity?.serial??null;
        if(fix){
          const positioned={...fix,serial,firstSample:cycleStart,lastSample:frame.sample,
            sensors:sensorData(sensorBank,serial,serialChannel,frame.sample)};
          fixes.push(positioned);
          if(!identity&&serialParts.length===2&&cycleStart>=serialParts[1].sample&&
            frame.sample-serialParts[0].sample<=dfmIdentityWindow){
            const candidate=serialFromParts(serialParts);
            if(candidate)pendingFixes.push({serial:candidate,fix:positioned,
              sensors:sensorData(sensorBank,candidate,serialChannel,frame.sample,serialParts[0].sample)});
          }
        }
        packets.clear();
      }
    }
  }
  return {fixes,identities};
}

export function decodeDfmAudio(samples){
  if(samples.length<frameChips*chip)throw Error('Selecione ao menos 224 ms de áudio de discriminador DFM.');
  const frames=[];
  let rejected=0,truncated=0,corrected=0,unverified=0;
  const stride=dfmAudioRate;
  for(let start=0;start<samples.length;start+=stride){
    const end=Math.min(samples.length,start+stride+syncSize*chip),levels=[];
    for(let i=start;i<end;i+=29)levels.push(samples[i]);
    levels.sort((a,b)=>a-b);
    const lo=levels[Math.floor(levels.length*.1)],hi=levels[Math.floor(levels.length*.9)];
    if(!(hi-lo>.001))continue;
    const center=(hi+lo)/2;
    const average=i=>(samples[i-2]+samples[i]+samples[i+2])/3;
    const hits=[];
    for(let phase=2;phase<22;phase++){
      let word=0;
      for(let i=start+phase;i+2<end;i+=chip){
        word=((word<<1)|Number(average(i)>center))>>>0;
        if(i<start+phase+(syncSize-1)*chip)continue;
        if(word!==sync&&word!==(~sync>>>0))continue;
        const sample=i-(syncSize-1)*chip;
        if(sample>=start+stride)continue;
        let margin=0;
        for(let j=0;j<syncSize;j++)margin+=Math.abs(average(sample+j*chip)-center);
        hits.push({sample,inverted:word!==sync,margin});
      }
    }
    hits.sort((a,b)=>a.sample-b.sample);
    for(let at=0;at<hits.length;){
      const first=hits[at++];let best=first;
      while(at<hits.length&&hits[at].sample-first.sample<chip){
        if(hits[at].margin>best.margin)best=hits[at];
        at++;
      }
      if(best.sample+(frameChips-1)*chip+2>=samples.length){truncated++;continue;}
      const bits=Array.from({length:frameChips},(_,i)=>
        Number((average(best.sample+i*chip)>center)!==best.inverted));
      const config=block(bits,16,7),navigation=[block(bits,72,13),block(bits,176,13)];
      if(!navigation[0]&&!navigation[1]){rejected++;continue;}
      for(const data of [config,...navigation]){
        if(data)corrected+=data.corrected;else unverified++;
      }
      frames.push({sample:best.sample,inverted:best.inverted,config,navigation});
    }
  }
  const configurationWords=frames.flatMap(({config,sample})=>config?[{
    audioSample:sample,channel:config.values[0],raw:join(config.values,1,6),correctedSymbols:config.corrected
  }]:[]);
  return {frames:frames.length,rejected,truncated,corrected,unverified,configurationWords,...integrate(frames)};
}
