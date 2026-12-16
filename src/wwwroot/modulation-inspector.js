import {analogModulation} from './analog-modulation.js';
import {estimateEnvelopeBaud,estimateFskBaud} from './inspection.js';
import {measureLinearChirp} from './chirp-measurement.js';
import {inspectOfdmPrefix} from './ofdm-prefix.js';
import {analyzePhaseTiming,inspectSquareQam,phaseTimingInput} from './phase-timing.js';

export const modulationMaximumPairs=65536;
export const modulationMinimumPairs=2048;
export const modulationClasses=['OOK/ASK','FSK/GFSK','PSK','QAM','Chirp','OFDM','Desconhecida'];

function envelopeEvidence(input,timing){
  const magnitudes=new Float32Array(input.iq.length/2);
  for(let index=0;index<magnitudes.length;index++){
    magnitudes[index]=Math.hypot(input.iq[index*2],input.iq[index*2+1]);
  }
  magnitudes.sort();
  const quantile=p=>magnitudes[Math.floor(p*(magnitudes.length-1))];
  const low=quantile(.1),high=quantile(.9),separation=high-low;
  const lowSpread=quantile(.25)-low,highSpread=high-quantile(.75);
  const contrast=low/high;
  let intermediate=0;
  for(const magnitude of magnitudes){
    if(magnitude>low+separation*.32&&magnitude<high-separation*.32)intermediate++;
  }
  const middleFraction=intermediate/magnitudes.length;
  if(contrast>.62||lowSpread>separation*.20||highSpread>separation*.18||middleFraction>.14)return null;
  return {family:'OOK/ASK',variant:contrast<.25?'OOK compatível':'ASK de dois níveis',
    evidence:{baud:timing.baud,intervalAgreement:timing.matched/timing.intervals,lowHighRatio:contrast,
      lowSpread,highSpread,middleFraction}};
}

export function inspectModulation(input){
  const {iq,rate}=input,pairs=iq?.length/2;
  if(!(iq instanceof Int8Array)||!Number.isInteger(pairs)||pairs<modulationMinimumPairs||pairs>modulationMaximumPairs||
      !Number.isFinite(rate)||rate<=0)throw new Error('Selecione entre 2.048 e 65.536 pares I/Q de 8 bits.');

  let energy=0,re=0,im=0,clipped=0;
  for(let k=0;k<pairs;k++){
    const i=iq[k*2],q=iq[k*2+1];
    energy+=i*i+q*q;
    if(i<=-127||i>=127||q<=-127||q>=127)clipped++;
    if(k+1<pairs){
      re+=i*iq[k*2+2]+q*iq[k*2+3];
      im+=i*iq[k*2+3]-q*iq[k*2+2];
    }
  }
  const quality={pairs,rmsCounts:Math.sqrt(energy/pairs),clippedFraction:clipped/pairs,
    lag1Coherence:energy?Math.hypot(re,im)/energy:0};
  const candidates=[];
  const unknown=reason=>({family:'Desconhecida',variant:null,confidence:'Abstenção',quality,candidates,reason});
  if(quality.rmsCounts<7)return unknown('Nível insuficiente');
  if(quality.clippedFraction>.03)return unknown('Saturação acima de 3%');

  const cyclic=inspectOfdmPrefix(input);
  if(cyclic)candidates.push({family:'OFDM',variant:'Prefixo cíclico',evidence:{
    usefulPairs:cyclic.size,guardPairs:cyclic.prefix,coherence:cyclic.peak,
    backgroundCoherence:cyclic.median,confirmed:cyclic.confirmed,checked:cyclic.checked}});
  if(quality.lag1Coherence>=.64){
    const duration=pairs/rate*1000;
    const chirp=duration>=2&&duration<=2000?measureLinearChirp(input,0,duration):null;
    if(chirp?.classification)candidates.push({family:'Chirp',variant:chirp.classification,
      evidence:{r2:chirp.r2,slopeHzPerSecond:chirp.slope,spanHz:chirp.span,validFraction:chirp.validFraction}});
    const envelope=estimateEnvelopeBaud(input,0,pairs);
    const amplitude=envelope?envelopeEvidence(input,envelope):null;
    if(amplitude)candidates.push(amplitude);
    const fsk=estimateFskBaud(input);
    if(fsk)candidates.push({family:'FSK/GFSK',variant:'Dois estados de frequência',
      evidence:{baud:fsk.baud,lowHz:fsk.lowHz,highHz:fsk.highHz,intervalAgreement:fsk.matched/fsk.intervals}});
    const clockInput=phaseTimingInput(input,0,(pairs+.5)/rate),maximumBaud=Math.min(200000,rate/8);
    const psk=analyzePhaseTiming(clockInput,maximumBaud);
    if(psk)candidates.push({family:'PSK',variant:psk.family,
      evidence:{baud:psk.baud,carrierHz:psk.carrierHz,clockMarginDb:psk.marginDb,
        secondMoment:psk.strength2,fourthMoment:psk.strength4,symbols:psk.bins}});
    else{
      const qam=inspectSquareQam(clockInput,maximumBaud);
      if(qam)candidates.push({family:'QAM',variant:qam.family,evidence:{
        baud:qam.baud,carrierHz:qam.carrierHz,clockMarginDb:qam.marginDb,
        normalizedEvm:qam.evm,occupiedPoints:qam.occupied,symbols:qam.symbols}});
    }
  }
  if(candidates.length===0&&Number.isFinite(input.referenceHz))candidates.push(...analogModulation(input));
  if(candidates.length!==1)return unknown(candidates.length?'Evidências concorrentes':'Evidência insuficiente para as classes disponíveis');
  const [{family,variant}]=candidates;
  return {family,variant,confidence:'Evidência consistente',quality,candidates,reason:null};
}
