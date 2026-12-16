const integer=value=>Number.isSafeInteger(value)?value:null;
const finite=value=>Number.isFinite(value)?value:null;
const label=value=>typeof value==='string'?value.trim().slice(0,80):'';

function position(lat,lon){
  return Number.isFinite(lat)&&Number.isFinite(lon)&&Math.abs(lat)<=90&&Math.abs(lon)<=180?
    {latitude:lat,longitude:lon}:null;
}
function timeFields(time){
  const {sec,usec}=time??{};
  if(!Number.isSafeInteger(sec)||sec<0||sec>=253402300800||!Number.isInteger(usec)||usec<0||usec>=1e6)return null;
  const utc=new Date(sec*1000).toISOString().replace('.000Z','.'+String(usec).padStart(6,'0')+'Z');
  return {receivedUtc:utc,epochSeconds:sec,microseconds:usec};
}
function positionTime(clock){
  const {hour,min,sec}=clock??{};
  return [hour,min,sec].every(Number.isInteger)&&hour>=0&&hour<24&&min>=0&&min<60&&sec>=0&&sec<60?
    [hour,min,sec].map(value=>String(value).padStart(2,'0')).join(':'):null;
}
function dumpFrame(hfdl){
  const type=['spdu','lpdu','mpdu'].find(key=>hfdl[key]&&typeof hfdl[key]==='object');
  if(!type)return null;
  const pdu=hfdl[type],message=pdu.hfnpdu,when=timeFields(hfdl.t);
  if(!when||typeof pdu.err!=='boolean')return null;
  const gs=[pdu.src,pdu.dst,message?.gs].find(node=>node?.type==='Ground station');
  const air=[pdu.src,pdu.dst].find(node=>node?.type==='Aircraft');
  const signalDb=finite(hfdl.sig_level),noiseDb=finite(hfdl.noise_level),validPayload=!pdu.err&&message?.err===false;
  return {...when,format:'dumphfdl',frequencyHz:integer(hfdl.freq),type:type.toUpperCase(),crcOk:!pdu.err,
    station:label(hfdl.station),bitRate:integer(hfdl.bit_rate),skewHz:finite(hfdl.freq_skew),
    signalDb,noiseDb,snrDb:signalDb===null||noiseDb===null?null:finite(signalDb-noiseDb),
    kind:validPayload?label(message.type?.name):label(pdu.type?.name),
    ground:label(gs?.name),groundId:integer(gs?.id),aircraftId:integer(air?.id),
    flight:validPayload?label(message.flight_id||message.acars?.flight):'',
    icao:label(pdu.ac_info?.icao??air?.ac_info?.icao),
    position:validPayload?position(message.pos?.lat,message.pos?.lon):null,
    positionUtc:validPayload?positionTime(message.utc_time??message.time):null};
}

function xngFrame(value){
  const {body,signal,decode}=value;
  if(typeof decode?.crc_ok!=='boolean'||!['acars','hfdl'].includes(body?.type))return null;
  const details=body.details,validPayload=decode.crc_ok;
  return {format:'xng',receivedUtc:null,frequencyHz:integer(value.frequency_hz),type:body.type.toUpperCase(),crcOk:validPayload,
    station:label(value.source?.station?.id),bitRate:integer(details?.bps),skewHz:finite(signal?.freq_skew_hz),
    signalDb:finite(signal?.rssi_db),noiseDb:null,snrDb:finite(signal?.snr_db),
    kind:label(body.kind||body.label),ground:label(details?.gs_name),groundId:integer(details?.gs_id),
    ...(validPayload&&body.kind==='squitter'?{squitter:{frameIndex:integer(details?.frame_index),
      frameOffset:integer(details?.frame_offset),systemTableVersion:integer(details?.systable_version),
      utcSync:typeof details?.utc_sync==='boolean'?details.utc_sync:null}}:{}),
    aircraftId:null,flight:validPayload?label(details?.flight??body.flight):'',icao:validPayload?label(details?.icao):'',
    position:validPayload?position(details?.lat,details?.lon):null,positionUtc:validPayload?positionTime(details?.utc):null};
}

export function readHfdlLog(input){
  const frames=[],seen=new Set();
  let invalid=0,duplicates=0,omitted=0;
  const accept=value=>{
    const row=value?.hfdl?dumpFrame(value.hfdl):value?.mode==='hfdl'?xngFrame(value):null;
    if(!row||row.frequencyHz<1_000_000||row.frequencyHz>30_000_000){invalid++;return;}
    const key=JSON.stringify(value);
    if(seen.has(key)){duplicates++;return;}
    if(frames.length>=12000){omitted++;return;}
    seen.add(key);
    frames.push(row);
  };
  if(Array.isArray(input))input.forEach(accept);
  else{
    const text=input.replace(/^\ufeff/,'').trim();
    let parsed;
    try{parsed=JSON.parse(text);}catch{}
    if(Array.isArray(parsed))parsed.forEach(accept);
    else if(parsed!==undefined)accept(parsed);
    else for(const line of text.split(/\r?\n/)){
      if(!line.trim())continue;
      try{accept(JSON.parse(line));}catch{invalid++;}
    }
  }
  if(frames.every(row=>row.receivedUtc))frames.sort((a,b)=>a.epochSeconds-b.epochSeconds||a.microseconds-b.microseconds);
  return {frames,channels:[...new Set(frames.map(row=>row.frequencyHz))].sort((a,b)=>a-b),invalid,duplicates,omitted};
}
