import {scanTelevision136} from './tv-scan136.js';
import {inspectOfdmPrefix} from './ofdm-prefix.js';
import {acquireTmcc} from './tv-tmcc.js';
self.onmessage=({data:{kind,iq,options}})=>{
  try{
    const result=kind==='scan'?scanTelevision136(iq,options.rate,progress=>self.postMessage({progress})):kind==='timing'?inspectOfdmPrefix({iq,...options},options.size,options.prefix):acquireTmcc(iq,options);
    self.postMessage({result});
  }catch(e){self.postMessage({error:e.message});}
};
