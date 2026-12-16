import {decodeMfskPictureWave,scanMfskPicturesWave} from './mfsk-picture.js';
import {demodulate,wav} from './signal.js';

self.onmessage=async ({data:{buffer,options,scan,iq}})=>{
  try{
    if(iq)buffer=wav(demodulate({iq:new Int8Array(buffer),rate:iq.rate},iq.mode,
      {offsetHz:iq.offsetHz,bandwidth:7900,channelWidth:10000}));
    if(scan){
      self.postMessage({scan:scanMfskPicturesWave(buffer,options,progress=>self.postMessage({progress}))});
      return;
    }
    const result=decodeMfskPictureWave(buffer,options);
    result.wav.bytes=buffer.byteLength;
    const digest=await crypto.subtle.digest('SHA-256',buffer);
    result.wav.sha256=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
    self.postMessage({result},[result.pixels.buffer]);
  }catch(error){self.postMessage({error:error.message});}
};
