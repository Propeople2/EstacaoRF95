import {sensorEvidence127} from './sensor-evidence127.js';
self.onmessage=async({data:{token,...c}})=>{
  try{self.postMessage(await sensorEvidence127({...c,authorized:true},token));}
  catch{self.postMessage([{name:'rtl_433',confirmed:false,detail:'Falha na análise local.'}]);}
};
