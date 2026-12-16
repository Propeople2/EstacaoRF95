import {inspectModulation,modulationMinimumPairs,modulationMaximumPairs} from './modulation-inspector.js';
import {decodeG3ruhIq} from './g3ruh.js';

self.onmessage=({data})=>{
  try{
    const {iq,rate}=data,count=Math.min(iq.length/2,modulationMaximumPairs);
    const start=Math.floor((iq.length/2-count)/2);
    const hypothesis=count>=modulationMinimumPairs?
      inspectModulation({iq:iq.subarray(start*2,(start+count)*2),rate,firstSample:start}):{family:'Desconhecida',reason:'Trecho curto'};
    let decoderIssue=null,decoded=null;
    if(rate<32000||data.width<24000)decoderIssue='AX.25 G3RUH requer 24 kHz de largura e pelo menos 32 kS/s';
    else{
      try{decoded=decodeG3ruhIq({iq,rate},0,{clockSearch:true});}
      catch(error){decoderIssue=error.message;}
    }
    self.postMessage({hypothesis:hypothesis.family,reason:hypothesis.reason,analyzed:count,
      packets:decoded?.packets.map(p=>({source:p.source,fcs:p.fcs}))??[],decoderIssue,rejected:decoded?.rejectedFcs??0});
  }catch(error){self.postMessage({error:error.message});}
};
