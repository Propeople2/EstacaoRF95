import {fftSpectrum} from './signal.js';

export const beaconSampleLimit=12_000_000;

export function detectBeaconEchoes({iq,rate,centerHz,offsetHz,widthHz,marginDb,minimumMs,mergeMs}){
  if(!(iq instanceof Int8Array)||iq.length%2!==0||iq.length>beaconSampleLimit*2||
    !Number.isInteger(rate)||rate<8000||rate>20e6||!Number.isInteger(centerHz)||
    !Number.isInteger(offsetHz)||!Number.isInteger(widthHz)||widthHz<100||widthHz>25000||
    Math.abs(offsetHz)+widthHz/2>rate*.45||!Number.isFinite(marginDb)||marginDb<3||marginDb>50||
    !Number.isFinite(minimumMs)||minimumMs<20||minimumMs>5000||!Number.isFinite(mergeMs)||mergeMs<0||mergeMs>500)
    throw new Error('Configure um canal dentro do I/Q, limiar a partir de 3 dB e uma duração mínima válida.');
  const fft=2**Math.ceil(Math.log2(Math.max(512,rate*.020,8*rate/widthHz)));
  if(fft>16384)throw new Error('Recorte e decime o canal no Estúdio DSP para estudar essa banda estreita.');
  const size=iq.length/2,blockCount=Math.floor(size/fft);
  if(blockCount<12)throw new Error('Separe pelo menos 12 janelas completas para estimar o fundo temporal.');
  const binHz=rate/fft,frameMs=1000*fft/rate;
  const left=Math.ceil((offsetHz-widthHz/2)/binHz+fft/2),right=Math.floor((offsetHz+widthHz/2)/binHz+fft/2);
  const normalization=fft*3*(fft-1)/8;
  const frames=[];
  for(let block=0;block<blockCount;block++){
    const firstSample=block*fft;
    const values=fftSpectrum(iq,fft,firstSample,true);
    let power=0,maxBin=left;
    for(let bin=left;bin<=right;bin++){
      power+=values[bin];
      if(values[bin]>values[maxBin])maxBin=bin;
    }
    const rail=iq.subarray(firstSample*2,(firstSample+fft)*2).some(value=>value===127||value===-128);
    frames.push({firstSample,seconds:(firstSample+fft/2)/rate,
      level:power>0?10*Math.log10(power/normalization):null,
      peakHz:power>0?centerHz+(maxBin-fft/2)*binHz:null,rail});
  }
  const levels=frames.flatMap(frame=>!frame.rail&&Number.isFinite(frame.level)?[frame.level]:[]).sort((a,b)=>a-b);
  const floor=levels.length>=Math.max(4,blockCount*.25)?levels[Math.floor((levels.length-1)*.25)]:null;
  const threshold=floor===null?null:floor+marginDb;
  const candidates=[];
  let event=null;
  const close=()=>{
    if(!event)return;
    if(event.activeFrames*frameMs>=minimumMs)candidates.push({start:frames[event.first].firstSample,
      end:frames[event.last].firstSample+fft,activeFrames:event.activeFrames,peak:frames[event.peak]});
    event=null;
  };
  if(threshold!==null)for(const [index,frame] of frames.entries()){
    if(event&&(frame.rail||(index-event.last-1)*frameMs>mergeMs))close();
    if(frame.rail||!Number.isFinite(frame.level)||frame.level<threshold)continue;
    if(!event)event={first:index,last:index,peak:index,activeFrames:0};
    event.last=index;event.activeFrames++;
    if(frame.level>frames[event.peak].level)event.peak=index;
  }
  close();
  return {rate,centerHz,offsetHz,widthHz,binHz,fft,frameMs,floor,threshold,frames,candidates,
    analyzedPairs:blockCount*fft,clippedFrames:frames.filter(frame=>frame.rail).length};
}
