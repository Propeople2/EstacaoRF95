import {searchCa} from './gps-ca.js';

self.onmessage=({data:{iq,prn,offset,rate,loHz,withProfile}})=>{
  try{
    self.postMessage({result:searchCa(new Int8Array(iq),prn,offset,rate,loHz,withProfile)});
  }catch(error){
    self.postMessage({error:error.message});
  }
};
