import {liveReceiver,measureLiveBlock} from './live-receiver.js';

let receiver;
self.addEventListener('message',({data})=>{
  try{
    const {rate,iq,primary,dual,secondary}=data;
    receiver??=liveReceiver(rate);
    const result=measureLiveBlock(receiver,iq,primary,dual,secondary);
    const {audio,right}=result.audio;
    self.postMessage({result},right?[audio.buffer,right.buffer]:[audio.buffer]);
  }catch(error){
    self.postMessage({error:error.message});
  }
});
