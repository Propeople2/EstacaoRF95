import {detectBeaconEchoes} from './beacon-echoes.js';

self.onmessage=({data})=>{
  try{self.postMessage({result:detectBeaconEchoes(data)});}
  catch(error){self.postMessage({error:error.message});}
};
