const positiveInteger=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const finite=value=>Number.isFinite(value)?value:null;
const label=value=>typeof value==='string'?value.trim().slice(0,80):'';

function endpoint(value){
  const address=label(value?.addr).toUpperCase();
  return /^[0-9A-F]{6}$/.test(address)?{address,type:label(value.type),status:label(value.status)}:null;
}

function frame(value){
  const vdl=value?.vdl2,avlc=vdl?.avlc;
  const from=endpoint(avlc?.src),to=endpoint(avlc?.dst);
  const type=avlc?.frame_type,frequencyHz=positiveInteger(vdl?.freq);
  const epochSeconds=positiveInteger(vdl?.t?.sec),microseconds=positiveInteger(vdl?.t?.usec);
  if(!from||!to||!['I','S','U'].includes(type)||frequencyHz<1_000_000||frequencyHz>6_000_000_000||
    epochSeconds===null||epochSeconds>=253402300800||microseconds===null||microseconds>=1_000_000)return null;
  const utc=new Date(epochSeconds*1000).toISOString().replace('.000Z','.'+String(microseconds).padStart(6,'0')+'Z');
  const signalDbfs=finite(vdl.sig_level),noiseDbfs=finite(vdl.noise_level);
  return {utc,epochSeconds,microseconds,frequencyHz,from,to,type,command:label(avlc.cmd),
    direction:label(avlc.cr),station:label(vdl.station),decoderVersion:label(vdl.app?.ver),
    index:positiveInteger(vdl.idx),burstOctets:positiveInteger(vdl.burst_len_octets),
    headerBitsFixed:positiveInteger(vdl.hdr_bits_fixed),octetsFixed:positiveInteger(vdl.octets_corrected_by_fec),
    signalDbfs,noiseDbfs,snrDb:signalDbfs===null||noiseDbfs===null?null:finite(signalDbfs-noiseDbfs),
    skewPpm:finite(vdl.freq_skew)};
}

function xngAvlc(value){
  const {body,signal,decode}=value;
  const details=body?.details,control=details?.control;
  const from=endpoint({...details?.src,type:details?.src?.kind}),to=endpoint({...details?.dst,type:details?.dst?.kind});
  const type={info:'I',supervisory:'S',unnumbered:'U'}[control?.type];
  const frequencyHz=positiveInteger(value.frequency_hz),skewHz=finite(signal?.freq_skew_hz);
  if(decode?.crc_ok!==true||!from||!to||!type||frequencyHz<1_000_000||frequencyHz>6_000_000_000)return null;
  return {utc:null,epochSeconds:null,microseconds:null,format:'xng',frequencyHz,from,to,type,
    command:label(control.kind),direction:'',station:label(value.source?.station?.id),decoderVersion:label(value.source?.app?.version),
    index:positiveInteger(value.source?.channel?.index),burstOctets:null,headerBitsFixed:null,octetsFixed:positiveInteger(decode.fec_corrected),
    signalDbfs:finite(signal?.rssi_db),noiseDbfs:null,snrDb:finite(signal?.snr_db),skewPpm:skewHz===null?null:skewHz/frequencyHz*1e6};
}

export function readVdl2Log(text){
  const frames=[],seen=new Set();
  let invalid=0,duplicates=0,omitted=0,ignored=0;
  const accept=value=>{
    const xng=value?.mode==='vdl2';
    if(xng&&value.body?.type==='acars'){ignored++;return;}
    const row=xng?xngAvlc(value):frame(value);
    if(!row){invalid++;return;}
    const key=xng?JSON.stringify(value):JSON.stringify([row.station,row.utc,row.frequencyHz,row.index,row.from.address,row.to.address,row.type,row.command]);
    if(seen.has(key)){duplicates++;return;}
    if(frames.length>=20000){omitted++;return;}
    seen.add(key);
    frames.push(row);
  };
  if(Array.isArray(text))text.forEach(accept);
  else{
    const input=text.replace(/^\ufeff/,'').trim();
    let object;
    try{object=JSON.parse(input);}catch{}
    if(Array.isArray(object))object.forEach(accept);
    else if(object!==undefined)accept(object);
    else for(const line of input.split(/\r?\n/)){
      if(!line.trim())continue;
      try{accept(JSON.parse(line));}catch{invalid++;}
    }
  }
  if(frames.every(row=>row.utc))frames.sort((a,b)=>a.epochSeconds-b.epochSeconds||a.microseconds-b.microseconds||a.frequencyHz-b.frequencyHz);
  const channels=[...new Set(frames.map(row=>row.frequencyHz))].sort((a,b)=>a-b);
  return {frames,channels,invalid,duplicates,omitted,ignored};
}
