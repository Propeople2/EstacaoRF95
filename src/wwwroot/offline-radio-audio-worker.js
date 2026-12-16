import {prepareOfflineAudio} from './offline-radio-audio.js';

self.onmessage=async ({data:{buffer,options}})=>{
  try{
    const {audio,facts}=await prepareOfflineAudio(buffer,options);
    self.postMessage({audio,facts},[audio]);
  }catch(error){self.postMessage({error:error.message});}
};
