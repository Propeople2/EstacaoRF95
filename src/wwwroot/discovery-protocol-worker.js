import {inspectModeSIq} from './mode-s.js';
import {bleChannels,scanBleAdvertising} from './ble-advertising.js';
import {ieee154Center,ieee154RateMinimum,scanIeee154} from './ieee154.js';

function inspectWindow({buffer,rate,center,firstSample}){
  const iq=new Int8Array(buffer),pairs=iq.length/2;
  const input={iq,rate,center},trials=[],validations=[];
  const covers=(frequency,width)=>Math.abs(frequency-center)+width<=rate*.45;
  const fits=(start,end)=>Number.isInteger(start)&&Number.isInteger(end)&&start>=0&&end>start&&end<=pairs;
  const record=(protocol,channel,frequencyHz,integrity,read)=>{
    try{
      const {frames,rejected}=read();
      const ranges=frames.filter(({start,end})=>fits(start,end)).map(({start,end})=>
        ({firstSample:firstSample+start,endSampleExclusive:firstSample+end}));
      trials.push({protocol,channel,frequencyHz,status:'checked',accepted:ranges.length,rejected});
      if(ranges.length)validations.push({protocol,channel,frequencyHz,integrity,scope:'janela',
        firstSample:ranges[0].firstSample,sampleCount:pairs,frames:ranges.length,ranges});
    }catch(error){
      trials.push({protocol,channel,frequencyHz,status:'error',message:error.message});
    }
  };
  if(rate>=2e6&&Math.abs(1090000000-center)+1e6<=rate*.5&&pairs>=Math.ceil(64*rate/1e6)){
    record('Mode S',null,1090000000,'CRC completo',()=>{
      const result=inspectModeSIq(iq,rate);
      return {rejected:result.rejected,frames:result.frames.filter(frame=>frame.parity==='CRC completo').map(frame=>
        ({start:frame.position,end:frame.position+Math.ceil((8+frame.hex.length*4)*rate/1e6)}))};
    });
  }
  for(const channel of [37,38,39]){
    const hz=bleChannels[channel];
    if(rate<2e6||pairs<Math.ceil(120*rate/1e6)||!covers(hz,.8e6))continue;
    record('BLE LE 1M',channel,hz,'CRC-24',()=>{
      const result=scanBleAdvertising(input,channel);
      return {rejected:result.invalidCrc,frames:result.rows.map(frame=>({start:frame.first,end:frame.end}))};
    });
  }
  for(let channel=11;channel<=26;channel++){
    const hz=ieee154Center(channel);
    if(rate<ieee154RateMinimum||pairs<Math.ceil(200*rate/1e6)||!covers(hz,1.6e6))continue;
    record('IEEE 802.15.4',channel,hz,'FCS',()=>{
      const result=scanIeee154(input,channel);
      return {rejected:result.invalidFcs,frames:result.frames.map(frame=>({start:frame.first,end:frame.end}))};
    });
  }
  return {trials,validations};
}

self.onmessage=({data})=>{
  try{self.postMessage({result:inspectWindow(data)});}
  catch(error){self.postMessage({error:error.message});}
};
