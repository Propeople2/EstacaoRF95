import {sensorKey} from './measurements.js';
import {stationRange,followReports} from './navigation.js';

// Keep order and motion evidence separate from imported fields, including values
// supplied by JSON. A decode/import time is not a reception timestamp.
const evidence=new WeakMap();
function observed(row){
  for(const s of [row.observedUtc,row.timestampUtc,row.time]){
    if(typeof s!=='string'||!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(s))continue;
    const n=Date.parse(s);if(Number.isFinite(n))return n;
  }
  return null;
}
export function courseChange(a,b){
  if(![a,b].every(n=>Number.isFinite(n)&&n>=0&&n<360))return null;
  return Math.abs((b-a+540)%360-180);
}
export function reports118(reports,key){
  const rows=followReports(reports,key);
  const seen=new Map();
  reports.forEach((row,i)=>{
    const id=String(row[key]??'').trim(),prior=seen.get(id);
    seen.set(id,{order:i,utc:observed(row),course:row.course,turn:courseChange(prior?.course,row.course)});
  });
  for(const row of rows)evidence.set(row,seen.get(row[key]));
  return rows;
}
export function mergeEvidence118(before,incoming,merged,key){
  const old=new Map(before.map(r=>[r[key],r]));
  const fresh=new Map(incoming.map(r=>[r[key],r]));
  merged.forEach((row,order)=>{
    const prev=old.get(row[key]),data=fresh.get(row[key]);
    if(!data)return;
    const e=evidence.get(data);
    evidence.set(row,{order,utc:e?e.utc:observed(data),turn:e?.turn??courseChange(prev?.course,data.course)});
  });
}
export function trackItems118(rows,sea,observer,mode,now=Date.now()){
  const items=new Map();
  rows.forEach((row,i)=>{
    const raw=sea?row.mmsi:row.icao;
    if(raw==null||!String(raw).trim())return;
    const id=String(raw),info=evidence.get(row);
    const distance=stationRange(observer,row)?.distance;
    const utc=info?info.utc:observed(row),age=utc==null?null:now-utc;
    const turn=info?.turn;
    const entry={id,label:row.callsign||row.name||id,distance,turn,age,utc,
      speed:row.knots,order:info?.order??i};
    items.set(id,entry);
  });
  const result=[...items.values()];
  if(mode==='near')return result.filter(x=>Number.isFinite(x.distance)).sort((a,b)=>a.distance-b.distance);
  if(mode==='turn')return result.filter(x=>x.turn>=10).sort((a,b)=>b.turn-a.turn);
  if(mode==='moving')return result.filter(x=>Number.isFinite(x.speed)&&x.speed>0&&x.speed<=102.2).sort((a,b)=>b.speed-a.speed);
  if(mode==='recent')return result.filter(x=>x.age!==null&&x.age>=0&&x.age<=120000).sort((a,b)=>a.age-b.age);
  if(mode==='new')return result.sort((a,b)=>b.order-a.order);
  return result;
}
export function sensorItems118(rows,mode,metric,limits){
  const rules=new Map(limits.map(rule=>[rule.key,rule])),last=new Map(),observed=new Map(),items=[];
  rows.forEach((row,i)=>{
    const identity=sensorKey(row);
    const value=metric==='battery_ok'&&typeof row[metric]==='boolean'?Number(row[metric]):row[metric];
    const rule=rules.get(JSON.stringify([identity,metric]));
    const outside=Number.isFinite(value)&&rule&&((rule.minimum!=null&&value<rule.minimum)||(rule.maximum!=null&&value>rule.maximum));
    const prior=observed.get(identity);
    const delta=Number.isFinite(value)&&Number.isFinite(prior?.value)?Math.abs(value-prior.value):null;
    const low=row.battery_ok===false||row.battery_ok===0;
    const limitState=outside?(rule.minimum!=null&&value<rule.minimum?'below':'above'):null;
    const changedAlert=low&&!prior?.low||limitState!=null&&limitState!==prior?.limitState;
    const item={id:String(i),label:[row.model,row.id,row.channel].filter(x=>x!=null).join(' · ')||'#'+(i+1),value,delta,outside,low,limitState,changedAlert};
    // Partial reports do not mean that the battery recovered or the reading
    // returned within limits. Keep the last known state per measured field.
    const hasBattery=typeof row.battery_ok==='boolean'||row.battery_ok===1||row.battery_ok===0;
    observed.set(identity,{
      value:Number.isFinite(value)?value:prior?.value,
      limitState:Number.isFinite(value)?limitState:prior?.limitState,
      low:hasBattery?low:prior?.low
    });
    last.delete(identity);last.set(identity,item);items.push(item);
  });
  if(mode==='new')return [...last.values()].reverse();
  if(mode==='alert')return items.filter(x=>x.changedAlert).reverse();
  if(mode==='delta')return items.filter(x=>x.delta>0).sort((a,b)=>b.delta-a.delta);
  return items;
}

