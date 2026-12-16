import {prefixCoherent} from './tv-ofdm-transform.js';
import {inspectOfdmPrefix} from './ofdm-prefix.js';
import {acquireTmcc} from './tv-tmcc.js';

// Search the loaded recording. No tuner state or station catalogue is used.
export function scanTelevision136(iq,rate,progress=()=>{}){
  if(!(iq instanceof Int8Array)||iq.length%2||!Number.isFinite(rate)||rate<6e6)return {reason:'rate'};
  const candidates=[];
  for(const mode of [3,2,1]){
    const raw=rate*.000252*2**(mode-1),size=Math.round(raw);
    if(size>8192||Math.abs(raw-size)>.01)continue;
    for(const guard of [8,16,4,32]){
      const prefix=Math.round(raw/guard);
      if(Math.abs(raw/guard-prefix)<=.01)candidates.push({mode,guard,size,prefix});
    }
  }
  if(!candidates.length)return {reason:'rate'};
  const pairs=iq.length/2;
  let checked=0,borders=0,short=0;
  for(const item of candidates){
    const {mode,size,prefix}=item,period=size+prefix;
    progress({...item,step:++checked,total:candidates.length});
    if(pairs<204*period){short++;continue;}
    const tryWindow=count=>inspectOfdmPrefix({iq:iq.subarray(0,2*count),rate},size,prefix);
    const match=tryWindow(Math.min(196608,pairs))||(pairs>196608&&tryWindow(Math.min(5000000,pairs)));
    if(!match)continue;
    borders++;
    const first=match.firstSample;
    if(pairs-first<204*period){short++;continue;}
    const tmcc=acquireTmcc(iq,{first,mode,size,prefix,rate,residualHz:match.residualHz});
    if(!tmcc)continue;
    const phase=2*Math.PI*match.residualHz*size/rate;
    let coherent=0;
    for(let s=0;s<204;s++){
      if(prefixCoherent(iq,first+(tmcc.symbol+s)*period,size,prefix,phase))coherent++;
    }
    return {checked,borders,...item,tmcc,coherent,match:{first,method:match.method,blocks:match.blocksConfirmed,
      confirmed:match.confirmed,spacing:match.spacingHz,offset:match.residualHz}};
  }
  return {checked,borders,reason:short===checked?'short':borders?'parity':'timing'};
}
