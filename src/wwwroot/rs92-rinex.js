import {solveRs92Position} from './rs92-navigation.js';

const weekSeconds=604800,gpsEpoch=Date.UTC(1980,0,6);
const lightSpeed=299792458,earthRate=7.2921151467e-5,gravity=3.986005e14;
const referenceFrame='WGS84-ECEF-reception';

function field(line,start,optional=false){
  const token=line.slice(start,start+19).trim();
  if(!token&&optional)return null;
  const value=Number(token.replace(/[Dd]/,'E'));
  if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[DEde][+-]?\d+)?$/.test(token)||!Number.isFinite(value))
    throw Error('Campo numérico inválido em efeméride GPS RINEX.');
  return value;
}

function readRecord(lines,legacy){
  const clockStart=legacy?22:23,orbitStart=legacy?3:4;
  const epoch=lines[0].slice(0,clockStart);
  // RINEX 2.11 table A4: I2, 5I3 and F5.1. The year is zero-padded.
  const match=legacy?/^( ?\d|\d{2}) (\d{2}) ( ?\d|\d{2}) ( ?\d|\d{2}) ( ?\d|\d{2}) ( ?\d|\d{2})( {1,2}\d{1,2}\.\d)$/.exec(epoch):
    /^G(\d{2}) (\d{4}) (\d{2}) (\d{2}) (\d{2}) (\d{2}) (\d{2})$/.exec(epoch);
  if(!match||lines.slice(1).some(line=>!line.startsWith(' '.repeat(orbitStart))))
    throw Error('Registro GPS RINEX incompleto ou fora do formato.');
  const [prn,year,m,d,h,min,sec]=match.slice(1).map(Number);
  const y=legacy?year+(year>=80?1900:2000):year;
  const second=Math.floor(sec);
  const date=new Date(Date.UTC(y,m-1,d,h,min,second,Math.round((sec-second)*1000)));
  if(prn<1||prn>32||date.getUTCFullYear()!==y||date.getUTCMonth()!==m-1||date.getUTCDate()!==d||
    date.getUTCHours()!==h||date.getUTCMinutes()!==min||date.getUTCSeconds()!==second)
    throw Error('PRN ou data GPS inválida em RINEX.');
  const toc=(date.getTime()-gpsEpoch)/1000;
  const [af0,af1,af2]=[0,19,38].map(delta=>field(lines[0],clockStart+delta));
  const orbit=lines.slice(1,7).map(line=>[0,19,38,57].map(delta=>field(line,orbitStart+delta)));
  const [,crs,dn,m0]=orbit[0], [cuc,e,cus,sqrtA]=orbit[1], [toe,cic,node0,cis]=orbit[2];
  const [i0,crc,omega,nodeRate]=orbit[3], [idot,,week]=orbit[4], [,health,tgd]=orbit[5];
  field(lines[7],orbitStart);
  const fitHours=field(lines[7],orbitStart+19,true)||4;
  const toeAbsolute=week*weekSeconds+toe;
  if(!Number.isInteger(week)||week<0||week>4095||toe<0||toe>=weekSeconds||
    Math.abs(toc-toeAbsolute)>43200||sqrtA<4900||sqrtA>5500||e<0||e>=.1||
    !Number.isInteger(health)||health<0||health>63||fitHours<2||fitHours>168)
    throw Error('Época, órbita, saúde ou intervalo GPS RINEX fora dos limites.');
  return {prn,week,toc,toe,toeAbsolute,af0,af1,af2,crs,dn,m0,cuc,e,cus,sqrtA,
    cic,node0,cis,i0,crc,omega,nodeRate,idot,health,tgd,halfFit:fitHours*1800};
}

function parseRinex(text){
  const lines=text.trimEnd().split(/\r?\n/);
  const header=lines[0];
  const version=header.slice(0,9).trim(),legacy=/^2\.1[01]$/.test(version);
  if((!legacy&&(!/^3\.\d{2}$/.test(version)||header[40]!=='G'))||header[20]!=='N'||
    header.slice(60).trim()!=='RINEX VERSION / TYPE')
    throw Error('Escolha navegação GPS RINEX 2.10, 2.11 ou RINEX 3 (tipo N, GPS).');
  const end=lines.findIndex(line=>line.slice(60).trim()==='END OF HEADER');
  if(end<1||(lines.length-end-1)%8!==0)throw Error('Cabeçalho ou registro GPS RINEX truncado.');
  const leaps=lines.slice(1,end).filter(line=>line.slice(60).trim()==='LEAP SECONDS');
  const leapValue=leaps[0]?.slice(0,6).trim();
  const gpsMinusUtcSeconds=Number(leapValue);
  if(leaps.length!==1||!/^\d+$/.test(leapValue)||gpsMinusUtcSeconds>64)
    throw Error('O RINEX precisa declarar LEAP SECONDS para exportar UTC.');
  const count=(lines.length-end-1)/8;
  if(count<1||count>4096)throw Error('Quantidade de registros GPS RINEX fora do limite.');
  const byPrn=new Map();
  for(let i=end+1;i<lines.length;i+=8){
    const record=readRecord(lines.slice(i,i+8),legacy);
    if(record.health)continue;
    if(!byPrn.has(record.prn))byPrn.set(record.prn,[]);
    byPrn.get(record.prn).push(record);
  }
  return {byPrn,gpsMinusUtcSeconds,version};
}

function positionAt(record,reception,travel){
  const transmit=reception-travel,elapsed=transmit-record.toeAbsolute;
  const a=record.sqrtA**2;
  const mean=record.m0+(Math.sqrt(gravity/a**3)+record.dn)*elapsed;
  let anomaly=mean;
  for(let i=0;i<8;i++)
    anomaly-=(anomaly-record.e*Math.sin(anomaly)-mean)/(1-record.e*Math.cos(anomaly));
  const angle=Math.atan2(Math.sqrt(1-record.e**2)*Math.sin(anomaly),Math.cos(anomaly)-record.e)+record.omega;
  const sin2=Math.sin(2*angle),cos2=Math.cos(2*angle);
  const u=angle+record.cus*sin2+record.cuc*cos2;
  const radius=a*(1-record.e*Math.cos(anomaly))+record.crs*sin2+record.crc*cos2;
  const incline=record.i0+record.idot*elapsed+record.cis*sin2+record.cic*cos2;
  const node=record.node0+(record.nodeRate-earthRate)*elapsed-earthRate*(record.toe+travel);
  const x=radius*Math.cos(u),y=radius*Math.sin(u);
  const clockTime=transmit-record.toc;
  return {positionMeters:[x*Math.cos(node)-y*Math.cos(incline)*Math.sin(node),
    x*Math.sin(node)+y*Math.cos(incline)*Math.cos(node),y*Math.sin(incline)],
    clockOffsetSeconds:record.af0+clockTime*(record.af1+clockTime*record.af2)-
      4.442807633e-10*record.e*record.sqrtA*Math.sin(anomaly)-record.tgd};
}

function solveFrame(frame,data){
  const tow=frame.gpsTimeOfWeekMs;
  if(tow===null)return {state:'invalid-gps'};
  const byWeek=new Map();
  for(const {prn} of frame.gpsObservations){
    for(const record of data.byPrn.get(prn)??[]){
      const week=Math.round((record.toeAbsolute-tow/1000)/weekSeconds);
      const distance=Math.abs(week*weekSeconds+tow/1000-.077-record.toeAbsolute);
      if(week<0||week>4095||distance>record.halfFit)continue;
      if(!byWeek.has(week))byWeek.set(week,new Map());
      const best=byWeek.get(week);
      if(!best.has(prn)||distance<best.get(prn).distance)best.set(prn,{record,distance});
    }
  }
  let candidate;
  let matched=0;
  for(const [week,best] of byWeek){
    matched=Math.max(matched,best.size);
    if(best.size<5)continue;
    if(candidate)return {state:'ambiguous-gps-week'};
    candidate={week,reception:week*weekSeconds+tow/1000,
      records:new Map([...best].map(([prn,{record}])=>[prn,record]))};
  }
  if(!candidate)return matched?{state:'insufficient-satellites',matched}:{state:'no-matching-ephemeris'};
  const {week,reception,records}=candidate;
  const satellites=new Map([...records].map(([prn,record])=>[prn,positionAt(record,reception,.077)]));
  const states={gpsWeek:week,gpsMinusUtcSeconds:data.gpsMinusUtcSeconds,epochs:new Map([[tow,satellites]])};
  let result=solveRs92Position(frame,states);
  for(let i=0;i<2&&result.state==='located';i++){
    for(const [prn,record] of records){
      const distance=Math.hypot(...satellites.get(prn).positionMeters.map((value,j)=>value-result.ecefMeters[j]));
      satellites.set(prn,positionAt(record,reception,distance/lightSpeed));
    }
    result=solveRs92Position(frame,states);
  }
  return result.state==='located'?{...result,gpsWeek:week}:result;
}

export function solveRs92Rinex(frames,text){
  const data=parseRinex(text);
  const positions=frames.map(frame=>solveFrame(frame,data));
  const weeks=new Set(positions.filter(position=>position.state==='located').map(position=>position.gpsWeek));
  return {states:{source:`Efemérides radiodifundidas RINEX ${data.version} GPS`,frame:referenceFrame,gpsWeek:weeks.size===1?[...weeks][0]:null,
    gpsMinusUtcSeconds:data.gpsMinusUtcSeconds},positions};
}
