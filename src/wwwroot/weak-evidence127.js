import {weakUsbWave,weakSlotSeconds} from './channel-weak.js';

const bands=[[1.8,2],[3.5,4],[5.25,5.45],[7,7.3],[10.1,10.15],[14,14.35],[18.068,18.168],
  [21,21.45],[24.89,24.99],[28,29.7],[50,54],[144,148],[430,450]];
export const weakBand152=frequency=>bands.some(([low,high])=>Number.isFinite(frequency)&&frequency>=low&&frequency<=high);
// These ranges select tests only. Only validated messages from the local decoder count.
export async function weakEvidence127(c,token){
  const {iq,frequency,rate,time}=c||{};
  if(!weakBand152(frequency))return [];
  const rows=[];
  const started=performance.now();
  const epoch=typeof time==='string'&&/(Z|[+-]\d\d:\d\d)$/i.test(time)?Date.parse(time):NaN;
  for(const name of ['FT8','FT4']){
    const seconds=weakSlotSeconds[name],period=seconds*1000;
    const fail=detail=>rows.push({name,confirmed:false,detail});
    if(!(iq instanceof Int8Array)||iq.length%2||!iq.length||!Number.isFinite(rate)||rate<12000||rate>20000000){
      fail('Requer CI8 a partir de 12 kS/s.');continue;
    }
    if(iq.length/2<Math.round(seconds*rate)){
      fail('Trecho curto. Use '+seconds+' s completos e alinhados em UTC.');continue;
    }
    if(!Number.isFinite(epoch)){fail('Horário UTC da primeira amostra indisponível.');continue;}
    // A 15-second capture can contain FT4 only in its second half.
    // Bound the local work and preserve the timestamp of the successful slot.
    for(let slot=0;slot<2;slot++){
      const utc=(Math.ceil(epoch/period)+slot)*period;
      const start=Math.round((utc-epoch)*rate/1000),end=start+Math.round(seconds*rate);
      if(end>iq.length/2){fail('Sem janela UTC completa de '+seconds+' s.');break;}
      if(!token){fail('Decodificador local sem sessão.');break;}
      try{
        const body=weakUsbWave(iq.subarray(2*start,2*end),rate,0);
        const response=await fetch('/api/decode/weak/'+name,{method:'POST',body,headers:{'X-RF95-Token':token}});
        if(!response.ok){fail(response.status===409?'Decodificador ocupado.':'Decodificador local indisponível.');break;}
        const decoded=await response.json();
        if(!Array.isArray(decoded))throw Error('format');
        const valid=decoded.filter(x=>x&&typeof x.text==='string'&&x.text.trim()&&x.text.length<=160&&
          Number.isInteger(x.score)&&Number.isFinite(x.seconds)&&Number.isFinite(x.audioHz)&&x.audioHz>0&&x.audioHz<6000);
        if(!valid.length&&slot===0&&performance.now()-started<3500&&
          Math.round((utc+period-epoch)*rate/1000)+Math.round(seconds*rate)<=iq.length/2)continue;
        const stamp=new Date(utc).toISOString();
        rows.push({name,confirmed:valid.length>0,utc:stamp,detail:stamp+' · '+(valid.length?
          valid.length+' mensagem(ns) · '+valid.slice(0,3).map(x=>x.text.trim()).join(' / '):'Sem mensagem válida.')});
      }catch{fail('Falha no preparo USB ou na leitura local.');}
      break;
    }
  }
  return rows;
}
