import {scanBleAdvertising} from './ble-advertising.js';

self.onmessage=({data})=>{
  try{self.postMessage({result:scanBleAdvertising({iq:new Int8Array(data.buffer),rate:data.rate,center:data.center},data.channel,data.phy)});}
  catch(error){self.postMessage({error:error.message});}
};
