import {decodeDstarHeader,dstarPackedBits,scanDstarHeaders,dstarAudioRate,inspectDstarAudio} from './dstar.js';
import {readAudioPcm} from './sstv.js';
import {fmDiscriminatorAudio} from './fm-baseband.js';

self.onmessage=({data})=>{
  try{
    const bytes=new Uint8Array(data.bytes);
    if(data.selection){
      const {rate,frequency,offsetHz,firstSample,samples}=data.selection;
      const {audio,delaySeconds}=fmDiscriminatorAudio({iq:new Int8Array(data.bytes),rate,
        center:Math.round(frequency*1e6)-offsetHz},offsetHz,dstarAudioRate);
      const result=inspectDstarAudio(audio);
      Object.assign(result,{format:'iq',selection:data.selection,duration:samples/rate,headers:result.headers.map(row=>{
        const seconds=row.audioSeconds+delaySeconds;
        return {...row,audioSeconds:seconds,sourceSample:firstSample+Math.round(seconds*rate)};
      })});
      self.postMessage({result});
    }else if(data.audio)self.postMessage({result:inspectDstarAudio(readAudioPcm(data.bytes,60,dstarAudioRate).samples)});
    else if(data.aligned){
      if(bytes.length!==83)throw new Error('O cabeçalho alinhado usa 83 bytes e ignora os quatro bits finais de preenchimento.');
      const header=decodeDstarHeader(dstarPackedBits(bytes,660));
      self.postMessage({result:{headers:[{...header,bit:0,polarity:'Alinhada',syncErrors:null}],bits:660,checked:1,truncated:0,limited:false}});
    }else self.postMessage({result:scanDstarHeaders(dstarPackedBits(bytes))});
  }catch(error){self.postMessage({error:error.message});}
};
