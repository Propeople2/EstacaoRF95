// Select a complete slot without touching the audio recorder or retuning.
// Times are estimates from the host clock at the start of contiguous I/Q.
import {weakBand152} from './weak-evidence127.js';
const limit=4000000;
export function slotSeconds152(rate,center){
  if(!Number.isInteger(rate)||rate<12000||rate*7.5>limit)return 4;
  const half=rate/2e6;
  return [center-half,center,center+half].some(weakBand152)?(rate*15<=limit?31:16):4;
}
export function slotClip152(s){
  const {history:h,captureInfo:i,targets126:targets,slotOrigin152:origin}=s;
  if(!h||!i||!origin||!weakBand152(targets?.length?targets[0].hz/1e6:i.frequency))return;
  const rate=i.rate;
  if(origin.rate!==rate||origin.center!==i.frequency||!Number.isFinite(origin.ms))return;
  const endMs=origin.ms+(h.end-origin.first)*1000/rate;
  for(const period of [15000,7500]){
    const pairs=period*rate/1000;
    if(!Number.isInteger(pairs)||pairs>limit)continue;
    const utc=(Math.floor(endMs/period)-1)*period;
    const start=origin.first+Math.round((utc-origin.ms)*rate/1000);
    if(start<Math.max(h.first,origin.first)||start+pairs>h.end)continue;
    return {iq:h.read(start,start+pairs),time:new Date(utc).toISOString(),firstSample:start};
  }
}
