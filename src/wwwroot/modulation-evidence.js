import {fskShape} from './fsk-shape.js';
import {longConstellation} from './phase-timing.js';
import {inspectModulation,modulationMinimumPairs,modulationMaximumPairs} from './modulation-inspector.js';
import {analogModulation} from './analog-modulation.js';
import {fftSpectrum} from './signal.js';
import {decode as readAprs} from './aprs.js';

// A sinusoid can produce periodic zero crossings, but its instantaneous
// frequency rarely dwells on either plateau of a two-state discriminator.
function fskDwell(iq,rate,{lowHz,highHz,baud}){
  const span=highHz-lowHz;
  if(!(span>0&&baud>0))return 0;
  const n=Math.max(1,Math.floor(rate/(4*baud)));
  let phase=0,count=0,hits=0;
  for(let k=2;k<iq.length;k+=2){
    const a=iq[k-2],b=iq[k-1],x=iq[k],y=iq[k+1];
    phase+=Math.atan2(y*a-x*b,x*a+y*b);
    if((k/2)%n===0){
      const hz=phase*rate/(2*Math.PI*n);
      if(Math.min(Math.abs(hz-lowHz),Math.abs(hz-highHz))<span*.16)hits++;
      phase=0;count++;
    }
  }
  return count?hits/count:0;
}

// Describes one isolated channel, without using a label, dial preset or service database.
// Scores are ranking weights, not calibrated probabilities or decoder confidence.
export function modulationEvidence(capture){
  const {iq,rate}=capture??{},metrics={},hypotheses=[];
  const abstain=reason=>({hypotheses,unknown:true,metrics:{...metrics,reason}});
  if(!(iq instanceof Int8Array)||iq.length%2||iq.length<modulationMinimumPairs*2||
    !Number.isFinite(rate)||rate<8000||rate>20000000)return abstain('Amostra CI8 curta ou taxa inválida.');
  const offset=Math.max(0,Math.floor((iq.length/2-modulationMaximumPairs)/2));
  const samples=iq.subarray(offset*2,2*(offset+modulationMaximumPairs)),pairs=samples.length/2;
  const input={iq:samples,rate};
  const inspection=inspectModulation(input);
  Object.assign(metrics,inspection.quality,{rate,offset,durationMs:pairs*1000/rate});
  if(metrics.rmsCounts<7||metrics.clippedFraction>.03)return abstain(inspection.reason);
  const add=(name,score,reason)=>hypotheses.push({name,score,reason});
  const done=()=>{
    hypotheses.sort((a,b)=>b.score-a.score);
    if(!hypotheses.length)return abstain('Sem evidência suficiente de uma modulação isolada.');
    if(hypotheses.length>1&&hypotheses[0].score-hypotheses[1].score<.12)
      return abstain('Duas ou mais hipóteses competem neste trecho.');
    return {hypotheses,metrics,unknown:false};
  };
  // The frame decoder can require more than the short classification window.
  // Audio tones seen through an FM discriminator can otherwise mimic direct FSK.
  if(rate>=24000&&iq.length/2>=rate*.08&&metrics.lag1Coherence>.75){
    const window=iq.subarray(0,2*Math.min(1000000,Math.ceil(rate*.8)));
    const result=readAprs({iq:window,rate});
    if(result.accepted>0){
      metrics.validFcs=result.accepted;
      metrics.afskPairs=window.length/2;
      add('AFSK',.98,'AFSK 1200 em FM com FCS AX.25 válido.');
      add('FM',.62,'A portadora FM transporta os tons de áudio.');
      return done();
    }
  }
  let amplitude=0;
  for(let i=0;i<samples.length;i+=2)amplitude+=Math.sqrt(samples[i]**2+samples[i+1]**2);
  const cv=Math.sqrt(Math.max(0,(metrics.rmsCounts*pairs/amplitude)**2-1));
  metrics.envelopeCv=cv;
  let shapedFsk=null;
  for(const candidate of inspection.candidates){
    const {family,variant,evidence}=candidate;
    if(family==='FSK/GFSK'){
      metrics.fskDwell=fskDwell(samples,rate,evidence);
      if(metrics.fskDwell<.68){
        if(metrics.fskDwell>=.55)shapedFsk=evidence;
        continue;
      }
      metrics.baud=evidence.baud;
      add('FSK',.84,'Dois estados de frequência com cadência regular. GFSK também é possível.');
    }else if(family==='PSK'&&cv<.35){
      metrics.baud=evidence.baud;
      add('PSK',.85,'Temporização e agrupamento de fase compatíveis com '+variant+'.');
    }else if(family==='OFDM'&&cv>.16)add('OFDM',.87,'Prefixo cíclico recorrente em blocos sucessivos.');
    else if(family==='QAM')add('QAM',.82,'Constelação e relógio compatíveis com '+variant+'.');
    else if(family==='Chirp')add('Chirp',.83,'Variação linear da frequência ao longo do trecho.');
    else if(family==='OOK/ASK')add('OOK/ASK',.82,'Dois níveis de envelope com temporização regular.');
  }
  if(metrics.lag1Coherence>.55&&cv<.52&&!hypotheses.some(h=>!['PSK','QAM'].includes(h.name))){
    const fit=longConstellation(samples,rate);
    if(fit){
      const qam=fit.family.endsWith('-QAM');
      metrics.constellation=fit;metrics.baud=fit.baud;
      hypotheses.length=0;
      add(fit.family,.88,(qam?'Constelação e relógio compatíveis com ':'Temporização e agrupamento de fase compatíveis com ')+fit.family+'.');
    }
  }
  if(metrics.lag1Coherence>.76&&cv<.25&&!hypotheses.some(h=>h.name!=='FSK')){
    const fit=fskShape(samples,rate);
    if(fit){
      metrics.fskShape=fit;metrics.baud=fit.baud;
      hypotheses.length=0;
      add(fit.family,.86,fit.family==='GFSK'?'Transições suaves compatíveis com filtragem gaussiana.':'Dois níveis estáveis com transições rápidas no relógio de símbolos.');
    }
  }
  if(hypotheses.length)return done();
  if(metrics.lag1Coherence<.4)return abstain('Baixa coerência entre amostras. Ruído ou banda inadequada.');
  const size=Math.min(16384,2**Math.floor(Math.log2(pairs))),binHz=rate/size;
  const power=fftSpectrum(samples,size,Math.floor((pairs-size)/2),true);
  const floor=Float64Array.from(power).sort()[size/2];
  let peak=0,total=0;
  for(let i=0;i<size;i++){
    if(power[i]>power[peak])peak=i;
    total+=Math.max(0,power[i]-floor*4);
  }
  if(!total||power[peak]<floor*25)return abstain('Sem pico distinto do fundo espectral.');
  let left=0,right=0,carrier=0,lo=0,hi=size-1;
  const guard=Math.max(3,Math.ceil(70/binHz));
  for(let i=0,sum=0;i<size;i++){
    const v=Math.max(0,power[i]-floor*4);
    sum+=v;
    if(sum<total*.01)lo=i;
    if(sum<total*.99)hi=i;
    if(i<peak-guard)left+=v;
    else if(i>peak+guard)right+=v;
    else carrier+=v;
  }
  const hz=(peak-size/2)*binHz,share=carrier/total,symmetry=Math.min(left,right)/Math.max(left,right,1e-30);
  const widthHz=Math.max(1,hi-lo)*binHz;
  Object.assign(metrics,{peakOffsetHz:hz,binHz,widthHz,carrierFraction:share,sidebandBalance:symmetry});
  if(binHz>120&&(share>.9||widthHz<12*binHz))return abstain('Resolução insuficiente. Recorte o canal e reduza a taxa.');
  if(share>.48&&share<.99&&symmetry>.62&&cv>.105&&cv<.48&&widthHz<20000){
    add('AM',.8,'Portadora dominante, envelope variável e bandas laterais equilibradas.');
  }else if(share>.95&&widthHz<2000&&Math.abs(hz)>2*binHz&&(cv<.15||cv>.5)){
    add('CW',.72,'Portadora estreita compatível com CW. Não comprova código Morse.');
  }else if(cv<.15&&share<.91&&widthHz>500&&widthHz<rate*.8){
    // Isolated phase reversals in an oversampled digital stream can broaden
    // its spectrum even though continuous FM cannot explain the jumps.
    let jumps=0,isolated=0;
    // Smooth FM can cross 90° per sample, but rarely jumps beyond 135°
    // for just one sample between two small phase increments.
    let before=false,possible=false;
    for(let k=2;k<samples.length;k+=2){
      const dot=samples[k]*samples[k-2]+samples[k+1]*samples[k-1];
      const cross=Math.abs(samples[k+1]*samples[k-2]-samples[k]*samples[k-1]);
      if(dot<0)jumps++;
      if(possible&&dot>cross)isolated++;
      possible=before&&dot < -cross;
      before=dot>cross;
    }
    metrics.isolatedPhaseJumps=isolated;
    if(isolated>Math.max(6,pairs*.005)||(jumps>2&&widthHz<rate*.12&&Math.abs(hz)<rate*.12))
      return abstain('Saltos de fase incompatíveis com a largura medida.');
    const wide=widthHz>=30000;
    // A smoothly changing phase alone does not separate speech FM from
    // filtered FSK. Require a resolved spectral line or abstain on this case.
    // On a very narrow signal, a 70 Hz guard can collect a large part
    // of a smooth FSK lobe. Require a distinct line within that guard.
    const lineFraction=power[peak]/total;
    metrics.lineFraction=lineFraction;
    if(!wide&&(share<.1||widthHz<2000&&lineFraction<share*.55)){
      if(shapedFsk){
        metrics.baud=shapedFsk.baud;
        add('FSK',.68,'Relógio e dois estados com transições graduais. GFSK possível.');
        return done();
      }
      return abstain('Envelope estável, sem evidência para separar FM estreita de FSK.');
    }
    if(!wide||rate>=160000){
      add(wide?'WFM':'FM',.74,'Envelope quase constante e largura espectral estimada em '+Math.round(widthHz)+' Hz.');
      if(widthHz>=20000&&widthHz<=40000)add(wide?'FM':'WFM',.68,'Largura intermediária. Confira o desvio com mais áudio.');
    }
  }else if(cv>.15&&share<.48){
    const ssb=analogModulation({...input,referenceHz:0}).find(x=>x.family==='SSB');
    if(ssb)add('SSB',.69,ssb.variant+'. Confirme a referência da portadora.');
  }
  return done();
}





