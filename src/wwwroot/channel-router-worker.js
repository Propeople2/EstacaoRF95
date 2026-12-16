import {decodePskVaricode,pskModes} from './psk31.js';
import {decode as decodeAprs} from './aprs.js';
import {createCwStream,readRttyBlock} from './digital.js';
import {createDemodulator,scanModeSIQ,crcModeS} from './signal.js';
import {createRdsMonitor} from './rds.js';
import {channelFrameModes,readChannelFrames} from './channel-frame-reader.js';
import {navigationModes,readNavigationBlock} from './channel-navigation.js';
import {createWwvChannel} from './wwv-clock.js';
import {readAo73Block} from './ao40.js';
import {readSameChannel} from './channel-same.js';
import {readSelcalChannel} from './channel-selcal.js';
import {readSensorChannel,sensorChannelModes} from './channel-sensors.js';
import {readWeakChannel,weakSlotSeconds} from './channel-weak.js';
let weakChannel=null,pendingWeak=Promise.resolve();
let sensorChannel=null,pendingSensor=Promise.resolve();
let selcalChannel=null;
let sameChannel=null;
let ao73=null;
let clockReader=null;
let navigation=null;
let carry=new Int8Array(),previousEnd=null,segmentId=null,seen=[];
let textRun=null,rttyState=null,cwState=null,telegraphDisplay=null;
let broadcast=null;
let frameState=null;
let adsbTail=null;
function adsbBlock(data){
  const {iq,rate,first,end,mode,segment,frequencyHz}=data;
  if(rate<2e6||frequencyHz!==1090000000)throw Error('ADS-B requer I/Q centrado em 1090 MHz e pelo menos 2 MS/s.');
  const contiguous=adsbTail?.end===first&&adsbTail.segment===segment&&adsbTail.rate===rate;
  let tail=contiguous?adsbTail.iq:new Int8Array();
  const missingBefore=adsbTail?Math.max(0,first-adsbTail.end):0;
  const frames=[],span=Math.ceil(rate*.000120),batch=Math.floor(rate*.1);
  for(let pos=0;pos<iq.length/2;pos+=batch){
    const part=iq.subarray(pos*2,(pos+batch)*2);
    const start=first+pos-tail.length/2;
    const window=new Int8Array(tail.length+part.length);
    window.set(tail);window.set(part,tail.length);
    frames.push(...scanModeSIQ({iq:window,rate},(bytes,offset)=>{
      const sample=start+offset;
      const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('').toUpperCase();
      const frame=crcModeS(hex,sample/rate*1000);
      return frame?{...frame,hex,firstSample:sample}:null;
    }));
    tail=window.slice(-(span-1)*2);
  }
  adsbTail={iq:tail,end,segment,rate};
  return {mode,segment,first,end,missingBefore,frames,accepted:frames.length,
    text:frames.map(frame=>frame.icao+(frame.callsign?' · '+frame.callsign:'')).join(' / ')};
}
self.onmessage=({data})=>{
  const {iq,rate,first,end,mode,segment}=data;
  try{
    if(Object.hasOwn(weakSlotSeconds,mode)){
      pendingWeak=pendingWeak.then(async()=>{
        const block=await readWeakChannel(weakChannel,data);
        weakChannel=block.state;self.postMessage(block.result);
      }).catch(error=>{weakChannel=null;self.postMessage({first,end,mode,segment,error:error.message});});
      return;
    }
    if(sensorChannelModes.includes(mode)){
      pendingSensor=pendingSensor.then(async()=>{
        const block=await readSensorChannel(sensorChannel,data);
        sensorChannel=block.state;self.postMessage(block.result);
      }).catch(error=>{sensorChannel=null;self.postMessage({first,end,mode,segment,error:error.message});});
      return;
    }
    if(mode==='SELCAL'){
      const {state,result}=readSelcalChannel(selcalChannel,data);selcalChannel=state;self.postMessage(result);return;
    }
    selcalChannel=null;
    if(mode==='SAME'){
      const {state,result}=readSameChannel(sameChannel,data);sameChannel=state;self.postMessage(result);return;
    }
    sameChannel=null;
    if(mode==='FUNcube-1'){
      const {state,result}=readAo73Block(ao73,data);ao73=state;self.postMessage(result);return;
    }
    ao73=null;
    if(mode==='WWV / WWVH'){
      const missingBefore=clockReader?Math.max(0,first-clockReader.end):0;
      if(clockReader?.end!==first||clockReader.segment!==segment||clockReader.rate!==rate||clockReader.hz!==data.frequencyHz)
        clockReader={read:createWwvChannel(rate,first),segment,rate,hz:data.frequencyHz};
      const frames=clockReader.read(iq);
      clockReader.end=end;
      self.postMessage({first,end,mode,segment,missingBefore,frames,accepted:frames.length,text:frames.map(f=>f.label).join(' · ')});
      return;
    }
    clockReader=null;
    if(navigationModes.includes(mode)){
      const {state,result}=readNavigationBlock(navigation,data);
      navigation=state;self.postMessage(result);return;
    }
    navigation=null;
    if(mode==='RTTY'||mode==='CW'){
      const previous=mode==='CW'?cwState:rttyState;
      const contiguous=previous?.end===first&&previous.segment===segment&&previous.rate===rate;
      let block;
      if(mode==='CW'){
        rttyState=null;
        const read=contiguous?previous.read:createCwStream(rate,data.options);
        block=read(iq);cwState={read,end,segment,rate};
      }else{
        cwState=null;
        block=readRttyBlock(rttyState,data);rttyState=block.state;
      }
      if(!contiguous||end-telegraphDisplay.first>30*rate){
        telegraphDisplay={first,text:'',accepted:0,missingBefore:previous?Math.max(0,first-previous.end):0};
      }
      telegraphDisplay.text+=block.text;telegraphDisplay.accepted+=block.accepted;
      self.postMessage({...telegraphDisplay,end,mode,segment,cumulative:true,options:data.options??{}});
      return;
    }
    cwState=null;rttyState=null;telegraphDisplay=null;
    if(mode==='ADS-B DF17'){self.postMessage(adsbBlock(data));return;}
    adsbTail=null;
    if(channelFrameModes.includes(mode)){
      const {state,result}=readChannelFrames(frameState,data);
      frameState=state;self.postMessage(result);return;
    }
    frameState=null;
    if(mode==='RDS'){
      if(rate<128000)throw Error('RDS requer um canal WFM de pelo menos 128 kS/s.');
      if(!broadcast||broadcast.end!==first||broadcast.segment!==segment||broadcast.rate!==rate){
        const monitor=createRdsMonitor(rate/Math.max(1,Math.floor(rate/320000)));
        const demod=createDemodulator(rate,'WFM',{channelWidth:220000,multiplexSink:monitor.push});
        broadcast={monitor,demod,rate,segment,first,end:first};
      }
      broadcast.demod.process(iq);
      broadcast.end=end;
      const {station,duration}=broadcast.monitor.read();
      self.postMessage({first:broadcast.first,end,mode,segment,cumulative:true,station,
        analysisFirst:Math.max(broadcast.first,end-Math.round(duration*rate)),
        accepted:station?.groupCount??0,text:station?[station.pi,station.service,station.radiotext].filter(Boolean).join(' · '):''});
      return;
    }
    broadcast=null;
    if(['BPSK31','BPSK63','BPSK125'].includes(mode)){
      const options=data.options??{},variant=mode.slice(1),symbol=rate/pskModes[variant];
      if(textRun?.end!==first||textRun?.segment!==segment||textRun?.mode!==mode||textRun?.rate!==rate){
        const missing=textRun?.mode===mode?Math.max(0,first-textRun.end):0;
        textRun={first,end:first,mode,rate,segment,tail:new Int8Array(),last:-Infinity,text:'',spacing:'',started:false,accepted:0,missing};
      }
      if(end-textRun.first>30*rate){textRun.first=first;textRun.text='';textRun.accepted=0;textRun.missing=0;}
      for(let pos=0;pos<iq.length/2;pos+=2*rate){
        const part=iq.subarray(pos*2,(pos+2*rate)*2),tail=textRun.tail;
        const start=first+pos-tail.length/2,joined=new Int8Array(tail.length+part.length);
        joined.set(tail);joined.set(part,tail.length);
        const result=decodePskVaricode({iq:joined,rate},{...options,mode:variant,timed:true});
        for(const character of result.characters??[]){
          const sample=start+character.sample;
          if(sample<=textRun.last+1.25*symbol)continue;
          textRun.last=sample;
          if(character.value.trim()){
            textRun.text+=textRun.spacing+character.value;
            textRun.spacing='';textRun.started=true;
          }else if(textRun.started){
            if(character.value!=='\n'||!textRun.spacing.endsWith('\n'))textRun.spacing+=character.value;
          }
          if(character.value!=='�')textRun.accepted++;
        }
        // Cover a full Varicode word and its separators even at the slowest modulation.
        textRun.tail=joined.slice(-2*Math.ceil(rate*1.2));
      }
      textRun.end=end;
      self.postMessage({first:textRun.first,end,mode,segment,options,cumulative:true,
        missingBefore:textRun.missing,text:textRun.text,accepted:textRun.accepted});
      return;
    }
    textRun=null;
    if(mode==='APRS'){
      if(first!==previousEnd||segment!==segmentId){carry=new Int8Array();seen=[];}
      const base=first-carry.length/2;
      const joined=new Int8Array(carry.length+iq.length);
      joined.set(carry);joined.set(iq,carry.length);
      const frames=decodeAprs({iq:joined,rate}).packets;
      seen=seen.filter(o=>o.sample>=base-rate*.025);
      const packets=[];
      for(const frame of frames){
        const sample=base+Math.round(frame.time*rate);
        const key=JSON.stringify([frame.source,frame.destination,frame.path,frame.information]);
        if(seen.some(o=>o.key===key&&Math.abs(o.sample-sample)<rate*.02))continue;
        seen.push({sample,key});
        packets.push({...frame,time:(sample-base)/rate,firstSample:sample});
      }
      carry=joined.slice(-Math.ceil(rate*3.1)*2);previousEnd=end;segmentId=segment;
      self.postMessage({first,end,mode,analysisFirst:base,packets,accepted:packets.length,
        text:packets.map(p=>p.source+'>'+p.destination+': '+p.information).join('\n')});
      return;
    }
    throw Error('Motor de canal desconhecido.');
  }catch(error){self.postMessage({first,end,error:error.message});}
};
