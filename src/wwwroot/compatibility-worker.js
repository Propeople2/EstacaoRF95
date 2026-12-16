import {radioChecks} from './radio-references.js';
import {readThor} from './thor.js';
import {readDomino} from './dominoex.js';
import {runRadioCheck} from './radio-compatibility.js';
import {compatibilityCases,runCompatibility,readCompatibilityCapture} from './compatibility.js';
import {weatherChecks,runWeatherCheck} from './weather-compatibility.js';
import {evaluateReference} from './reference-library.js';
import {describeChain,measureChainInput} from './chain-diagnostics.js';

self.addEventListener('message',async ({data:{selected,check,token,reference}})=>{
  if(reference){
    try{self.postMessage({referenceResult:evaluateReference(reference.capture,reference.example)});}
    catch(error){self.postMessage({error:error.message});}
    return;
  }
  if(check){
    try{
      const input=await measureChainInput(check.capture);
      let result;
      try{result=readCompatibilityCapture(check);}
      catch(error){
        const {iq,...capture}=check.capture;
        result={capture:{...capture,pairs:iq.length/2},decoder:check.decoder,expected:check.expected,
          parameters:{},protocol:null,observed:'',detected:false,passed:null,error:error.message};
      }
      const {protocol,detected,passed,error}=result;
      self.postMessage({check:{...result,diagnostic:{input,protocol,requestedOptions:check.options,
        ...describeChain(input,protocol,detected,passed,error)}}});
    }
    catch(error){self.postMessage({error:error.message});}
    self.postMessage({done:true});
    return;
  }
  for(const item of compatibilityCases){
    if(selected&&selected!==item.id)continue;
    try{
      let buffer;
      if(item.file){
        const response=await fetch(new URL('./fixtures/'+item.file,import.meta.url),{cache:'no-store'});
        if(!response.ok)throw Error('Referência local indisponível: '+item.file);
        buffer=await response.arrayBuffer();
        if(item.reference?.sha256){
          const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',buffer));
          const actual=Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');
          if(actual!==item.reference.sha256)throw Error('SHA-256 divergente da gravação de referência.');
        }
      }
      const radio=radioChecks.some(c=>c.id===item.id);
      if(item.family==='domino'||item.family==='thor'){
        const begin=performance.now(),thor=item.family==='thor';
        const wav=await new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
        const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',wav)),b=>b.toString(16).padStart(2,'0')).join('');
        if(digest!==item.wavHash)throw Error('O WAV descompactado diverge da referência.');
        const read=thor?readThor:readDomino,options={profile:item.profile,reverse:item.reverse,centerHz:1000};
        const decoded=read(wav,options);
        new Uint8Array(wav,44).fill(0);
        const silent=read(wav,options);
        const passed=decoded.primary===(thor?'RF95 ':'Teste RF95! '.repeat(3))&&decoded.secondary===(thor?'LAB':'LAB '.repeat(3))&&silent.characters===0;
        self.postMessage({result:{...item,passed,actual:decoded.primary.trim()+' / '+decoded.secondary.trim()+' · '+silent.characters+' no silêncio',
          elapsedMs:Math.round(performance.now()-begin)}});
      }else if(radio||weatherChecks.some(c=>c.id===item.id)){
        const begin=performance.now();
        const result=radio?await runRadioCheck(item,buffer,token):await runWeatherCheck(item.id,buffer,token);
        self.postMessage({result:{...item,...result,elapsedMs:Math.round(performance.now()-begin)}});
      }else self.postMessage({result:runCompatibility(item.id,buffer)});
    }catch(error){
      self.postMessage({result:{...item,passed:false,actual:error.message}});
    }
  }
  self.postMessage({done:true});
});


