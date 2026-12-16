import {classifyContent146} from './audio-content146.js';

self.onmessage=async({data:{audio,rate}})=>{
  try{self.postMessage(await classifyContent146(audio,rate));}
  catch{self.postMessage({error:true});}
};
