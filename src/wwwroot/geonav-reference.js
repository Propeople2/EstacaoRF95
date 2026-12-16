import {acquisitionReferenceWindow,gpsEpochToUtc,mtsat2,terrestrialSubpoint} from './sp3-reference.js';

const maxTextBytes=2*1024*1024;
const geonavFileName=/\.\d{2}h(?:\.gz)?$/i;

export async function readEnriGeonav(file){
  if(!geonavFileName.test(file.name)||file.size<80||file.size>maxTextBytes)
    throw Error('Use um GEONAV do ENRI (.YYh ou .YYh.gz), com até 2 MiB.');
  const source=await file.arrayBuffer(),stream=new Blob([source]).stream();
  const input=/\.gz$/i.test(file.name)?stream.pipeThrough(new DecompressionStream('gzip')):stream;
  const reader=input.getReader(),utf8=new TextDecoder('utf-8',{fatal:true});
  let text='',size=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>maxTextBytes)throw Error('GEONAV descompactado excede 2 MiB.');
      text+=utf8.decode(value,{stream:true});
    }
    text+=utf8.decode();
  }finally{
    await reader.cancel();
    reader.releaseLock();
  }
  const sha=await crypto.subtle.digest('SHA-256',source);
  return {text,sourceBytes:source.byteLength,textBytes:size,sha256:Array.from(new Uint8Array(sha),
    byte=>byte.toString(16).padStart(2,'0')).join('')};
}

function epoch(line,n){
  const fields=line.slice(2,22).trim().split(/\s+/);
  if(fields.length!==6||!/^\d{2}$/.test(fields[0])||fields.slice(1,5).some(v=>!/^\d{1,2}$/.test(v))||
    !/^\d{1,2}\.\d$/.test(fields[5]))
    throw Error('Época GPS GEONAV inválida na linha '+n+'.');
  const [year,m,d,h,min,s]=fields,[whole,tenth]=s.split('.');
  const label='20'+year+'-'+m.padStart(2,'0')+'-'+d.padStart(2,'0')+'T'+
    [h,min,whole].map(v=>v.padStart(2,'0')).join(':')+'.'+tenth+'00Z';
  const nominal=Date.parse(label);
  if(!Number.isFinite(nominal)||new Date(nominal).toISOString()!==label)
    throw Error('Calendário ou segundo GEONAV inválido na linha '+n+'.');
  const utc=gpsEpochToUtc(nominal);
  if(utc<mtsat2.validFrom||utc>=mtsat2.validUntil)
    throw Error('Época fora do vínculo histórico S37 / MTSAT-2.');
  return utc;
}

function numberAt(line,start,n){
  const value=line.slice(start,start+19).trim();
  if(!/^[+-]?\d\.\d{12}[DE][+-]\d{2}$/.test(value))
    throw Error('Campo numérico GEONAV inválido na linha '+n+'.');
  return Number(value.replace('D','E'));
}

export function enriGeonavReference(text,times=null){
  const window=times?acquisitionReferenceWindow(times):null;
  const lines=text.replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/);
  const label=line=>line?.slice(60).trim();
  const head=lines[0],program=lines[1];
  const end=lines.findIndex(line=>label(line)==='END OF HEADER');
  if(head?.slice(0,9).trim()!=='2.12'||head[20]!=='H'||label(head)!=='RINEX VERSION / TYPE'||
    label(program)!=='PGM / RUN BY / DATE'||!/^geonav\b/i.test(program.slice(0,20).trim())||
    program.slice(20,40).trim()!=='ENRI, JAPAN'||end<2||end>50)
    throw Error('Cabeçalho incompatível. Use RINEX 2.12 H publicado pelo ENRI (GEONAV MSAS).');
  const count=lines.length-end-1;
  if(count<4||count%4)throw Error('Registro GEONAV incompleto. Cada época tem quatro linhas.');
  const seen=new Map();
  let other=0,unusable=0,repeats=0,skipped=0;
  for(let i=end+1;i<lines.length;i+=4){
    const rows=lines.slice(i,i+4),n=i+1;
    if(rows.some(line=>line.length!==79)||!/^\d\d$/.test(rows[0].slice(0,2))||
      rows.slice(1).some(line=>!line.startsWith('   ')))
      throw Error('Colunas fixas GEONAV inválidas na linha '+n+'.');
    const id=Number(rows[0].slice(0,2));
    if(id!==37){other++;continue;}
    const utc=new Date(epoch(rows[0],n)).toISOString();
    const sortable=utc.replace('Z','0000Z');
    if(window&&(sortable<window.first||sortable>window.last)){skipped++;continue;}
    const [agf0,agf1,transmittedSecondsOfWeek]=[22,41,60].map(start=>numberAt(rows[0],start,n));
    const axes=rows.slice(1).map((line,index)=>[3,22,41,60].map(start=>numberAt(line,start,n+index+1)));
    const [ecefKm,velocityKmPerSec,accelerationKmPerSec2]=[0,1,2].map(column=>axes.map(row=>row[column]));
    const [health,uraM,iodn]=axes.map(row=>row[3]);
    if(!Number.isInteger(transmittedSecondsOfWeek)||transmittedSecondsOfWeek<0||transmittedSecondsOfWeek>=604800||
      ![health,uraM,iodn].every(Number.isFinite)||health<0||!Number.isInteger(health)||
      uraM<0||uraM>32767||!Number.isInteger(iodn)||iodn<0||iodn>255)
      throw Error('Indicador de validade ou época de transmissão GEONAV inválida na linha '+n+'.');
    if(health!==0||uraM===32767){unusable++;continue;}
    const distance=Math.hypot(...ecefKm);
    if(distance<38000||distance>46000)throw Error('Posição GEONAV incompatível com ECEF em km na linha '+n+'.');
    const signature=JSON.stringify([agf0,agf1,axes]),previous=seen.get(utc);
    if(previous){
      if(previous.signature!==signature)throw Error('Vetores GEONAV divergentes na mesma época GPS: '+utc+'.');
      repeats++;
      continue;
    }
    const [longitude,latitude]=terrestrialSubpoint(ecefKm.map(value=>value*1000));
    seen.set(utc,{signature,utc,ecefKm,velocityKmPerSec,accelerationKmPerSec2,longitude,latitude,
      uraM,iodn,health,transmittedSecondsOfWeek});
  }
  const points=[...seen.values()].sort((a,b)=>a.utc.localeCompare(b.utc)).map(({signature,...point})=>point);
  if(points.length<2)throw Error(window?'O GEONAV não tem duas posições utilizáveis de S37 dentro da aquisição deste segmento.':
    'O GEONAV não tem duas posições utilizáveis de S37.');
  const csv=['norad,utc,longitude,latitude',...points.map(p=>[mtsat2.norad,p.utc,p.longitude,p.latitude].join(','))].join('\n');
  return {csv,reference:{format:'RINEX 2.12 H · ENRI MSAS tipo 9',coordinates:'ECEF',inputUnit:'km',
    terrestrialRealization:null,subpointEllipsoid:'WGS84',inputTimeScale:'GPS',comparisonTimeScale:'UTC',
    ephemeris:'radiodifundida · posições na época Toe, sem propagação',
    satellite:{id:mtsat2.sp3Id,prn:mtsat2.prn,norad:mtsat2.norad},
    coverage:{first:points[0].utc,last:points.at(-1).utc,points:points.length,totalRecords:count/4,
      other,repeats,unusable,skipped},points}};
}
