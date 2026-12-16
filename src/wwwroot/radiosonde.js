const numeric=value=>{
  if(typeof value!=='number'&&(typeof value!=='string'||!value.trim()))return null;
  const parsed=Number(value);
  return Number.isFinite(parsed)?parsed:null;
};
const bounded=(value,min,max)=>{
  const measured=numeric(value);
  return measured!==null&&measured>=min&&measured<=max?measured:null;
};

function normalize(row){
  const id=String(row?.id??row?.serial??'').trim();
  const utc=row?.datetime??row?.timestamp;
  const time=typeof utc==='string'&&/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(utc)?Date.parse(utc):NaN;
  const latitude=bounded(row?.lat,-90,90),longitude=bounded(row?.lon,-180,180);
  const altitude=bounded(row?.alt,-1000,100000);
  const frame=numeric(row?.frame);
  if(!id||id.length>80||!Number.isFinite(time)||!Number.isSafeInteger(frame)||frame<0||
    latitude===null||longitude===null||altitude===null)return null;
  const egm96Height=row.altitude_reference==='GPS-ellipsoid'?bounded(row.egm96_height_m,-1200,100200):null;
  return {id,time,utc:new Date(time).toISOString(),frame,latitude,longitude,altitude,
    altitudeReference:['GPS-ellipsoid','MSL'].includes(row.altitude_reference)?row.altitude_reference:null,
    temperatureMethod:['EPCOS NTC approximate','Meteomodem NTC approximate'].includes(row.temperature_method)?row.temperature_method:null,
    model:String(row.type??'').slice(0,60),
    frequency:bounded(row.freq_float??row.freq_mhz??String(row.freq??'').replace(/\s*MHz$/i,''),1,6000),
    temperature:bounded(row.temp,-120,70),humidity:bounded(row.humidity,0,100),
    pressure:bounded(row.pressure,.05,1200),
    egm96Height,
    standardAtmospherePressure:row.altitude_reference==='MSL'||egm96Height!==null?
      bounded(row.standard_atmosphere_pressure_hpa,.05,1200):null,
    humidityPressure:['measured','standard-atmosphere','none'].includes(row.humidity_pressure)?row.humidity_pressure:null,
    probeTemperature:bounded(row.probe_temp,-120,100),battery:bounded(row.battery,.1,8),
    rise:bounded(row.vel_v,-250,250),speed:bounded(row.vel_h,0,350),course:bounded(row.heading,0,360),
    snr:bounded(row.snr,-70,150),satellites:bounded(row.gps_sats??row.sats,0,80)};
}

const csvFields=['timestamp','serial','frame','lat','lon','alt','vel_v','vel_h','heading','temp','humidity',
  'type','freq_mhz','snr'];

function parseCsvSonde(values,fields){
  if(fields)return Object.fromEntries(fields.map((name,index)=>[name,values[index]]));
  // Early auto_rx logs used a shorter format without the modern sensor columns.
  if(values.length<=13&&/^[a-z][a-z0-9-]*\d[a-z0-9-]*$/i.test(values[8]??'')&&bounded(values[9],1,6000)!==null){
    const [timestamp,serial,frame,lat,lon,alt]=values;
    return {timestamp,serial,frame,lat,lon,alt,type:values[8],freq_mhz:values[9]};
  }
  return Object.fromEntries(csvFields.map((name,index)=>[name,values[index]]));
}

export function parseSondeTelemetry(text){
  const input=text.replace(/^\uFEFF/,'').trim();
  let entries;
  if(input.startsWith('[')){
    entries=JSON.parse(input);
  }else{
    const lines=input.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
    if(input.startsWith('{')){
      try{entries=[JSON.parse(input)];}
      catch{
        entries=lines.map(line=>{try{return JSON.parse(line);}catch{return null;}});
      }
    }
    else{
      const names=lines[0]?.toLowerCase().split(',').map(name=>name.trim());
      const fields=names&&['timestamp','serial','frame','lat','lon','alt'].every(key=>names.includes(key))?names:null;
      if(fields)lines.shift();
      entries=lines.map(line=>parseCsvSonde(line.split(','),fields));
    }
  }
  const groups=new Map();
  let discarded=0,duplicates=0;
  for(const entry of entries){
    const report=normalize(entry);
    if(!report){discarded++;continue;}
    if(!groups.has(report.id))groups.set(report.id,new Map());
    const frames=groups.get(report.id),key=report.utc+'/'+report.frame;
    if(frames.has(key)){duplicates++;continue;}
    frames.set(key,report);
  }
  const flights=[...groups].map(([id,frames])=>{
    const points=[...frames.values()].sort((a,b)=>a.time-b.time||a.frame-b.frame);
    return {id,points,maximumAltitude:points.reduce((max,point)=>Math.max(max,point.altitude),points[0].altitude)};
  })
    .sort((a,b)=>b.points.at(-1).time-a.points.at(-1).time);
  if(!flights.length)throw new Error('Nenhuma telemetria de radiossonda válida no arquivo.');
  return {flights,discarded,duplicates};
}

export function demoSondeTelemetry(){
  const start=Date.UTC(2026,3,14,12),ascent=72;
  const rows=Array.from({length:111},(_,frame)=>{
    const rising=frame<=ascent;
    const alt=Math.max(640,rising?640+frame*325:640+ascent*325-(frame-ascent)*620);
    return {id:'SIM-RF95-SONDA',datetime:new Date(start+frame*60_000).toISOString(),
      frame,lat:-23.65+frame*.005+Math.sin(frame/8)*.035,lon:-46.88+frame*.012,
      alt,type:'RS41 · exemplo',freq_mhz:401.7,vel_v:rising?325/60:-620/60,vel_h:18+6*Math.sin(frame/9),
      heading:68,temp:18-.006*Math.min(alt,13500)+.0011*Math.max(0,alt-13500)+2*Math.sin(frame/6),
      humidity:Math.max(1,75-alt/290+7*Math.sin(frame/13)),snr:18+Math.sin(frame/12)*5-frame*.08};
  });
  return parseSondeTelemetry(JSON.stringify(rows));
}
