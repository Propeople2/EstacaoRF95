import {analyzeVor,navigationEnvelope} from './vor.js';
import {analyzeIls,ilsChannels} from './ils.js';

self.onmessage=({data})=>{
  const {iq,rate,frequency,tunedHz,kind}=data;
  try{
    const ils=ilsChannels[kind];
    const envelope=navigationEnvelope({...data,iq:new Int8Array(iq)},tunedHz,ils?3200:15500);
    const result=ils?analyzeIls(envelope):analyzeVor(envelope);
    self.postMessage({result:{...result,kind,seconds:envelope.seconds,tunedHz,rate,
      envelopeRate:envelope.rate,railPercent:envelope.railPercent,centerHz:Math.round(frequency*1e6)}});
  }catch(error){self.postMessage({error:error.message});}
};
