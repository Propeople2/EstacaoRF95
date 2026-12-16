const gpsEpoch=Date.UTC(1980,0,6),weekMs=604800000,lightSpeed=299792458;
const metersPerCodeUnit=lightSpeed/(1023000*1024);

export function readRs92Observations(frame,view){
  const slots=Array.from({length:12},(_,index)=>{
    const bank=view.getUint16(78+2*Math.floor(index/3),true);
    return {slot:index,prn:(bank>>>(5*(index%3)))&31,overflow:Boolean(bank&0x8000),
      status:frame[86+index],code:view.getInt32(98+8*index,true)};
  });
  const ambiguous=new Set();
  for(const {slot,prn,overflow,status} of slots){
    if(prn!==0||!(status&15))continue;
    if(slot%3===2&&overflow)slots[slot].prn=32;
    else if(slot%3!==2&&slots[slot+1].prn&1){
      slots[slot].prn=32;
      ambiguous.add(slot+1);
    }
  }
  const active=slots.filter(({slot,prn,status,code})=>!ambiguous.has(slot)&&prn>=1&&(status&15)===15&&
    code!==0x55555555&&Math.abs(code)<=0x10000000);
  return {ambiguousSlots:[...ambiguous],observations:active.filter(row=>active.filter(other=>row.prn===other.prn).length===1)
    .map(({slot,prn,status,code})=>({slot,prn,status,code,relativeRangeMeters:-code*metersPerCodeUnit}))};
}

export function parseRs92SatelliteStates(raw){
  const data=JSON.parse(raw);
  if(data?.format!=='estacao-rf95-rs92-gps-states'||data.version!==1||data.frame!=='WGS84-ECEF-reception'||
    typeof data.source!=='string'||!data.source.trim()||data.source.length>240||
    !Number.isInteger(data.gpsWeek)||data.gpsWeek<1024||data.gpsWeek>4095||
    !Number.isInteger(data.gpsMinusUtcSeconds)||data.gpsMinusUtcSeconds<0||data.gpsMinusUtcSeconds>64||
    !Array.isArray(data.epochs)||data.epochs.length<1||data.epochs.length>1000)
    throw Error('Use estados GPS com época, fonte e referencial WGS84-ECEF-reception.');
  const epochs=new Map();
  for(const epoch of data.epochs){
    const tow=epoch?.towMs;
    if(!Number.isInteger(tow)||tow<0||tow>=weekMs||epochs.has(tow)||
        !Array.isArray(epoch.satellites)||epoch.satellites.length<1||epoch.satellites.length>32)
      throw Error('Época GPS inválida ou repetida.');
    const satellites=new Map();
    for(const sat of epoch.satellites){
      const {prn,positionMeters,clockOffsetSeconds}=sat??{};
      if(!Number.isInteger(prn)||prn<1||prn>32||satellites.has(prn)||
        !Array.isArray(positionMeters)||positionMeters.length!==3||!positionMeters.every(Number.isFinite)||
        Math.hypot(...positionMeters)<23000000||Math.hypot(...positionMeters)>31000000||
        !Number.isFinite(clockOffsetSeconds)||Math.abs(clockOffsetSeconds)>.01)
        throw Error('Estado de satélite inválido ou PRN duplicado.');
      satellites.set(prn,{positionMeters,clockOffsetSeconds});
    }
    epochs.set(tow,satellites);
  }
  return {source:data.source,gpsWeek:data.gpsWeek,gpsMinusUtcSeconds:data.gpsMinusUtcSeconds,frame:data.frame,epochs};
}

function solve(matrix,target){
  const size=target.length;
  const rows=matrix.map((row,i)=>[...row,target[i]]);
  for(let i=0;i<size;i++){
    let pivot=i;
    for(let j=i+1;j<size;j++)if(Math.abs(rows[j][i])>Math.abs(rows[pivot][i]))pivot=j;
    if(Math.abs(rows[pivot][i])<1e-9)return null;
    [rows[i],rows[pivot]]=[rows[pivot],rows[i]];
    const divider=rows[i][i];
    for(let col=i;col<=size;col++)rows[i][col]/=divider;
    for(let j=0;j<size;j++){
      if(i===j)continue;
      const factor=rows[j][i];
      for(let col=i;col<=size;col++)rows[j][col]-=factor*rows[i][col];
    }
  }
  return rows.map(row=>row[size]);
}
function equations(rows,point){
  const matrix=Array.from({length:4},()=>[0,0,0,0]),rhs=[0,0,0,0],residuals=[];
  for(const {sat,range} of rows){
    const delta=point.slice(0,3).map((component,i)=>component-sat.positionMeters[i]);
    const distance=Math.hypot(...delta);
    if(distance<1)return null;
    const jacobian=[...delta.map(d=>d/distance),1];
    const residual=range-distance-point[3];
    residuals.push(residual);
    for(let i=0;i<4;i++){
      rhs[i]+=jacobian[i]*residual;
      for(let j=0;j<4;j++)matrix[i][j]+=jacobian[i]*jacobian[j];
    }
  }
  return {matrix,rhs,residuals};
}
function geodetic([x,y,z]){
  const a=6378137,f=1/298.257223563,e2=f*(2-f),r=Math.hypot(x,y);
  if(r<1)return {latitude:Math.sign(z)*90,longitude:0,altitude:Math.abs(z)-a*(1-f)};
  let latitude=Math.atan2(z,r*(1-e2));
  for(let i=0;i<8;i++){
    const s=Math.sin(latitude),n=a/Math.sqrt(1-e2*s*s);
    latitude=Math.atan2(z+e2*n*s,r);
  }
  const s=Math.sin(latitude),c=Math.cos(latitude),n=a/Math.sqrt(1-e2*s*s);
  return {latitude:latitude*180/Math.PI,longitude:Math.atan2(y,x)*180/Math.PI,
    altitude:r*c+z*s-n*(1-e2*s*s)};
}

export function solveRs92Position(frame,states){
  const tow=frame.gpsTimeOfWeekMs;
  if(tow===null)return {state:'invalid-gps'};
  const satellites=states.epochs.get(tow);
  if(!satellites)return {state:'no-matching-epoch'};
  const rows=frame.gpsObservations.flatMap(obs=>{
    const sat=satellites.get(obs.prn);
    return sat?[{prn:obs.prn,sat,range:obs.relativeRangeMeters+lightSpeed*sat.clockOffsetSeconds}]:[];
  });
  if(rows.length<5)return {state:'insufficient-satellites',matched:rows.length};
  // A common range offset is absorbed by the receiver clock parameter.
  const offset=23000000-Math.min(...rows.map(row=>row.range));
  rows.forEach(row=>{row.range+=offset;});
  const point=[0,0,0,0];
  let converged=false;
  for(let i=0;i<12;i++){
    const system=equations(rows,point),step=system&&solve(system.matrix,system.rhs);
    if(!step?.every(Number.isFinite))break;
    step.forEach((value,index)=>{point[index]+=value;});
    if(Math.hypot(...step)<.01){converged=true;break;}
  }
  if(!converged)return {state:'bad-geometry'};
  const {matrix,residuals}=equations(rows,point);
  const variances=[0,1,2].map(index=>solve(matrix,[0,1,2,3].map(j=>Number(index===j)))?.[index]);
  const pdop=Math.sqrt(variances.reduce((sum,value)=>sum+value,0));
  if(!Number.isFinite(pdop)||pdop>20)return {state:'bad-geometry'};
  const rms=Math.sqrt(residuals.reduce((acc,value)=>acc+value*value,0)/rows.length);
  if(rms>150||Math.max(...residuals.map(Math.abs))>300)return {state:'inconsistent-ranges',rmsMeters:rms};
  const ecefMeters=point.slice(0,3),location=geodetic(ecefMeters);
  if(location.altitude<-1000||location.altitude>60000)return {state:'out-of-range'};
  const utc=new Date(gpsEpoch+states.gpsWeek*weekMs+tow-states.gpsMinusUtcSeconds*1000).toISOString();
  return {state:'located',utc,...location,ecefMeters,pdop,rmsMeters:rms,prns:rows.map(row=>row.prn)};
}
