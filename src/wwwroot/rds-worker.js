import {decodeRds} from './rds.js';

self.addEventListener('message',({data:{capture,offsetHz}})=>{
  self.postMessage(decodeRds(capture,{offsetHz}));
});
