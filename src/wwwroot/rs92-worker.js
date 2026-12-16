import {readRs92Bytes,readRs92Audio,rs92AudioRate} from './rs92.js';
import {readAudioPcm} from './sstv.js';
import {fmDiscriminatorAudio} from './fm-baseband.js';
import {parseRs92SatelliteStates,solveRs92Position} from './rs92-navigation.js';
import {solveRs92Rinex} from './rs92-rinex.js';

import {sessionRs92} from './rs92-session.js';
let stream;
self.onmessage=({data:{buffer,format,selection,frames,text}})=>{
  try{
    let result;
    if(format==='session-start'){
      stream=sessionRs92(selection);self.postMessage({ack:true});return;
    }
    if(format==='session-push'){
      stream.push(new Int8Array(buffer));self.postMessage({ack:true});return;
    }
    if(format==='session-end'){result=stream.finish(selection);stream=null;}
    else if(format==='position'&&!text.trimStart().startsWith('{')){
      result=solveRs92Rinex(frames,text);
    }else if(format==='position'){
      const states=parseRs92SatelliteStates(text);
      const {source,gpsWeek,gpsMinusUtcSeconds,frame}=states;
      result={states:{source,gpsWeek,gpsMinusUtcSeconds,frame},
        positions:frames.map(frame=>solveRs92Position(frame,states))};
    }else if(format==='bytes')result=readRs92Bytes(new Uint8Array(buffer));
    else if(format==='wav')result=readRs92Audio(readAudioPcm(buffer,90,rs92AudioRate).samples);
    else if(format==='iq'){
      const {rate,offsetHz,frequencyHz,firstSample}=selection;
      const {audio,delaySeconds}=fmDiscriminatorAudio(
        {iq:new Int8Array(buffer),rate,center:frequencyHz},offsetHz,rs92AudioRate);
      result=readRs92Audio(audio);
      for(const frame of result.frames)
        frame.sourceSample=firstSample+Math.round((frame.sample/rs92AudioRate+delaySeconds)*rate);
      Object.assign(result,{format,selection});
    }else throw Error('Formato de leitura RS92 inválido.');
    self.postMessage({result});
  }catch(error){self.postMessage({error:error.message});}
};
