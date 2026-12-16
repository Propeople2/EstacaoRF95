export function planRotorPath(points,limits){
  const {azMin,azMax,elMin,elMax,azSpeed,elSpeed,parkAz,parkEl}=limits;
  if(![azMin,azMax,elMin,elMax,azSpeed,elSpeed,parkAz,parkEl].every(Number.isFinite)||
    azMin< -360||azMax>720||azMax<=azMin||azMax-azMin>720||elMin<0||elMax>180||elMax<=elMin||
    azSpeed<=0||elSpeed<=0||parkAz<azMin||parkAz>azMax||parkEl<elMin||parkEl>elMax)
    throw Error('Confira os limites, velocidades e a posição inicial do rotador.');
  if(points.length<2||points.some((point,index)=>!Number.isSafeInteger(point.time)||
    !Number.isFinite(point.azimuth)||point.azimuth<0||point.azimuth>=360||
    !Number.isFinite(point.elevation)||point.elevation< -90||point.elevation>90||
    (index>0&&point.time<=points[index-1].time)))
    throw Error('A previsão precisa de pontos orbitais válidos em ordem UTC.');

  let previous=null,azimuth=points[0].azimuth,lowest=azimuth,highest=azimuth;
  let peakAzSpeed=0,peakElSpeed=0;
  const trajectory=[];
  for(const point of points){
    if(point.elevation<elMin||point.elevation>elMax)
      return {state:'elevation-limit',atUtc:new Date(point.time).toISOString(),path:[]};
    if(previous){
      const seconds=(point.time-previous.time)/1000;
      const delta=(point.azimuth-previous.azimuth+540)%360-180;
      if(Math.abs(delta)===180)
        return {state:'ambiguous-azimuth',atUtc:new Date(point.time).toISOString(),path:[]};
      azimuth+=delta;
      peakAzSpeed=Math.max(peakAzSpeed,Math.abs(delta)/seconds);
      peakElSpeed=Math.max(peakElSpeed,Math.abs(point.elevation-previous.elevation)/seconds);
    }
    lowest=Math.min(lowest,azimuth);
    highest=Math.max(highest,azimuth);
    trajectory.push({utc:new Date(point.time).toISOString(),skyAzimuth:point.azimuth,
      azimuth,elevation:point.elevation,dopplerHz:point.doppler??null});
    previous=point;
  }
  const minTurn=Math.ceil((azMin-lowest)/360),maxTurn=Math.floor((azMax-highest)/360);
  if(minTurn>maxTurn)return {state:'azimuth-limit',path:[]};
  if(peakAzSpeed>azSpeed||peakElSpeed>elSpeed)
    return {state:'speed-limit',peakAzSpeed,peakElSpeed,path:[]};
  const turn=Math.min(maxTurn,Math.max(minTurn,Math.round((parkAz-trajectory[0].azimuth)/360)));
  const path=trajectory.map(point=>({...point,azimuth:point.azimuth+turn*360}));
  const moveSeconds=Math.max(Math.abs(path[0].azimuth-parkAz)/azSpeed,Math.abs(path[0].elevation-parkEl)/elSpeed);
  return {state:'feasible',peakAzSpeed,peakElSpeed,moveSeconds,path};
}

function utcInstant(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value))
    throw Error('Use data UTC ISO 8601 com Z nos registros do rotador.');
  const time=Date.parse(value);
  if(!Number.isFinite(time)||new Date(time).toISOString().slice(0,19)!==value.slice(0,19))
    throw Error('Data UTC inválida no registro do rotador.');
  return time;
}

export function readRotorFeedback(text){
  const rows=text.trim().split(/\r?\n/);
  if(rows.shift()!=='utc,azimuth,elevation'||rows.length<2||rows.length>20000)
    throw Error('Use o cabeçalho utc,azimuth,elevation e de 2 a 20.000 leituras.');
  let previous=-Infinity;
  return rows.map((row,index)=>{
    const [utc,...values]=row.split(',').map(value=>value.trim());
    const time=utcInstant(utc);
    if(time<=previous||values.length!==2||values.some(value=>!/^[-+]?\d+(?:\.\d+)?$/.test(value)))
      throw Error('Registro do rotador fora de ordem ou inválido na linha '+(index+2)+'.');
    const [azimuth,elevation]=values.map(Number);
    if(!Number.isFinite(azimuth)||azimuth< -360||azimuth>720||!Number.isFinite(elevation)||elevation< -90||elevation>180)
      throw Error('Posição inválida no registro do rotador na linha '+(index+2)+'.');
    previous=time;
    return {utc,time,azimuth,elevation};
  });
}

export function checkRotorFeedback(plan,feedback,{azimuthTolerance,elevationTolerance,maxGapSeconds}){
  if(plan?.mode!=='offline'||plan.state!=='feasible'||!Array.isArray(plan.path)||
    plan.path.length<2||plan.path.length>10000)
    throw Error('Abra um plano de rotador viável exportado pela Estação.');
  const {azMin,azMax,elMin,elMax}=plan.limits??{};
  if(![azMin,azMax,elMin,elMax].every(Number.isFinite)||azMin< -360||azMax>720||
    azMin>=azMax||azMax-azMin>720||elMin<0||elMax>180||elMin>=elMax)
    throw Error('Limites mecânicos inválidos no plano do rotador.');
  if(![azimuthTolerance,elevationTolerance,maxGapSeconds].every(Number.isFinite)||
    azimuthTolerance<=0||azimuthTolerance>30||elevationTolerance<=0||elevationTolerance>30||
    maxGapSeconds<=0||maxGapSeconds>300)
    throw Error('Confira as tolerâncias de 0 a 30° e o intervalo máximo de até 300 s.');
  const path=plan.path.map(point=>({time:utcInstant(point?.utc),azimuth:point?.azimuth,elevation:point?.elevation}));
  const start=path[0].time,end=path.at(-1).time;
  if(start!==utcInstant(plan.startUtc)||end!==utcInstant(plan.losUtc)||
    path.some(({time,azimuth,elevation},index)=>!Number.isFinite(azimuth)||azimuth<azMin||azimuth>azMax||
      !Number.isFinite(elevation)||elevation<elMin||elevation>elMax||(index&&time<=path[index-1].time)))
    throw Error('A trajetória não corresponde à janela UTC ou ao curso do plano.');
  let segment=0,previous=start,maximumGap=0,violations=0,outsideTravel=0,excluded=0;
  const readings=[],gaps=[];
  const recordGap=(from,to)=>{
    const seconds=(to-from)/1000;
    maximumGap=Math.max(maximumGap,seconds);
    if(seconds>maxGapSeconds)gaps.push({startUtc:new Date(from).toISOString(),endUtc:new Date(to).toISOString(),seconds});
  };
  for(const {time,utc,azimuth,elevation} of feedback){
    if(time<start||time>end){excluded++;continue;}
    while(segment<path.length-2&&time>path[segment+1].time)segment++;
    const a=path[segment],b=path[segment+1],fraction=(time-a.time)/(b.time-a.time);
    const targetAzimuth=a.azimuth+fraction*(b.azimuth-a.azimuth);
    const targetElevation=a.elevation+fraction*(b.elevation-a.elevation);
    const azimuthError=azimuth-targetAzimuth,elevationError=elevation-targetElevation;
    const withinTolerance=Math.abs(azimuthError)<=azimuthTolerance&&Math.abs(elevationError)<=elevationTolerance;
    const withinTravel=azimuth>=azMin&&azimuth<=azMax&&elevation>=elMin&&elevation<=elMax;
    if(!withinTolerance)violations++;
    if(!withinTravel)outsideTravel++;
    recordGap(previous,time);
    previous=time;
    readings.push({utc,azimuth,elevation,targetAzimuth,targetElevation,azimuthError,elevationError,withinTolerance,withinTravel});
  }
  recordGap(previous,end);
  const complete=readings.length>=2&&gaps.length===0;
  const state=!complete?'incomplete':violations||outsideTravel?'outside-limits':'within-limits';
  const metrics=key=>readings.length?{
    maximum:readings.reduce((max,row)=>Math.max(max,Math.abs(row[key])),0),
    rms:Math.sqrt(readings.reduce((sum,row)=>sum+row[key]**2,0)/readings.length)
  }:null;
  return {state,complete,thresholds:{azimuthTolerance,elevationTolerance,maxGapSeconds},
    window:{startUtc:plan.startUtc,endUtc:plan.losUtc},maximumGap,violations,outsideTravel,excluded,
    azimuthError:metrics('azimuthError'),elevationError:metrics('elevationError'),gaps,readings};
}
