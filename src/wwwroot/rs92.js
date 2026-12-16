import {rs41Crc16} from './rs41.js';
import {readRs92Observations} from './rs92-navigation.js';
import {repairColumn} from './rs-column.js';

export const rs92AudioRate=48000;
const header=Uint8Array.of(42,42,42,42,42,16),frameLength=240,chipSamples=10;
const sync='101001100110011010011010011001100110100110101010100110101001';
const syncTail=Number.parseInt(sync.slice(-32),2);
const syncOffset=60*chipSamples;
const timingTolerance=48; // 1,000 ppm across one nominal 48 ksps frame.
const configBlock={type:0x65,start:8,length:32};
const ptuBlock={type:0x69,start:44,length:24};
const gpsBlock={type:0x67,start:72,length:122};
const blocks=[configBlock,ptuBlock,gpsBlock];
const parityLength=24,parityStart=frameLength-parityLength;
// Powers 0..23 hold parity and the next 210 hold the payload. Omit the
// shortened leading zero coefficients and reverse for Horner order.
const symbolOffsets=Uint8Array.from({length:frameLength-header.length},(_,index)=>
  index<parityLength?parityStart+index:header.length+index-parityLength).reverse();
const weekMilliseconds=604800000;
const ptuGroups={temperature:30,humidity1:40,humidity2:50,pressureHpa:10};

function protectedBlock(frame,view,erasures,{type,start,length}){
  if(erasures?.subarray(start-2,start+length+2).some(Boolean))return null;
  if(frame[start-2]!==type||frame[start-1]!==length/2)return null;
  const content=frame.subarray(start,start+length);
  return rs41Crc16(content)===view.getUint16(start+length,true)?content:null;
}
function repairFrame(frame,erasures,validated){
  const original=symbolOffsets.map(index=>frame[index]);
  const missing=[];
  symbolOffsets.forEach((index,position)=>{if(erasures?.[index])missing.push(symbolOffsets.length-1-position);});
  const strategies=missing.length&&missing.length<=parityLength?[[],missing]:[[]];
  for(const absent of strategies){
    const word=original.slice();
    try{repairColumn(word,1,0,parityLength,'RS92: quadro além do alcance da correção.',undefined,absent);}
    catch{continue;}
    const corrected=frame.slice();
    let count=0;
    word.forEach((value,position)=>{if(value!==original[position])count++;corrected[symbolOffsets[position]]=value;});
    const view=new DataView(corrected.buffer);
    const checked=blocks.map(block=>protectedBlock(corrected,view,null,block));
    if(!checked[0]||!checked.some((content,index)=>content&&!validated[index]))continue;
    if(validated.some((content,index)=>content&&(!checked[index]||content.some((byte,i)=>byte!==checked[index][i]))))continue;
    return {frame:corrected,correctedBytes:count};
  }
  return null;
}
function coefficients(bank){
  const calibration=new Uint8Array(512);
  for(const [index,bytes] of bank)calibration.set(bytes,index*16);
  const view=new DataView(calibration.buffer),values=new Map();
  for(let offset=64;offset<64+66*5;offset+=5){
    const fragments=[...new Set([offset>>4,(offset+4)>>4])];
    if(!fragments.every(index=>bank.has(index)))continue;
    const key=calibration[offset],value=view.getFloat32(offset+1,true);
    if(values.has(key)||!Number.isFinite(value))return null;
    values.set(key,{value,offset,fragments});
  }
  return Object.fromEntries(Object.entries(ptuGroups).map(([name,key])=>{
    const terms=Array.from({length:6},(_,index)=>values.get(key+index));
    const normalization=values.get(key+7);
    if(!normalization)return [name,null];
    // The RS92-SGP humidity table can encode a cubic without zero terms.
    // Its four terms and normalization must appear in consecutive records.
    if(name.startsWith('humidity')&&!terms[4]&&!terms[5]&&
      terms.slice(0,4).every((term,index)=>term?.offset===normalization.offset-5*(4-index)))
      terms.length=4;
    if(terms.includes(undefined))return [name,null];
    const fragments=[...new Set([...terms,normalization].flatMap(term=>term.fragments))].sort((a,b)=>a-b);
    return [name,{terms:terms.map(term=>term.value),normalization:normalization.value,fragments}];
  }));
}
function recoverPtu(channels,calibration){
  if(!channels||!calibration||!Object.values(calibration).some(Boolean))return null;
  const [temp,hum1,hum2,ref1,,pressure,ref3,ref4]=channels;
  function convert(raw,reference,group){
    if(!group)return null;
    const scale=ref1-reference;
    if(scale===0)return null;
    const transformed=1/(group.normalization-(ref1-raw)/scale);
    if(!Number.isFinite(transformed))return null;
    let value=0;
    for(let i=group.terms.length-1;i>=0;i--)value=value*transformed+group.terms[i];
    return Number.isFinite(value)?value:null;
  }
  const temperature=convert(temp,ref4,calibration.temperature);
  const humidity1=convert(hum1,ref3,calibration.humidity1),humidity2=convert(hum2,ref3,calibration.humidity2);
  const humidity=humidity1===null||humidity2===null?null:Math.min(100,Math.max(0,humidity1,humidity2));
  const pressureHpa=convert(pressure,ref4,calibration.pressureHpa);
  return {temperature:temperature!==null&&temperature>=-120&&temperature<=80?temperature:null,humidity,
    pressureHpa:pressureHpa!==null&&pressureHpa>=.05&&pressureHpa<=1200?pressureHpa:null,
    method:'RS92-SGP · coeficientes do quadro · sem correções de referência'};
}

function completePtuFromSequence(frames,start,calibration,confirmations){
  if(!calibration)return;
  for(let i=start;i<frames.length;i++){
    const frame=frames[i],candidate=recoverPtu(frame.channels,calibration);
    if(!candidate)continue;
    const missing=[
      ['temperature',['temperature']],
      ['humidity',['humidity1','humidity2']],
      ['pressureHpa',['pressureHpa']]
    ];
    for(const [field,groups] of missing){
      if(frame.ptu?.[field]!=null||candidate[field]==null)continue;
      const fragments=[...new Set(groups.flatMap(name=>calibration[name].fragments))].sort((a,b)=>a-b);
      const sources=fragments.map(index=>({index,...confirmations.get(index)}));
      if(!sources.some(source=>source.row>i))continue;
      frame.retrospectivePtu??={};
      frame.retrospectivePtu[field]={value:candidate[field],sources};
    }
  }
}

function decodeFrames(input,{truncated=0,format}){
  const frames=[];
  let rejected=0,badPtu=0,badGps=0,conflicts=0,current=null,bank=new Map(),calibration=null;
  const disputed=new Set();
  let calibrationConflict=false,declaredFrequencyHz=null,start=0,previousNumber=null,confirmations=new Map();
  for(const item of input){
    let {frame,erasures}=item;
    const {sample,byteOffset,timing}=item;
    let view=new DataView(frame.buffer,frame.byteOffset,frame.byteLength),fecCorrectedBytes=null;
    const validated=blocks.map(block=>protectedBlock(frame,view,erasures,block));
    if(validated.some(block=>!block)&&header.every((value,i)=>value===frame[i])){
      const repair=repairFrame(frame,erasures,validated);
      if(repair){
        frame=repair.frame;erasures=null;fecCorrectedBytes=repair.correctedBytes;
        view=new DataView(frame.buffer);
      }
    }
    const config=protectedBlock(frame,view,erasures,configBlock);
    if(!config||!header.every((value,i)=>value===frame[i])){rejected++;continue;}
    const serial=String.fromCharCode(...frame.subarray(12,20)).trim();
    if(!/^[A-Z0-9-]{4,8}$/i.test(serial)){rejected++;continue;}
    const frameNumber=view.getUint16(8,true);
    const distance=previousNumber===null?0:(frameNumber-previousNumber+65536)%65536;
    if(current!==serial||distance>32767){
      completePtuFromSequence(frames,start,calibration,confirmations);
      current=serial;bank=new Map();calibration=null;calibrationConflict=false;declaredFrequencyHz=null;
      start=frames.length;confirmations=new Map();disputed.clear();
    }
    previousNumber=frameNumber;
    const index=frame[23],fragment=frame.slice(24,40),previous=bank.get(index);
    if(index<32){
      if(previous&&previous.some((byte,i)=>byte!==fragment[i])){
        if(!calibrationConflict)conflicts++;
        // Disqualify only values that relied on the disputed fragment in this sequence.
        if(!disputed.has(index)){
          disputed.add(index);
          for(let j=start;j<frames.length;j++){
            const row=frames[j];
            let affected=false;
            if(index===0&&row.declaredFrequencyHz!=null){
              row.declaredFrequencyHz=null;affected=true;
            }
            for(const [group,indices] of Object.entries(row.calibrationCoverage)){
              if(!indices?.includes(index))continue;
              row.calibrationCoverage[group]=null;
              if(row.ptu)row.ptu[group.startsWith('humidity')?'humidity':group]=null;
              affected=true;
            }
            if(affected){
              row.calibrationState='conflict';
              (row.disputedFragments??=[]).push(index);
            }
          }
        }
        calibrationConflict=true;calibration=null;declaredFrequencyHz=null;
      }else if(!previous){
        bank.set(index,fragment);
        confirmations.set(index,{row:frames.length,frame:frameNumber,sample,byteOffset});
        if(!calibrationConflict)calibration=coefficients(bank);
        if(index===0&&!calibrationConflict){
          const frequency=400000000+10000*view.getUint16(26,true);
          if(frequency<=406000000)declaredFrequencyHz=frequency;
        }
      }
    }
    const originalPtu=protectedBlock(frame,view,erasures,ptuBlock);
    const ptu=originalPtu??item.reread?.(frame.subarray(8,40))??null;
    const gps=protectedBlock(frame,view,erasures,gpsBlock);
    if(!ptu)badPtu++;
    if(!gps)badGps++;
    const channels=ptu?Array.from({length:8},(_,i)=>ptu[3*i]+256*ptu[3*i+1]+65536*ptu[3*i+2]):null;
    const tow=gps?view.getUint32(72,true):null;
    const {observations:gpsObservations,ambiguousSlots:gpsAmbiguousSlots}=gps?readRs92Observations(frame,view):
      {observations:[],ambiguousSlots:[]};
    const coverage=Object.fromEntries(Object.keys(ptuGroups).map(key=>[key,calibration?.[key]?.fragments??null]));
    const available=Object.values(coverage).filter(Boolean).length;
    frames.push({serial,frame:frameNumber,sample,byteOffset,declaredFrequencyHz,fecCorrectedBytes,
      ...(timing?{timing}:{}),...(!originalPtu&&ptu?{ptuReread:true}:{}),
      calibrationIndex:index<32?index:null,calibrationFragments:bank.size,
      calibrationState:calibrationConflict?'conflict':available===4?(bank.size===32?'ready':'ptu-ready'):
        available?'partial-ptu':bank.size===32?'unsupported-table':'incomplete',
      calibrationCoverage:coverage,
      gpsTimeOfWeekMs:tow!==null&&tow<weekMilliseconds?tow:null,gpsObservations,gpsAmbiguousSlots,
      utc:null,channels,ptu:recoverPtu(channels,calibration)});
  }
  completePtuFromSequence(frames,start,calibration,confirmations);
  return {frames,rejected,badPtu,badGps,truncated,conflicts,format};
}

export function readRs92Bytes(bytes){
  if(bytes.length<frameLength)throw Error('O arquivo RS92 precisa conter pelo menos um quadro de 240 bytes.');
  const input=[];
  for(let offset=0;offset+frameLength<=bytes.length;offset+=frameLength)
    input.push({frame:bytes.subarray(offset,offset+frameLength),byteOffset:offset});
  return decodeFrames(input,{format:'bytes',truncated:Number(bytes.length%frameLength!==0)});
}

function sliceUart(average,sample,inverted,minimum,period,shift,end=frameLength){
  const frame=new Uint8Array(frameLength),erasures=new Uint8Array(frameLength);
  frame.set(header);
  for(let byte=6;byte<end;byte++){
    for(let bit=0;bit<10;bit++){
      const chip=sample+(20*byte+2*bit)*period+shift;
      // Manchester differential reading rejects a baseline shift between preamble and payload.
      const difference=average(Math.round(chip+period))-average(Math.round(chip));
      const value=Number((difference>0)!==inverted);
      if(Math.abs(difference)<minimum||(bit===0&&value!==0)||(bit===9&&value!==1))erasures[byte]=1;
      if(bit>=1&&bit<=8)frame[byte]|=value<<(bit-1);
    }
  }
  return {frame,erasures,sample};
}

function validatedBlocks({frame,erasures}){
  const view=new DataView(frame.buffer,frame.byteOffset,frame.byteLength);
  return blocks.map(block=>protectedBlock(frame,view,erasures,block));
}
function agreesWithBlocks(expected,received){
  return expected.every((block,index)=>!block||received[index]&&block.every((byte,i)=>received[index][i]===byte));
}

// Require CRC agreement on complete PTU blocks across integration widths.
// A doubtful UART byte must also be present intact at a nearby phase.
// No byte search, CRC fitting, or mixing between frames.
function rereadPtu(samples,hit,config){
  const candidates=[],support=Array.from({length:28},()=>new Set());
  for(const half of [1,2,3,4,5]){
    const mean=i=>{
      let total=0;
      for(let k=i-half;k<i+half;k++)total+=samples[k];
      return total/(2*half);
    };
    for(let shift=-3;shift<=3;shift++){
      const row=sliceUart(mean,hit.sample,hit.inverted,hit.minimum,chipSamples,shift,70);
      const [identity]=validatedBlocks(row);
      if(!identity||!identity.every((v,i)=>v===config[i]))continue;
      for(let i=42;i<70;i++)if(!row.erasures[i])support[i-42].add(row.frame[i]);
      const bytes=protectedBlock(row.frame,new DataView(row.frame.buffer),null,ptuBlock);
      if(!bytes)continue;
      if(candidates.length&&!bytes.every((v,i)=>v===candidates[0].bytes[i]))return null;
      candidates.push({half,bytes,wire:row.frame.slice(42,70)});
    }
  }
  if(new Set(candidates.map(c=>c.half)).size<2)return null;
  return candidates[0].wire.every((v,i)=>support[i].has(v))?candidates[0].bytes:null;
}

function bestRs92Timing(average,hit,minimum,period,limit){
  let best=sliceUart(average,hit.sample,hit.inverted,minimum,chipSamples,0);
  let checked=validatedBlocks(best);
  // Small eye offsets and the rate measured between adjacent preambles can
  // recover a cleaner read. Require additional CRC evidence to change timing.
  for(const clock of new Set([chipSamples,period])){
    for(const shift of [0,-1,1,-2,2,-3,3]){
      if(clock===chipSamples&&shift===0||
        hit.sample+(frameLength*20-1)*clock+shift+2>=limit)continue;
      if(checked.every(Boolean))break;
      const candidate=sliceUart(average,hit.sample,hit.inverted,minimum,clock,shift);
      const measures=validatedBlocks(candidate);
      if(!agreesWithBlocks(checked,measures)||!measures.some((block,index)=>block&&!checked[index]))continue;
      best={...candidate,timing:{chipSamples:clock,offsetSamples:shift}};
      checked=measures;
    }
  }
  return best;
}

export function readRs92Audio(samples){
  const frameSamples=frameLength*20*chipSamples;
  if(samples.length<frameSamples)throw Error('Selecione ao menos um segundo de áudio de discriminador RS92.');
  const detections=[];
  const average=i=>(samples[i-1]+samples[i]+samples[i+1])/3;
  let truncated=0,last=-frameSamples;
  for(let start=0;start<samples.length;start+=rs92AudioRate){
    const end=Math.min(samples.length,start+rs92AudioRate+syncOffset+sync.length*chipSamples);
    const levels=[];
    for(let i=start;i<end;i+=37)levels.push(samples[i]);
    levels.sort((a,b)=>a-b);
    const lo=levels[Math.floor(levels.length*.1)],hi=levels[Math.floor(levels.length*.9)];
    if(!(hi-lo>.001))continue;
    const threshold=(lo+hi)/2,hits=[];
    for(let phase=1;phase<=chipSamples;phase++){
      let word=0;
      for(let i=start+phase;i+1<end;i+=chipSamples){
        word=((word<<1)|Number(average(i)>threshold))>>>0;
        const sample=i-(sync.length-1)*chipSamples-syncOffset;
        if(sample<start||sample>=start+rs92AudioRate||sample<last+frameSamples-timingTolerance)continue;
        if(word!==syncTail&&word!==(~syncTail>>>0))continue;
        const inverted=word!==syncTail;
        let errors=0,margin=0;
        for(let j=0;j<sync.length;j++){
          const value=average(sample+syncOffset+j*chipSamples)-threshold;
          margin+=Math.abs(value);
          errors+=Number(Number((value>0)!==inverted)!==Number(sync[j]));
        }
        if(errors<=2)hits.push({sample,inverted,margin});
      }
    }
    hits.sort((a,b)=>a.sample-b.sample);
    for(let at=0;at<hits.length;){
      const first=hits[at++];let hit=first;
      while(at<hits.length&&hits[at].sample-first.sample<chipSamples){
        if(hits[at].margin>hit.margin)hit=hits[at];
        at++;
      }
      if(hit.sample<last+frameSamples-timingTolerance)continue;
      if(hit.sample+frameSamples-chipSamples+1>=samples.length){truncated++;continue;}
      detections.push({...hit,minimum:(hi-lo)*.05});
      last=hit.sample;
    }
  }
  const input=detections.map((hit,index)=>{
    const intervals=[hit.sample-(detections[index-1]?.sample??NaN),(detections[index+1]?.sample??NaN)-hit.sample]
      .filter(distance=>Math.abs(distance-frameSamples)<=timingTolerance);
    const period=intervals.length?intervals.reduce((total,distance)=>total+distance,0)/(intervals.length*frameLength*20):chipSamples;
    const row=bestRs92Timing(average,hit,hit.minimum,period,samples.length);
    row.reread=config=>rereadPtu(samples,hit,config);
    return row;
  });
  return decodeFrames(input,{format:'wav',truncated});
}
