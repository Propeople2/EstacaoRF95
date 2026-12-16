import {observationWindow,observeBand,surveySamples} from './observatory.js';

const sectorWidth=15;
const wrapped=angle=>(angle%360+360)%360;
const distance=(a,b)=>wrapped(a-b+180)-180;
const keys=['frequency','rate','source','antenna','setup','offsetHz','widthHz'];
const median=values=>{
  const ordered=values.slice().sort((a,b)=>a-b),middle=ordered.length>>1;
  return (ordered[middle]+ordered[(ordered.length-1)>>1])/2;
};

export function directionalMeasurement(capture,position,azimuth,offset,width,reference){
  if(!Number.isFinite(azimuth)||azimuth<0||azimuth>=360)throw new Error('Informe um azimute de 0° a menos de 360°.');
  const profile=observationWindow(capture,offset,width);
  if(reference&&keys.some(key=>profile[key]!==reference[key]))
    throw new Error('A cadeia diverge da série angular. Abra uma captura com a mesma antena, ganho, centro e taxa.');
  const count=capture.iq.length/2;
  if(count<surveySamples)throw new Error('A captura é curta para a integração direcional.');
  const sample=Math.round(Math.max(0,Math.min(1,position))*(count-surveySamples));
  const record=observeBand({rate:profile.rate,frequency:profile.frequency,source:profile.source},
    capture.iq.subarray(sample*2,(sample+surveySamples)*2),profile);
  if(record.rail||!Number.isFinite(record.power))throw new Error(record.rail?
    'Limite digital atingido na medição direcional.':'A janela selecionada não tem potência válida.');
  return {profile,row:{azimuth,power:record.power,median:record.median,
    utc:capture.time??null,archiveId:capture.archiveId??null,firstSample:(capture.firstSample??0)+sample}};
}

export function summarizeDirections(rows){
  const bins=new Map();
  for(const row of rows){
    const sector=wrapped(Math.round(row.azimuth/sectorWidth)*sectorWidth);
    if(!bins.has(sector))bins.set(sector,[]);
    bins.get(sector).push(row.power);
  }
  const points=[...bins].map(([bearing,values])=>({bearing,count:values.length,level:median(values)}))
    .sort((a,b)=>a.bearing-b.bearing);
  if(!points.length)return {points,maximum:null,bearing:null,opposite:null,ambiguity:false,gap:null};
  const peak=points.reduce((best,point)=>point.level>best.level?point:best);
  const maximum=peak.level,around=points.length>1?points.map((point,index)=>wrapped(
    points[(index+1)%points.length].bearing-point.bearing)): [360];
  const gap=Math.max(...around);
  const opposite=points.filter(point=>Math.abs(distance(point.bearing,peak.bearing+180))<=sectorWidth)
    .reduce((best,point)=>!best||point.level>best.level?point:best,null);
  const ambiguity=!!opposite&&maximum-opposite.level<=3;
  let bearing=null;
  if(points.length>=8&&!ambiguity&&maximum-Math.min(...points.map(point=>point.level))>=3){
    const i=points.indexOf(peak),before=points[(i+points.length-1)%points.length],after=points[(i+1)%points.length];
    const left=wrapped(peak.bearing-before.bearing),right=wrapped(after.bearing-peak.bearing);
    const slopeLeft=(peak.level-before.level)/left,slopeRight=(after.level-peak.level)/right;
    const quadratic=(slopeRight-slopeLeft)/(left+right),linear=slopeLeft+quadratic*left;
    if(left<=45&&right<=45&&quadratic<0&&slopeLeft>0&&slopeRight<0)bearing=wrapped(peak.bearing-linear/(2*quadratic));
  }
  return {points:points.map(point=>({...point,relative:point.level-maximum})),maximum,peak:peak.bearing,
    bearing,opposite:opposite?maximum-opposite.level:null,ambiguity,gap};
}

export function readDirectionalSession(payload){
  if(payload?.format!=='rf95-direcional'||payload.version!==1||!Array.isArray(payload.rows)||
    !payload.rows.length||payload.rows.length>500)throw new Error('Abra uma série direcional RF 95 de até 500 leituras.');
  const profile=payload.profile;
  if(!profile||!Number.isInteger(profile.frequency)||!Number.isInteger(profile.rate)||
    profile.frequency<1e6||profile.frequency>6e9||profile.rate<8000||profile.rate>20e6||
    ['source','antenna','setup'].some(key=>typeof profile[key]!=='string'||profile[key].length>512))
    throw new Error('A série direcional não tem uma cadeia I/Q válida.');
  const rebuilt=observationWindow({...profile,frequency:profile.frequency/1e6},profile.offsetHz,profile.widthHz);
  const rows=payload.rows.map(row=>{
    if(!row||!Number.isFinite(row.azimuth)||row.azimuth<0||row.azimuth>=360||
      !Number.isFinite(row.power)||row.power<-180||row.power>8||!Number.isSafeInteger(row.firstSample)||row.firstSample<0)
      throw new Error('A série direcional contém uma leitura inválida.');
    const utc=typeof row.utc==='string'&&Number.isFinite(Date.parse(row.utc))?new Date(row.utc).toISOString():null;
    const archiveId=typeof row.archiveId==='string'&&/^[0-9a-f-]{36}$/i.test(row.archiveId)?row.archiveId:null;
    return {azimuth:row.azimuth,power:row.power,median:Number.isFinite(row.median)?row.median:null,
      firstSample:row.firstSample,utc,archiveId};
  });
  return {profile:rebuilt,rows};
}
