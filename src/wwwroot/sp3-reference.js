export const mtsat2={sp3Id:'S37',prn:137,norad:'28937',
  validFrom:Date.UTC(2007,8,27),validUntil:Date.UTC(2020,1,21)};
const terrestrialFrames=new Set(['WGS84','ITR97','ITR00','ITR05','ITR08','ITR14','ITR20','IGS00','IGS05','IGS08','IGS14','IGS20']);
// IERS Leap_Second.dat: TAI−UTC minus the fixed 19 seconds separating TAI and GPS.
// The table is used only during the documented MTSAT-2 assignment above.
const gpsOffsets=[
  [Date.UTC(2006,0,1),14],[Date.UTC(2009,0,1),15],[Date.UTC(2012,6,1),16],
  [Date.UTC(2015,6,1),17],[Date.UTC(2017,0,1),18]
];

function epochMs(text,timeScale,line){
  const fields=text.trim().split(/\s+/);
  const [year,month,day,hour,minute,seconds]=fields;
  const part=seconds?.match(/^(\d{1,2})\.(\d{8})$/);
  if(fields.length!==6||!/^\d{4}$/.test(year)||![month,day,hour,minute].every(value=>/^\d{1,2}$/.test(value))||
     !part||Number(part[1])>=60||Number(part[2].slice(3))!==0)
    throw Error('Época SP3c inválida ou fora da precisão de milissegundos na linha '+line+'.');
  const prefix=[year,month.padStart(2,'0'),day.padStart(2,'0')].join('-')+'T'+
    [hour,minute,part[1]].map(value=>value.padStart(2,'0')).join(':')+'.'+part[2].slice(0,3);
  const nominal=Date.parse(prefix+'Z');
  if(!Number.isFinite(nominal)||new Date(nominal).toISOString()!==prefix+'Z')
    throw Error('Calendário SP3c inválido na linha '+line+'.');
  if(timeScale==='UTC')return nominal;
  return gpsEpochToUtc(nominal);
}

export function gpsEpochToUtc(nominal){
  const offset=gpsOffsets.findLast(([start,seconds])=>nominal>=start+1000*seconds);
  if(!offset)throw Error('Época GPS fora do intervalo de conversão MTSAT-2.');
  const converted=nominal-offset[1]*1000;
  const next=gpsOffsets[gpsOffsets.indexOf(offset)+1];
  if(next&&converted>=next[0])throw Error('Época GPS corresponde a um segundo intercalar UTC não suportado.');
  return converted;
}

export function comparableUtc(utc){
  const iso=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,7}))?Z$/.exec(utc);
  if(!iso)throw Error('Horário de aquisição JMA inválido.');
  return iso[1]+'.'+(iso[2]??'').padEnd(7,'0')+'Z';
}

export function terrestrialSubpoint([x,y,z]){
  const rho=Math.hypot(x,y),a=6378137,invF=298.257223563,e2=(2-1/invF)/invF;
  let latitude=Math.atan2(z,rho);
  for(let i=0;i<8;i++){
    const sin=Math.sin(latitude),radius=a/Math.sqrt(1-e2*sin*sin);
    latitude=Math.atan2(z+e2*radius*sin,rho);
  }
  return [Math.atan2(y,x)*180/Math.PI,latitude*180/Math.PI];
}

export function acquisitionReferenceWindow(times){
  const anchor=times.rows.filter(row=>row.method==='cabeçalho'&&row.utc).map(row=>comparableUtc(row.utc));
  if(anchor.length<2||anchor.some((value,i)=>i>0&&value<=anchor[i-1]))
    throw Error('A janela de aquisição JMA precisa de horários registrados em ordem crescente.');
  return {first:anchor[0],last:anchor.at(-1)};
}

export function sp3cJmaReference(text,times){
  const window=acquisitionReferenceWindow(times);
  const lines=text.replace(/^\uFEFF/,'').split(/\r?\n/);
  const first=lines[0],startBody=lines.findIndex(line=>line.startsWith('*'));
  if(!/^#c[PV]/.test(first)||first.length<55||!lines[1]?.startsWith('##')||startBody<3)
    throw Error('Use um SP3c com cabeçalho e posições cartesianas.');
  const frame=first.slice(46,51).trim(),epochCount=first.slice(32,39).trim();
  if(!terrestrialFrames.has(frame))throw Error('Referencial terrestre SP3c ausente, ambíguo ou incompatível.');
  if(!/^\d+$/.test(epochCount)||Number(epochCount)<1)throw Error('Quantidade de épocas SP3c inválida.');
  const header=lines.slice(2,startBody);
  const declarations=header.filter(line=>line.startsWith('%c')).map(line=>line.slice(9,12).trim())
    .filter(value=>value&&value!=='ccc');
  const [timeScale]=declarations;
  if(declarations.length!==1||!['UTC','GPS'].includes(timeScale))
    throw Error('Escala de tempo SP3c ausente, ambígua ou incompatível. Use UTC ou GPS.');
  if(header.some(line=>!/^(?:\+[ +]|%[cfi]|\/\*)(?: |$)/.test(line)))
    throw Error('Linha inválida no cabeçalho SP3c.');
  const satRows=header.filter(line=>line.startsWith('+ '));
  const satelliteCount=satRows[0]?.slice(3,6).trim(),satellites=new Set();
  if(!/^\d{1,2}$/.test(satelliteCount??'')||Number(satelliteCount)<1||Number(satelliteCount)>65)
    throw Error('Número de satélites SP3c inválido.');
  for(const row of satRows)for(let offset=9;offset<60;offset+=3){
    const id=row.slice(offset,offset+3).trim();
    if(!id||id==='0')continue;
    if(!/^[A-Z]\d\d$/.test(id)||satellites.has(id))throw Error('Identificador de satélite SP3c inválido ou duplicado.');
    satellites.add(id);
  }
  if(satellites.size!==Number(satelliteCount))throw Error('Lista de satélites SP3c incompleta.');
  if(!satellites.has(mtsat2.sp3Id))throw Error('O SP3c não declara S37 (PRN 137, MTSAT-2 no período histórico).');

  const firstMs=epochMs(first.slice(3,31),timeScale,1),points=[];
  let previous=-Infinity,epochs=0,skipped=0,ended=false,utc=null,position=null,inWindow=false;
  const positions=new Set(),velocities=new Set();
  function closeEpoch(){
    if(!inWindow)return;
    if(!position)throw Error('Falta posição utilizável de S37 em '+utc+'.');
    points.push(position);
  }
  for(let i=startBody;i<lines.length;i++){
    const row=lines[i],line=i+1;
    if(!row.trim())continue;
    if(ended)throw Error('Há dados após o fim do SP3c.');
    if(row.startsWith('*')){
      closeEpoch();
      const stamp=epochMs(row.slice(1),timeScale,line);
      if(stamp<=previous||(!epochs&&stamp!==firstMs))throw Error('Épocas SP3c fora de ordem, duplicadas ou divergentes do cabeçalho.');
      previous=stamp;epochs++;
      utc=new Date(stamp).toISOString();
      const time=comparableUtc(utc);
      inWindow=time>=window.first&&time<=window.last;
      if(!inWindow)skipped++;
      if(inWindow&&(stamp<mtsat2.validFrom||stamp>=mtsat2.validUntil))
        throw Error('Época fora do vínculo histórico S37 / MTSAT-2.');
      position=null;positions.clear();velocities.clear();
      continue;
    }
    if(row.trimEnd()==='EOF'){closeEpoch();ended=true;continue;}
    const kind=row[0],id=row.slice(1,4),seen=kind==='P'?positions:velocities;
    if(!['P','V'].includes(kind)||!satellites.has(id)||!utc||row.length<60||row.length>80||
       seen.has(id)||(kind==='V'&&first[2]!=='V'))
      throw Error('Registro SP3c incompatível ou duplicado na linha '+line+'.');
    seen.add(id);
    const values=[4,18,32,46].map(offset=>row.slice(offset,offset+14).trim());
    if(!values.every(value=>/^-?\d{1,7}\.\d{6}$/.test(value)))
      throw Error('Coordenada ou relógio inválido no SP3c na linha '+line+'.');
    if(kind!=='P'||id!==mtsat2.sp3Id||!inWindow)continue;
    const ecefKm=values.slice(0,3).map(Number),radiusKm=Math.hypot(...ecefKm);
    if(radiusKm<38000||radiusKm>46000||row[78]==='M')
      throw Error('Posição S37 ausente, em manobra ou incompatível com ECEF em km na linha '+line+'.');
    const [longitude,latitude]=terrestrialSubpoint(ecefKm.map(value=>value*1000));
    position={utc,ecefKm,longitude,latitude,orbitPrediction:row[79]==='P'};
  }
  if(!ended||epochs!==Number(epochCount))throw Error('SP3c incompleto: EOF ausente ou contagem de épocas divergente.');
  if(points.length<2)throw Error('O SP3c precisa de duas posições válidas de S37 dentro da aquisição deste segmento.');
  const csv=['norad,utc,longitude,latitude',...points.map(({utc,longitude,latitude})=>
    [mtsat2.norad,utc,longitude,latitude].join(','))].join('\n');
  return {csv,reference:{format:'SP3c',frame,agency:first.slice(56,60).trim()||null,orbitType:first.slice(52,55).trim()||null,
    coordinates:'ECEF',inputUnit:'km',inputTimeScale:timeScale,comparisonTimeScale:'UTC',
    subpointEllipsoid:'WGS84',frameAlignment:'Nenhuma transformação entre realizações terrestres',
    satellite:{id:mtsat2.sp3Id,prn:mtsat2.prn,norad:mtsat2.norad},
    coverage:{first:points[0].utc,last:points.at(-1).utc,epochs,skipped},points}};
}
