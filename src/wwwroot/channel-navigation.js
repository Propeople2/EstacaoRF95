import {analyzeVor,navigationEnvelope} from './vor.js';
import {analyzeIls,ilsChannels} from './ils.js';

const channels={VOR:{min:108,max:117.95},'ILS LOC':ilsChannels.loc,'ILS GS':ilsChannels.gs};
export const navigationModes=Object.keys(channels);

export function checkNavigationChannel(mode,rate,frequencyHz){
  const band=channels[mode];
  if(!band||rate<40000||frequencyHz<band.min*1e6||frequencyHz>band.max*1e6)
    throw Error('Use um canal centrado na faixa de '+mode+' com pelo menos 40 kS/s.');
}

export function readNavigationBlock(previous,{mode,rate,frequencyHz,segment,first,end,iq}){
  checkNavigationChannel(mode,rate,frequencyHz);
  const contiguous=previous?.end===first&&previous.mode===mode&&previous.segment===segment&&
    previous.rate===rate&&previous.frequencyHz===frequencyHz;
  const tail=contiguous?previous.tail:new Int8Array();
  const joined=new Int8Array(tail.length+iq.length);
  joined.set(tail);joined.set(iq,tail.length);
  const window=Math.ceil(rate*.5),origin=first-tail.length/2,frames=[];
  let index=0;
  while(index+window<=joined.length/2){
    const slice=joined.subarray(2*index,2*(index+window));
    const frame={firstSample:origin+index,endSampleExclusive:origin+index+window};
    try{
      const envelope=navigationEnvelope({iq:slice,rate,frequency:frequencyHz/1e6},frequencyHz,mode==='VOR'?15500:3000);
      Object.assign(frame,mode==='VOR'?analyzeVor(envelope):analyzeIls(envelope));
      frame.label=frame.valid?(mode==='VOR'?'Radial '+frame.radial.toFixed(1)+'°':'DDM '+frame.ddm.toFixed(3)):'Sem sinal válido';
    }catch(error){frame.valid=false;frame.label=error.message;}
    frames.push(frame);index+=window;
  }
  return {state:{mode,rate,frequencyHz,segment,end,tail:joined.slice(index*2)},result:{mode,segment,first,end,frames,
    missingBefore:previous?Math.max(0,first-previous.end):0,accepted:frames.filter(f=>f.valid).length,text:frames.map(f=>f.label).join(' · ')}};
}
