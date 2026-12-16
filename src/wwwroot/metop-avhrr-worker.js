import {openMetopCadu} from './metop-avhrr.js';

self.onmessage=({data:{bytes,recover}})=>{
  try{
    const product=openMetopCadu(bytes,recover);
    self.postMessage({product},[product.bytes.buffer]);
  }catch(error){self.postMessage({error:error.message});}
};
