import {fftSpectrum} from './signal.js';

export function createSweepFrame(start,end,size=2048){
  const firstHz=start*1e6,lastHz=end*1e6,scale=size/(lastHz-firstHz);
  const values=Array(size).fill(null),centersHz=Array(size).fill(null),widthsHz=Array(size).fill(null),covered=Array(size).fill(false);
  function add(center,width,level){
    const left=center-width/2,right=center+width/2;
    if(left>=lastHz||right<=firstHz||!Number.isFinite(level))return;
    const first=Math.max(0,Math.ceil((left-firstHz)*scale-.5));
    const end=Math.min(size,Math.ceil((right-firstHz)*scale-.5));
    for(let bin=first;bin<end;bin++)covered[bin]=true;
    if(center<firstHz||center>=lastHz)return;
    const index=Math.min(size-1,Math.floor((center-firstHz)*scale));
    covered[index]=true;
    if(values[index]!==null&&values[index]>=level)return;
    values[index]=level;centersHz[index]=center;widthsHz[index]=width;
  }
  return {values,centersHz,widthsHz,covered,add};
}

export function measurePlutoSweepWindow(capture,frame){
  const count=capture.iq.length/2,fftSize=1024;
  const guard=Math.ceil(capture.rate*.008);
  const remaining=count-guard,blocks=3;
  if(remaining<blocks*fftSize)throw new Error('O Pluto retornou um trecho curto depois dos 8 ms de acomodação.');
  const spectra=Array.from({length:blocks},(_,block)=>fftSpectrum(capture.iq,fftSize,
    guard+Math.floor((remaining-fftSize)*block/(blocks-1))));
  const binHz=capture.rate/fftSize;
  const centerHz=Math.round(capture.frequency*1e6);
  for(let bin=135;bin<889;bin++){
    const offset=bin-fftSize/2;
    if(Math.abs(offset)<=2)continue;
    const [a,b,c]=spectra.map(data=>data[bin]);
    const median=a+b+c-Math.min(a,b,c)-Math.max(a,b,c);
    frame.add(centerHz+offset*binHz,binHz,median);
  }
}
