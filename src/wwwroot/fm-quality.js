import {demodulate,receiverChannelFilter} from './signal.js';
import {createRdsMonitor} from './rds.js';

const reject=reason=>({score:0,audible:false,reason,station:''});

// Signed, interleaved I/Q. Both center and target are MHz. This ranks short
// listening previews, not field strength, broadcast identity or genre.
export function evaluateFM(capture,frequencyMHz=capture?.frequency){
  const {iq,rate,frequency}=capture??{};
  if(!(iq instanceof Int8Array)||!Number.isFinite(rate)||rate<200000||
    !Number.isFinite(frequency)||!Number.isFinite(frequencyMHz))
    return reject('Confira a amostra e a taxa de WFM.');
  const offsetHz=Math.round((frequencyMHz-frequency)*1e6);
  if(Math.abs(offsetHz)+95000>rate/2)return reject('Canal na borda. Centralize a frequência.');
  const pairs=Math.min(Math.floor(iq.length/2),Math.floor(rate*1.6),8000000);
  if(pairs<rate*.08)return reject('Aguarde pelo menos 80 ms de I/Q.');
  const {intermediateRate}=receiverChannelFilter(rate,'WFM');
  const rds=pairs>=rate*.20?createRdsMonitor(intermediateRate):null;
  let count=0,sum=0,rough=0,previous=0;
  // The discriminator in signal.js produces 0.6 times phase advance.
  // A mistuned carrier shifts its mean. Hiss causes rapid fluctuations.
  const scale=intermediateRate/(2*Math.PI*.6);
  const {audio,sampleRate}=demodulate({rate,iq:iq.subarray(0,pairs*2)},'WFM',{
    channelWidth:180000,offsetHz,bandwidth:15000,deemphasis:75,
    multiplexSink(x){
      if(rds)rds.push(x);
      sum+=x;
      if(count++)rough+=(x-previous)**2;
      previous=x;
    }
  });
  const bias=Math.abs(scale*sum/count);
  if(bias>42000)return reject('Portadora fora do centro do canal.');
  const hiss=scale*Math.sqrt(rough/count);
  if(hiss>28000)return reject('Predomínio de ruído na demodulação.');

  // Skip filter startup. Remove DC in each 15 ms slice. Demand recurring
  // activity so that a single click cannot make a silent carrier pass.
  const size=Math.round(sampleRate*.015);
  const levels=[];
  for(let start=size;start+size<=audio.length;start+=size){
    let first=0,second=0;
    for(let i=start;i<start+size;i++){
      first+=audio[i];second+=audio[i]*audio[i];
    }
    levels.push(scale*Math.sqrt(Math.max(0,second/size-(first/size)**2)));
  }
  levels.sort((a,b)=>a-b);
  const voice=levels[Math.floor(levels.length*.6)];
  if(!(voice>260))return reject('Sem áudio útil neste trecho.');
  const contrast=voice/Math.max(150,hiss);
  if(contrast<.19)return reject('Áudio fraco em relação ao ruído.');
  const id=rds?.read().station;
  const station=id?(id.service.trim()||'PI '+id.pi):'';
  const score=Math.round(35+25*Math.min(1,Math.log2(1+contrast)/4)+15*Math.min(1,voice/6000)
    +15*(1-bias/42000)+(id?10:0));
  return {score,audible:true,station,pi:id?.pi||'',reason:id?'Áudio WFM e RDS confirmado.':'Áudio WFM provável. Sem identificação RDS.'};
}
