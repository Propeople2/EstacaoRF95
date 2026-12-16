import {comparableUtc} from './sp3-reference.js';
import {twoline2satrec, propagate, gstime, eciToEcf, ecfToLookAngles,eciToGeodetic} from './vendor/satellite.es.js';

const RAD=Math.PI/180;
const C_KM_S=299792.458;

function tleChecksum(line) {
  const total=[...line.slice(0,68)].reduce((sum,char)=>sum+(char==='-'?1:/\d/.test(char)?Number(char):0),0);
  return line.length===69 && /^\d$/.test(line[68]) && total%10===Number(line[68]);
}

export function parseCatalog(text) {
  const rows=text.split(/\r?\n/).map(line=>line.trimEnd()).filter(line=>line.trim());
  const satellites=[];
  for(let i=0;i+1<rows.length && satellites.length<200;i++){
    const first=rows[i], second=rows[i+1];
    if(!first.startsWith('1 ')||!second.startsWith('2 ')||!tleChecksum(first)||!tleChecksum(second))continue;
    const id=first.slice(2,7).trim();
    if(id!==second.slice(2,7).trim())continue;
    const prefix=rows[i-1];
    const name=prefix&&!/^[12] /.test(prefix)?prefix.replace(/^0 /,'').trim().slice(0,52):'NORAD '+id;
    const record=twoline2satrec(first,second);
    if(!Number.isFinite(record.jdsatepoch)||record.error)continue;
    satellites.push({id,name,record,lines:[first,second],epoch:new Date((record.jdsatepoch-2440587.5)*86400000)});
    i++;
  }
  if(!satellites.length)throw new Error('Nenhum par TLE com checksum válido. Use um catálogo de duas ou três linhas por satélite.');
  return satellites;
}

export function look(satellite, station, timestamp) {
  const date=new Date(timestamp);
  const coordinates=propagate(satellite.record,date);
  if(!coordinates?.position||typeof coordinates.position!=='object')return null;
  const observer={latitude:station.latitude*RAD,longitude:station.longitude*RAD,height:station.height/1000};
  const angles=ecfToLookAngles(observer,eciToEcf(coordinates.position,gstime(date)));
  if(!Number.isFinite(angles.elevation)||!Number.isFinite(angles.rangeSat))return null;
  return {azimuth:((angles.azimuth/RAD)%360+360)%360,elevation:angles.elevation/RAD,range:angles.rangeSat};
}

export function jmaHistoricalTrack(times){
  const historic='2010-06-15';
  const anchors=times.rows.filter(row=>row.method==='cabeçalho'&&row.utc);
  if(!anchors.length||!anchors.every(row=>row.utc.startsWith(historic+'T')))
    throw Error('Os elementos históricos desta referência são para a cena JMA de 15/06/2010.');
  const elements=parseCatalog('MTSAT-2\n1 28937U 06004A   10165.59679406 -.00000240  00000-0  10000-3 0    02\n2 28937   0.0494 125.0709 0002311 302.4691 195.1201  1.00272240    01');
  const track=jmaTrack(times,elements,'Space-Track · oxzoid/space-track-tle-history · linha 76970263');
  Object.assign(track.properties,{
    sourceUrl:'https://huggingface.co/datasets/oxzoid/space-track-tle-history',
    sourceLicense:'CC BY 4.0',sourceEpoch:'2010-06-14T14:19:23.006784Z',
    conversion:'Campos orbitais históricos reformatados para SGP4. Número do conjunto, revolução e segunda derivada indisponíveis preenchidos com zero.'
  });
  return track;
}
const jmaTestSegments=new Set([
  '84cb6482f428e7de897eb45703a55b0a8d5352ff6a3178502b28faa9a7bc7aa3',
  '70eacd3fb933ed7e20832844d97757e00637fd35c817759a1c37b367d811872b',
  '5ea376dff5f306ecedc8b42df50614f5a953e753f20eab0ffceb4e455638a1b1',
  '46a662269fdc17096ef95386042ab2f580451c467564fe0d071cdc7437766c71',
  '730ec2370565dd4a74598f5420a39cc836a19e68c8a85401e60291cde2e14544'
]);
export function jmaTrack(times,catalog,catalogSource){
  if(times.projection!=='GEOS(145.00)')throw Error('Missão incompatível com a previsão MTSAT-2.');
  const anchors=times.rows.filter(row=>row.method==='cabeçalho'&&row.utc);
  if(anchors.length<2)throw Error('São necessários dois horários de aquisição registrados no segmento.');
  const start=Date.parse(anchors[0].utc),end=Date.parse(anchors.at(-1).utc);
  const distance=s=>Math.max(Math.abs(start-s.epoch),Math.abs(end-s.epoch));
  const satellite=catalog?.filter(s=>s.id==='28937').sort((a,b)=>distance(a)-distance(b))[0];
  if(!satellite || distance(satellite)>72*3600000)throw Error('Use um TLE MTSAT-2 (NORAD 28937) com época a até 72 horas das linhas.');
  const coordinates=anchors.map(row=>{
    const date=new Date(row.utc),position=propagate(satellite.record,date)?.position;
    if(!position||typeof position!=='object')throw Error('SGP4 indisponível para a época da imagem.');
    const point=eciToGeodetic(position,gstime(date));
    const lon=point.longitude/RAD,lat=point.latitude/RAD;
    if(!Number.isFinite(lon)||!Number.isFinite(lat))throw Error('Coordenadas orbitais inválidas.');
    return [lon,lat];
  });
  return {type:'Feature',properties:{origin:'Previsão SGP4 · subponto orbital',productId:times.id,
    product:times.source,segment:times.segment,norad:satellite.id,tleSource:catalogSource,tleEpoch:satellite.epoch.toISOString(),
    observingSatellite:'MTSAT-2',
    dissemination:jmaTestSegments.has(times.segmentSha256)?{satellite:'MTSAT-1R',basis:'Plano de operação JMA para o teste de 15/06/2010',segmentSha256:times.segmentSha256,source:'https://www.data.jma.go.jp/mscweb/notice/Himawari7_e.html'}:null,
    tle:satellite.lines,lines:anchors.map(row=>row.line),utc:anchors.map(row=>row.utc)},
    geometry:{type:'LineString',coordinates}};
}

// Compare at the reference epochs themselves, within the observed scan only.
export function compareJmaEphemeris(times,catalog,tleSource,csv,referenceSource){
  // The built-in reference covers only the five authenticated study segments.
  // A loaded MTSAT-2 TLE retains the normal epoch validation and takes precedence.
  const useHistorical=jmaTestSegments.has(times.segmentSha256)&&!catalog?.some(satellite=>satellite.id==='28937');
  const track=useHistorical?jmaHistoricalTrack(times):jmaTrack(times,catalog,tleSource);
  const p=track.properties;
  const record=parseCatalog(p.tle.join('\n'))[0].record;
  const first=comparableUtc(p.utc[0]),last=comparableUtc(p.utc.at(-1));
  const [header,...rows]=csv.trim().replace(/^\uFEFF/,'').split(/\r?\n/);
  if(header.trim()!=='norad,utc,longitude,latitude')throw Error('Cabeçalho esperado: norad,utc,longitude,latitude');
  const points=[],epochs=new Set();
  let skipped=0;
  for(const [index,line] of rows.entries()){
    if(!line.trim())continue;
    const fields=line.split(',').map(v=>v.trim());
    const [norad,utc,longitude,latitude]=fields;
    const stamp=Date.parse(utc),lon=Number(longitude),lat=Number(latitude);
    if(fields.length!==4||norad!==p.norad||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/.test(utc)||
      !Number.isFinite(stamp)||new Date(stamp).toISOString().slice(0,19)!==utc.slice(0,19)||
      !longitude||!latitude||!Number.isFinite(lon)||!Number.isFinite(lat)||Math.abs(lon)>180||Math.abs(lat)>90)
      throw Error('Coordenadas, UTC ou NORAD inválido na linha '+(index+2)+'.');
    // Preserve all seven fractional UTC digits for inclusion and identity. SGP4 uses Date.
    const instant=comparableUtc(utc);
    if(instant<first||instant>last){skipped++;continue;}
    if(epochs.has(instant))throw Error('UTC duplicado na referência.');
    epochs.add(instant);
    const date=new Date(stamp),position=propagate(record,date)?.position;
    if(!position||typeof position!=='object')throw Error('SGP4 indisponível na época da referência.');
    const predicted=eciToGeodetic(position,gstime(date));
    const dLat=predicted.latitude-lat*RAD,dLon=predicted.longitude-lon*RAD;
    const h=Math.sin(dLat/2)**2+Math.cos(lat*RAD)*Math.cos(predicted.latitude)*Math.sin(dLon/2)**2;
    const separationDeg=2*Math.asin(Math.sqrt(Math.max(0,Math.min(1,h))))/RAD;
    points.push({utc,predictionUtc:date.toISOString(),reference:[lon,lat],prediction:[predicted.longitude/RAD,predicted.latitude/RAD],separationDeg});
  }
  if(!points.length)throw Error('A referência não contém horários dentro da aquisição deste segmento.');
  return {...p,referenceSource,referenceFrame:'Subponto geodésico terrestre em graus',skipped,points,
    maxSeparationDeg:points.reduce((max,point)=>Math.max(max,point.separationDeg),0)};
}

export function offsetHz(satellite, station, timestamp, nominalHz) {
  const before=look(satellite,station,timestamp-500),after=look(satellite,station,timestamp+500);
  return before&&after?-(after.range-before.range)*nominalHz/C_KM_S:null;
}

export function horizonAt(azimuth,mask,sectors){
  if(!sectors?.length)return mask;
  const step=360/sectors.length;
  const position=((azimuth%360+360)%360)/step;
  const sector=Math.floor(position),fraction=position-sector;
  return Math.max(mask,sectors[sector]+fraction*(sectors[(sector+1)%sectors.length]-sectors[sector]));
}

export function upcoming(satellite,station,start,hours=24,mask=10,sectors=[]) {
  const end=start+hours*3600000, step=sectors.some(value=>value>mask)?5000:30000, passes=[];
  const at=time=>{
    const position=look(satellite,station,time);
    if(!position)return {value:-90,visible:false};
    return {value:position.elevation,visible:position.elevation>=horizonAt(position.azimuth,mask,sectors)};
  };
  const cut=(lo,hi,rising)=>{
    for(let i=0;i<12;i++){
      const middle=(lo+hi)/2;
      if(at(middle).visible===rising)hi=middle;else lo=middle;
    }
    return Math.round((lo+hi)/2);
  };
  let open=null, previous=at(start);
  if(previous.visible)open={start,peak:start,elevation:previous.value,inProgress:true};
  for(let time=start+step;time<=end;time+=step){
    const result=at(time);
    if(!open&&result.visible)open={start:cut(time-step,time,true),peak:time,elevation:result.value};
    if(open&&result.visible&&result.value>open.elevation)Object.assign(open,{peak:time,elevation:result.value});
    if(open&&previous.visible&&!result.visible){
      const finish=cut(time-step,time,false);
      let a=Math.max(open.start,open.peak-step), b=Math.min(finish,open.peak+step);
      for(let i=0;i<12;i++){const x=(2*a+b)/3,y=(a+2*b)/3;if(at(x).value<at(y).value)a=x;else b=y}
      const peak=Math.round((a+b)/2);
      passes.push({start:open.start,end:finish,peak,elevation:at(peak).value,inProgress:open.inProgress??false});
      open=null;
    }
    previous=result;
  }
  if(open&&passes.length<24)passes.push({...open,end:null});
  return passes.slice(0,24);
}

const utcStamp=timestamp=>new Date(timestamp).toISOString().replaceAll('-','').replaceAll(':','').replace(/\.\d{3}Z$/,'Z');
const calendarText=text=>String(text).replaceAll('\\','\\\\').replace(/\r\n|\r|\n/g,'\\n').replaceAll(',','\\,').replaceAll(';','\\;');

function foldCalendarLine(text){
  const utf8=new TextEncoder();
  let result='',octets=0;
  for(const symbol of text){
    const bytes=utf8.encode(symbol).length;
    if(octets+bytes>75){result+='\r\n ';octets=1;}
    result+=symbol;
    octets+=bytes;
  }
  return result;
}

export function passCalendar(context,passes,reminder){
  return catalogCalendar(passes.map(pass=>({...pass,context})),reminder);
}

export function catalogCalendar(passes,reminder){
  const complete=passes.filter(pass=>!pass.inProgress&&pass.end&&pass.end-pass.start>=1000);
  if(!complete.length)throw new Error('Calcule passagens com início e fim dentro da previsão.');
  const calendar=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Estacao RF 95//Passagens Orbitais//PT-BR','CALSCALE:GREGORIAN'];
  for(const pass of complete){
    const {sat,nominalHz,mask,calculatedAt,sectors=[]}=pass.context;
    const name=calendarText('Passagem prevista · '+sat.name);
    const notes=['Previsão SGP4 a partir do TLE local.',
      'Época do TLE: '+sat.epoch.toISOString(),
      'Elevação máxima: '+pass.elevation.toFixed(1)+'°',
      'Máscara de elevação: '+mask+'°'];
    if(nominalHz!==null)notes.push('Sintonia nominal: '+nominalHz+' Hz');
    if(sectors.some(value=>value>mask))notes.push('Horizonte a cada 45° desde o norte: '+sectors.join('° / ')+'°');
    if(Number.isFinite(pass.aosAzimuth))notes.push('Azimute no AOS: '+pass.aosAzimuth.toFixed(1)+'°');
    if(Number.isFinite(pass.losAzimuth))notes.push('Azimute no LOS: '+pass.losAzimuth.toFixed(1)+'°');
    calendar.push('BEGIN:VEVENT','UID:rf95-'+sat.id+'-'+utcStamp(pass.start)+'@estacao-rf95.local',
      'DTSTAMP:'+utcStamp(calculatedAt),'DTSTART:'+utcStamp(pass.start),'DTEND:'+utcStamp(pass.end),
      'SUMMARY:'+name,'DESCRIPTION:'+calendarText(notes.join('\n')),'TRANSP:TRANSPARENT');
    if(reminder>0)calendar.push('BEGIN:VALARM','TRIGGER:-PT'+reminder+'M','ACTION:DISPLAY','DESCRIPTION:'+name,'END:VALARM');
    calendar.push('END:VEVENT');
  }
  calendar.push('END:VCALENDAR');
  return calendar.map(foldCalendarLine).join('\r\n')+'\r\n';
}

export function scheduledPasses(context,station,hours){
  const {sat,nominalHz,mask,calculatedAt,sectors}=context;
  return upcoming(sat,station,calculatedAt,hours,mask,sectors).map(pass=>({
    ...pass,context,
    aosAzimuth:pass.inProgress?null:look(sat,station,pass.start)?.azimuth??null,
    losAzimuth:pass.end?look(sat,station,pass.end)?.azimuth??null:null,
    aosDoppler:nominalHz!==null&&!pass.inProgress?offsetHz(sat,station,pass.start,nominalHz):null,
    losDoppler:nominalHz!==null&&pass.end?offsetHz(sat,station,pass.end,nominalHz):null,
    overlaps:0
  }));
}

export function passProfile(context,station,pass,points=120){
  if(!pass?.end||pass.end<=pass.start)return [];
  return Array.from({length:points},(_,index)=>{
    const time=Math.round(pass.start+(pass.end-pass.start)*index/(points-1));
    const point=look(context.sat,station,time);
    if(!point)return null;
    const doppler=context.nominalHz===null?null:offsetHz(context.sat,station,time,context.nominalHz);
    return {...point,time,doppler,horizon:horizonAt(point.azimuth,context.mask,context.sectors)};
  }).filter(Boolean);
}

export function planOverlaps(passes,end){
  const ordered=passes.toSorted((a,b)=>a.start-b.start);
  for(const pass of ordered)pass.overlaps=0;
  for(let index=0;index<ordered.length;index++){
    const pass=ordered[index],finish=pass.end??end;
    for(let next=index+1;next<ordered.length&&ordered[next].start<finish;next++){
      if(pass.context.sat.id===ordered[next].context.sat.id)continue;
      pass.overlaps++;
      ordered[next].overlaps++;
    }
  }
  return ordered;
}
