import {isolate126} from './channel-slice126.js';
import {modeSIQ,demodulate,fmt} from './signal.js';
import {decodeRds} from './rds.js';

// Each job owns one detached copy from the receiver ring. No microphone or device access.
function audioReading(capture,offsetHz,mode,metrics){
  const {audio,sampleRate}=demodulate({...capture,iq:capture.iq.subarray(0,Math.ceil(.32*capture.rate))},mode,{offsetHz});
  const first=Math.floor(.03*sampleRate);
  if(audio.length<=first+10)return '';
  let energy=0,peak=0;
  for(let i=first;i<audio.length;i++){
    energy+=audio[i]**2;peak=Math.max(peak,Math.abs(audio[i]));
  }
  const rms=Math.sqrt(energy/(audio.length-first));
  if(!(rms>.0001))return 'Áudio abaixo de −80 dBFS.';
  metrics.rmsDb=Number((20*Math.log10(rms)).toFixed(1));
  const text='Áudio RMS '+fmt(20*Math.log10(rms),1)+' dBFS';
  let ready=false;
  const crosses=[];
  for(let i=first+1;i<audio.length;i++){
    if(audio[i]<-peak*.25)ready=true;
    if(ready&&audio[i]>=0&&audio[i-1]<0){
      crosses.push(i-audio[i]/(audio[i]-audio[i-1]));ready=false;
    }
  }
  if(crosses.length<10)return text;
  const period=(crosses.at(-1)-crosses[0])/(crosses.length-1);
  const stable=crosses.every((x,i)=>Math.abs(x-crosses[0]-i*period)<period*.055);
  if(stable)metrics.toneHz=Math.round(sampleRate/period);
  return text+(stable?' · tom estável ≈ '+Math.round(sampleRate/period)+' Hz':'');
}
function analyze(capture,f,mode,metrics){
  const offsetHz=Math.round((f-capture.frequency)*1e6);
  if(Math.abs(offsetHz)>capture.rate*.45)throw Error('Fora da janela recebida.');
  const head=capture.source+' · '+fmt(f,6)+' MHz · '+Math.round(capture.iq.length*500/capture.rate)+' ms\n';
  if(Math.abs(f-1090)<.001){
    if(capture.rate<2e6)return head+'Mode S precisa de pelo menos 2 MS/s.';
    const channel=offsetHz?isolate126(capture,f,2000000):capture;
    if(!channel)return head+'Mode S fora da faixa útil. Centralize 1090 MHz.';
    const frames=modeSIQ(channel);metrics.frames=frames.length;
    return head+(frames.length?frames.length+' quadros Mode S válidos · ICAO '+[...new Set(frames.map(x=>x.icao))].slice(0,8).join(', '):'Sem quadro Mode S confirmado neste trecho.');
  }
  if(mode==="WFM"&&f>=76&&f<=108){
    if(Math.abs(offsetHz)+95000>capture.rate/2)return head+'Janela estreita para WFM. Centralize o canal ou aumente a taxa.';
    const {station,problem}=decodeRds(capture,{offsetHz});
    if(station){metrics.rdsPi=station.pi;metrics.rdsName=station.service;}
    const info=station?'RDS · PI '+station.pi+' · '+station.service+' '+station.radiotext:problem||'Sem grupo RDS confirmado neste trecho.';
    return head+info+'\nWFM · '+audioReading(capture,offsetHz,'WFM',metrics);
  }
  return head+mode+' · '+audioReading(capture,offsetHz,mode,metrics)+'\nProtocolo não confirmado.';
}
self.onmessage=({data:{capture,targets,mode}})=>{
  for(const [i,f] of targets.entries()){
    const metrics={};
    try{self.postMessage({i,text:analyze(capture,f,mode,metrics),metrics});}
    catch(error){self.postMessage({i,text:'Leitura indisponível · '+error.message});}
  }
};
