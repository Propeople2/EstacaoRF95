import {createDemodulator,receiverChannelFilter} from './signal.js';
import {readRs92Audio,rs92AudioRate} from './rs92.js';

export function sessionRs92(options){
  const fm=sessionSondeAudio(options,rs92AudioRate);
  return {push:fm.push,finish(selection){
    const audio=fm.finish(),result=readRs92Audio(audio);
    for(const f of result.frames)f.sourceSample=options.firstSample+Math.round(f.sample*options.rate/rs92AudioRate);
    return {...result,format:'iq',selection:{...selection,audioSamples:audio.length,sourceSampleEstimated:true}};
  }};
}

export function sessionSondeAudio({rate,offsetHz,firstSample,endSampleExclusive},audioRate){
  const count=endSampleExclusive-firstSample;
  if(!Number.isSafeInteger(rate)||rate<48000||rate>20000000||
     !Number.isSafeInteger(offsetHz)||Math.abs(offsetHz)+7500>rate*.45||
     !Number.isSafeInteger(firstSample)||firstSample<0||!Number.isSafeInteger(endSampleExclusive)||
     count<rate||count>90*rate)throw Error('Janela de radiossonda inválida. Use 1 a 90 s e 48 kS/s a 20 MS/s.');
  const {stride}=receiverChannelFilter(rate,'FM',{channelWidth:14000});
  const pcm=new Float32Array(Math.ceil(count*audioRate/rate));
  let weight=0,acc=0,written=0,pairs=0;
  // Integer phase in units of 1/(rate * audioRate). Preserve partial bins across parts.
  const detector=createDemodulator(rate,'FM',{channelWidth:14000,offsetHz,multiplexSink:value=>{
    let left=stride*audioRate;
    while(left>0){
      const used=Math.min(left,rate-weight);
      acc+=used*value;weight+=used;left-=used;
      if(weight===rate){pcm[written++]=acc/rate;weight=acc=0;}
    }
  }});
  return {
    push(iq){
      if(!(iq instanceof Int8Array)||!iq.length||iq.length%2||pairs+iq.length/2>count)
        throw Error('Bloco CI8 inválido ou excedente na sessão de radiossonda.');
      detector.process(iq);pairs+=iq.length/2;
    },
    finish(){
      if(pairs!==count)throw Error('Sessão de radiossonda incompleta.');
      return pcm.subarray(0,written);
    }
  };
}
