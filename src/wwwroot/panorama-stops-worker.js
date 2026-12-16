import {measurePanorama} from './panorama-stops.js';
self.onmessage=({data})=>{
  try{self.postMessage({result:measurePanorama(data.capture,data.plan)});}
  catch(error){self.postMessage({error:error.message});}
};