import {weakUsbWave} from './channel-weak.js';
self.onmessage=({data:{buffer,rate,offsetHz,usbFilter}})=>{
  try{
    const wave=weakUsbWave(new Int8Array(buffer),rate,offsetHz,usbFilter);
    self.postMessage({wave},[wave]);
  }catch(error){self.postMessage({error:error.message});}
};
