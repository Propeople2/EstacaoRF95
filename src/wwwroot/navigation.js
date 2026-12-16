const radians=Math.PI/180;
const degrees=180/Math.PI;

export function coordinates(point){
  return Number.isFinite(point?.latitude)&&Math.abs(point.latitude)<=90&&
    Number.isFinite(point?.longitude)&&Math.abs(point.longitude)<=180;
}

export function stationRange(station,target){
  if(!coordinates(station)||!coordinates(target))return null;
  const from=station.latitude*radians,to=target.latitude*radians;
  const lon=(target.longitude-station.longitude)*radians;
  const a=Math.sin((to-from)/2)**2+Math.cos(from)*Math.cos(to)*Math.sin(lon/2)**2;
  const distance=Math.asin(Math.sqrt(Math.max(0,Math.min(1,a))))*2*3440.065;
  const bearing=distance>1e-6?(Math.atan2(Math.sin(lon)*Math.cos(to),
    Math.cos(from)*Math.sin(to)-Math.sin(from)*Math.cos(to)*Math.cos(lon))*degrees+360)%360:null;
  return {distance,bearing};
}

export function reachSectors(station,tracks,sectorCount=12){
  const step=360/sectorCount;
  const sectors=Array.from({length:sectorCount},()=>({distances:[],targets:new Set()}));
  for(const track of tracks){
    const id=track.icao??track.mmsi;
    if(!id)continue;
    const positions=track.trail?.length?track.trail:[track];
    for(const point of positions){
      const relative=stationRange(station,point);
      if(relative?.bearing==null)continue;
      const index=Math.floor((relative.bearing+step/2)/step)%sectorCount;
      sectors[index].targets.add(id);
      sectors[index].distances.push(relative.distance);
    }
  }
  return sectors.map(({distances,targets},index)=>{
    distances.sort((a,b)=>a-b);
    return {azimuth:index*step,step,targets:targets.size,points:distances.length,maximum:distances.at(-1)??null,
      p90:distances.length?distances[Math.ceil(.9*distances.length)-1]:null};
  });
}

export function appendPosition(route,position){
  if(!coordinates(position))return;
  const last=route.at(-1);
  if(last&&last.latitude===position.latitude&&last.longitude===position.longitude&&
    last.feet===position.feet&&last.knots===position.knots)return;
  route.push(position);
  if(route.length>120)route.shift();
}

export function followReports(reports,field){
  const tracks=new Map();
  for(let report of reports){
    const id=String(report[field]??'').trim();
    if(!id)continue;
    const prior=tracks.get(id);
    if(field==='mmsi'){
      // AIS sentinels and omitted values must not reuse a previous motion report.
      report={...report,course:Number.isFinite(report.course)&&report.course>=0&&report.course<360?report.course:null,
        knots:Number.isFinite(report.knots)&&report.knots>=0&&report.knots<=102.2?report.knots:null,
        speedAtLeast:report.knots===102.2};
    }
    const trail=prior?.trail??[];
    if(Array.isArray(report.trail))
      for(const entry of report.trail.slice(-120)){
        if(!coordinates(entry))continue;
        appendPosition(trail,{latitude:entry.latitude,longitude:entry.longitude,
          feet:Number.isFinite(entry.feet)?entry.feet:null,knots:Number.isFinite(entry.knots)?entry.knots:null});
      }
    const point={latitude:report.latitude,longitude:report.longitude,feet:report.feet??null,knots:report.knots??null};
    appendPosition(trail,point);
    const last=trail.at(-1);
    const frames=Number.isInteger(report.frames)&&report.frames>0?report.frames:1;
    tracks.set(id,{...prior,...report,[field]:id,latitude:last?.latitude,longitude:last?.longitude,
      frames:(prior?.frames??0)+frames,trail});
  }
  return [...tracks.values()];
}

function samePosition(a,b){
  return a.latitude===b.latitude&&a.longitude===b.longitude&&
    (a.feet??null)===(b.feet??null)&&(a.knots??null)===(b.knots??null);
}

function joinedTrail(a,b){
  const current=Array.isArray(a)?a:[];
  const incoming=Array.isArray(b)?b:[];
  if(!incoming.length)return current;
  for(let start=0;start+incoming.length<=current.length;start++){
    if(incoming.every((point,index)=>samePosition(current[start+index],point)))return current;
  }
  let overlap=Math.min(current.length,incoming.length);
  while(overlap&&!incoming.slice(0,overlap).every((point,index)=>samePosition(current[current.length-overlap+index],point)))
    overlap--;
  return [...current,...incoming.slice(overlap)].slice(-120);
}

export function mergeTracks(previous,incoming,identity){
  const tracks=new Map(previous.map(track=>[track[identity],track]));
  let changed=false;
  for(const next of incoming){
    const key=next[identity],old=tracks.get(key);
    if(!old){tracks.set(key,next);changed=true;continue;}
    const trail=joinedTrail(old.trail,next.trail),last=trail.at(-1);
    const updated=Object.fromEntries(Object.entries(next).filter(([field,value])=>
      value!=null&&!['trail','count','frames','latitude','longitude','time'].includes(field)));
    if(identity==='mmsi'){
      for(const key of ['course','knots','speedAtLeast'])if(Object.hasOwn(next,key))updated[key]=next[key];
    }
    const differs=Object.entries(updated).some(([field,value])=>value!==old[field]);
    if(trail===old.trail&&!differs)continue;
    const {count,...original}=old;
    const frames=(old.frames??count??1)+(next.frames??next.count??1);
    tracks.delete(key);
    tracks.set(key,{...original,...updated,latitude:last?.latitude,longitude:last?.longitude,frames,trail});
    changed=true;
  }
  return changed?[...tracks.values()].slice(-500):previous;
}
