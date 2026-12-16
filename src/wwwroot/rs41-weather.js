import {rs41Crc16} from './rs41.js';

function addCalibration(bank,{index,bytes}){
  const previous=bank.fragments.get(index);
  if(previous&&!previous.every((byte,position)=>byte===bytes[position]))bank.conflicts.add(index);
  if(!previous)bank.fragments.set(index,bytes);
}

function readCalibration(bank){
  const complete=bank.fragments.size===50;
  const bytes=new Uint8Array(800);
  for(const [index,fragment] of bank.fragments)bytes.set(fragment,index*16);
  const view=new DataView(bytes.buffer);
  const valid=complete&&!bank.conflicts.size?rs41Crc16(bytes.subarray(2))===view.getUint16(0,true):null;
  const required=(indexes)=>valid!==false&&indexes.every(index=>bank.fragments.has(index)&&!bank.conflicts.has(index));
  const series=(start,count)=>Array.from({length:count},(_,i)=>view.getFloat32(start+4*i,true));
  const refs=required([3,4])?series(61,2):null;
  const ambient=refs&&required([5,6])?series(77,6):null;
  const probe=refs&&required([18,19])?series(293,6):null;
  const model=required([33,34])?String.fromCharCode(...bytes.subarray(536,546)).match(/^RS41-[A-Z]+/)?.[0]??null:null;
  const humidity=required([4,7,8,9,10,11,12,13,14,15,16,17,18,42,43,44,45,46])?{
    capacitors:series(69,2),scale:series(117,2),matrix:series(125,42),pressure:series(678,3),thermal:series(698,12)
  }:null;
  let pressure=null;
  if(required([33,37,38,39,40,41,42])&&bytes[543]===0x50){
    const order=[0,4,8,12,16,20,24,1,5,9,13,2,6,10,14,3,7,11];
    pressure=new Array(25).fill(0);
    series(606,order.length).forEach((value,index)=>{pressure[order[index]]=value;});
  }
  return {id:bank.id,fragments:bank.fragments.size,conflicts:[...bank.conflicts].sort((a,b)=>a-b),
    checksum:valid,refs,ambient,probe,humidity,pressure,model};
}

function calibratedTemperature([measurement,referenceA,referenceB],refs,parameters){
  if(!refs||!parameters||!measurement||!referenceA||!referenceB||referenceA===referenceB)return null;
  const [low,high]=refs,[p0,p1,p2,scale,offset,span]=parameters;
  if(!(low>0&&high>low&&scale>0))return null;
  const resistance=scale*(low+(high-low)*(measurement-referenceA)/(referenceB-referenceA));
  const value=(p0+p1*resistance+p2*resistance*resistance+offset)*(1+span);
  return resistance>0&&Number.isFinite(value)&&value>=-120&&value<=100?value:null;
}

function polynomial(coefficients,x){
  return coefficients.reduceRight((value,coefficient)=>value*x+coefficient,0);
}

function measuredPressure(oscillator,probe,coefficients){
  if(oscillator.length!==12||!coefficients||!Number.isFinite(probe))return null;
  const [measured,low,high]=oscillator.slice(9);
  if(!measured||!low||!high||measured===low||low===high)return null;
  const ratio=coefficients[24]*(high-low)/(measured-low);
  if(!Number.isFinite(ratio)||ratio===0)return null;
  const series=Array.from({length:6},(_,i)=>polynomial(coefficients.slice(i*4,i*4+4),probe));
  const value=polynomial(series,ratio);
  return Number.isFinite(value)&&value>=.05&&value<=1200?value:null;
}

function estimatePressure(altitude){
  if(!Number.isFinite(altitude))return null;
  const height=6356766*altitude/(6356766+altitude),g=9.80665/287.05287;
  const layers=[[0,288.15,1013.25,-.0065],[11000,216.65,226.3206,0],[20000,216.65,54.74889,.001],
    [32000,228.65,8.680187,.0028],[47000,270.65,1.109063,0],[51000,270.65,.6693887,-.0028],
    [71000,214.65,.0395642,-.002]];
  const [base,temperature,pressure,gradient]=layers.findLast(([lower])=>height>=lower)??layers[0];
  const delta=height-base;
  return gradient?pressure*(1+gradient*delta/temperature)**(-g/gradient):
    pressure*Math.exp(-g*delta/temperature);
}

function saturationPressure(temperature){
  const kelvin=temperature+273.15;
  return Math.exp(-5800.2206/kelvin+1.3914993+6.5459673*Math.log(kelvin)+
    kelvin*polynomial([-.048640239,.000041764768,-.000000014452093],kelvin));
}

function relativeHumidity(oscillator,temperature,probe,pressure,coefficients){
  if(!coefficients||temperature===null||probe===null)return null;
  const [frequency,low,high]=oscillator.slice(3,6);
  if(!frequency||!low||!high||low===high)return null;
  const [a,b]=coefficients.capacitors,[scale,thermalGain]=coefficients.scale;
  const charge=(a+(b-a)*(frequency-low)/(high-low))/scale;
  let capacitance=(charge-1)*thermalGain;
  const normalizedTemperature=(probe-20)/180;
  if(pressure>0){
    const bar=pressure/1000;
    const corrections=coefficients.pressure.map((weight,i)=>
      weight*(bar/(1+weight*bar)-capacitance**i/(1+weight))*
      polynomial(coefficients.thermal.slice(i*4,i*4+4),normalizedTemperature));
    capacitance-=corrections.reduce((sum,value)=>sum+value,0);
  }
  const series=Array.from({length:7},(_,i)=>
    polynomial(coefficients.matrix.slice(i*6,i*6+6),normalizedTemperature));
  let corrected=polynomial(series,capacitance);
  if(pressure===null&&temperature<-40)corrected+=(temperature+40)/12;
  const value=corrected*saturationPressure(probe)/saturationPressure(temperature);
  return Number.isFinite(value)?Math.max(0,Math.min(100,value)):null;
}

export function addRs41Weather(result){
  const banks=new Map();
  for(const frame of result.frames){
    if(!banks.has(frame.status.id))banks.set(frame.status.id,{id:frame.status.id,fragments:new Map(),conflicts:new Set()});
    if(frame.calibration)addCalibration(banks.get(frame.status.id),frame.calibration);
  }
  const calibrations=new Map([...banks].map(([id,bank])=>[id,readCalibration(bank)]));
  const readings=new Map();
  for(const frame of result.frames){
    const {id,frame:index}=frame.status;
    const calibration=calibrations.get(id),{refs,ambient,probe}=calibration,counts=frame.environment?.oscillator;
    const temperature=counts?calibratedTemperature(counts,refs,ambient):null;
    const probeTemperature=counts?calibratedTemperature(counts.slice(6,9),refs,probe):null;
    const pressure=counts?measuredPressure(counts,frame.environment.pressureProbe,calibration.pressure):null;
    const humidityPressure=pressure??estimatePressure(frame.position?.altitude);
    const humidity=counts?relativeHumidity(counts,temperature,probeTemperature,humidityPressure,calibration.humidity):null;
    frame.weather={temperature,probeTemperature,battery:frame.battery??null,pressure,humidity,model:calibration.model,
      humidityPressure:humidity===null?null:pressure!==null?'measured':humidityPressure!==null?'standard-atmosphere':'none'};
    readings.set(id+'/'+index+'/'+frame.clock?.utc,frame.weather);
  }
  for(const point of result.telemetry){
    const readingsAtTime=readings.get(point.id+'/'+point.frame+'/'+point.datetime);
    if(readingsAtTime)Object.assign(point,{temp:readingsAtTime.temperature,
      humidity:readingsAtTime.humidity,pressure:readingsAtTime.pressure,humidity_pressure:readingsAtTime.humidityPressure,
      type:readingsAtTime.model??point.type,probe_temp:readingsAtTime.probeTemperature,battery:readingsAtTime.battery});
  }
  result.calibrations=[...calibrations.values()].map(({id,fragments,conflicts,checksum,ambient,probe,humidity,pressure,model})=>
    ({id,fragments,conflicts,checksum,ambient:!!ambient,probe:!!probe,humidity:!!humidity,pressure:!!pressure,model}));
  return result;
}
