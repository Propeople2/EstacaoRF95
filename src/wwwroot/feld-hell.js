import {openAudioPcm} from './sstv.js';

// A 2.5 character/s Feld-Hell line has 17.5 columns/s and 14 half-dots per column.
export function readFeldHell(buffer,hz,phase){
  const pcm=openAudioPcm(buffer,60,2);
  if(!Number.isFinite(hz)||hz<250||hz+250>=pcm.rate/2||!Number.isInteger(phase)||phase<0||phase>13)
    throw Error('Confira a frequência do tom, a taxa do WAV e a fase vertical (0–13).');
  const cells=Math.floor(pcm.frames*245/pcm.rate),width=Math.floor(cells/14);
  if(width<2)throw Error('WAV curto demais para duas colunas Feld-Hell.');
  const amplitude=new Float32Array(width*14);
  for(let cell=0;cell<amplitude.length;cell++){
    const start=Math.round(cell*pcm.rate/245),end=Math.round((cell+1)*pcm.rate/245);
    let re=0,im=0;
    for(let i=start;i<end;i++){
      const theta=2*Math.PI*hz*(i-start)/pcm.rate,s=pcm.sample(i);
      re+=s*Math.cos(theta);im+=s*Math.sin(theta);
    }
    amplitude[cell]=2*Math.hypot(re,im)/(end-start);
  }
  const sorted=amplitude.slice().sort(),floor=sorted[Math.floor(sorted.length*.05)],peak=sorted[Math.floor(sorted.length*.98)];
  if(peak-floor<.012||peak<floor*1.6)throw Error('Tom sem contraste suficiente para formar uma fita.');
  const pixels=new Uint8Array(width*14),threshold=(floor+peak)/2;
  for(let col=0;col<width;col++)for(let dot=0;dot<14;dot++){
    pixels[(13-(dot+phase)%14)*width+col]=amplitude[14*col+dot]>threshold?0:255;
  }
  return {width,pixels};
}