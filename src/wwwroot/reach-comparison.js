
const fail=msg=>{throw Error(msg)};
export function snapshot(x,kind){
  const valid=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
  const label=v=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=256&&!/[\x00-\x1f]/.test(v);
  if(!x||x.schema!=='rf95-reach-1'||x.kind!==kind||!['air','sea'].includes(kind)||
     !valid(x.lat,-90,90)||!valid(x.lon,-180,180)||!label(x.source)||!label(x.antenna)||!label(x.setup)||
     !['HackRF One','Pluto','Arquivo'].includes(x.receiver)||!Number.isInteger(x.seconds)||!valid(x.seconds,1,86400)||
     !Array.isArray(x.sectors)||x.sectors.length!==12)fail('Confira o tipo de mapa, a estação, a antena, o ajuste e a duração de 1 a 86400 segundos.');
  const sectors=x.sectors.map((row,i)=>{
    const {azimuth,step,points,targets,p90,maximum}=row||{};
    if(azimuth!==30*i||step!==30||!Number.isSafeInteger(points)||!Number.isSafeInteger(targets)||
       !(points>=targets&&targets>=0)||(points===0?targets!==0||p90!==null||maximum!==null:
       !targets||!valid(maximum,0,11000)||!valid(p90,0,maximum)||(points<10&&p90!==maximum)))
       fail('Setor inválido em '+30*i+'°.');
    return {azimuth,step,points,targets,p90,maximum};
  });
  if(!sectors.some(s=>s.points))fail('Sem posições para comparar.');
  const {schema,lat,lon,source,antenna,setup,receiver,seconds}=x;
  return {schema,kind,lat,lon,source,antenna,setup,receiver,seconds,sectors};
}
export function difference(a,b){
  if(a.antenna.toLowerCase()===b.antenna.toLowerCase())fail('Indique antenas diferentes.');
  if(['lat','lon','kind','receiver','setup','seconds'].some(k=>a[k]!==b[k])||
      (a.source==='Demonstração')!==(b.source==='Demonstração'))fail('Estação, modo de demonstração, receptor, ajustes ou duração incompatíveis.');
  return a.sectors.map((s,i)=>{
    const t=b.sectors[i],both=s.points&&t.points;
    return [s.azimuth+'°',s.points,t.points,s.p90,t.p90,both?t.p90-s.p90:null,s.maximum,t.maximum,both?t.maximum-s.maximum:null];
  });
}
