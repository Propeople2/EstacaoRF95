import {compareListening} from './listening-comparison.js';

self.onmessage=({data:{capture,profiles}})=>{
  try{
    const result=compareListening(capture,profiles);
    self.postMessage({result},result.tracks.map(track=>track.buffer));
  }catch(error){self.postMessage({error:error.message});}
};
