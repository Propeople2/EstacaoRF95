// ETSI EN 300 401 §14.8.1. The 70 four-of-eight masks are numbered in
// increasing binary order, with the most significant bit at b=0.
const masks=[];
for(let mask=0;mask<256;mask++){
  if(mask.toString(2).replaceAll('0','').length===4)masks.push(mask);
}
const quarters=[-768,-384,1,385],fftLength=2048;

export function dabTiiFrame([real,imag],shift){
  const levels=Array.from({length:24},(_,subId)=>Array.from({length:8},(_,bit)=>{
    const copies=quarters.map(base=>{
      const a=(fftLength+base+2*subId+48*bit+shift)%fftLength,b=(a+1)%fftLength;
      return Math.max(0,real[a]*real[b]+imag[a]*imag[b]);
    }).sort((a,b)=>a-b);
    // A carrier pair must appear in at least three of the four replicas.
    return copies[1];
  }));
  const background=levels.flat().sort((a,b)=>a-b);
  const floor=Math.max(fftLength,background[Math.floor(background.length*.75)]);
  const detections=[],ambiguous=[];
  for(const [subId,comb] of levels.entries()){
    const peak=Math.max(...comb);
    if(peak<16*floor)continue;
    const threshold=Math.max(8*floor,peak/8);
    const active=comb.map(level=>level>=threshold);
    const mainId=masks.indexOf(active.reduce((mask,on)=>(mask<<1)|Number(on),0));
    if(mainId<0){
      if(active.filter(Boolean).length>4)ambiguous.push(subId);
      continue;
    }
    const weaker=Math.min(...comb.filter((_,i)=>active[i]));
    const stronger=Math.max(floor,...comb.filter((_,i)=>!active[i]));
    if(weaker<4*stronger)continue;
    detections.push({mainId,subId,contrastDb:10*Math.log10(weaker/stronger)});
  }
  return {detections,ambiguous};
}

export function summarizeDabTii(frames){
  const byId=new Map(),ambiguous=new Set();
  for(const {detections,ambiguous:combs} of frames){
    for(const subId of combs)ambiguous.add(subId);
    for(const {mainId,subId,contrastDb} of detections){
      const key=mainId*24+subId;
      if(!byId.has(key))byId.set(key,{mainId,subId,matches:0,contrastDb});
      const transmitter=byId.get(key);
      transmitter.matches++;
      transmitter.contrastDb=Math.min(transmitter.contrastDb,contrastDb);
    }
  }
  const transmitters=[...byId.values()].filter(t=>t.matches>=2).sort((a,b)=>b.matches-a.matches||a.subId-b.subId);
  return {frames:frames.length,transmitters,ambiguousSubIds:[...ambiguous].sort((a,b)=>a-b)};
}

export function readDabTiiLocations(text){
  const data=JSON.parse(text);
  if(data?.format!=='estacao-rf95-dab-tii-locations'||data.version!==1||
      typeof data.source!=='string'||!data.source.trim()||data.source.length>200||
      !Array.isArray(data.transmitters)||data.transmitters.length>4096)
    throw Error('Use um catálogo TII JSON versão 1 com uma fonte identificada.');
  const entries=new Map();
  for(const row of data.transmitters){
    const {ensemble,mainId,subId,latitude,longitude,name}=row??{};
    if(!Number.isInteger(ensemble)||ensemble<0||ensemble>65535||
        !Number.isInteger(mainId)||mainId<0||mainId>69||!Number.isInteger(subId)||subId<0||subId>23||
        !Number.isFinite(latitude)||Math.abs(latitude)>90||!Number.isFinite(longitude)||Math.abs(longitude)>180||
        typeof name!=='string'||!name.trim()||name.length>120)
      throw Error('O catálogo TII contém um identificador ou coordenadas inválidas.');
    const key=ensemble+':'+mainId+':'+subId;
    if(entries.has(key))throw Error('O catálogo TII contém uma identificação duplicada.');
    entries.set(key,{ensemble,mainId,subId,name,latitude,longitude});
  }
  return {source:data.source,entries};
}
