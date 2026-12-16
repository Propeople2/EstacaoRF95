import {measureReference} from './frequency-reference.js';
import {analyzeSpectrum,spectralSampleCount} from './spectrum-analyzer.js';
import {clamp} from './signal.js';

function components(iq,rate,offset){
  const samples=iq.length/2, omega=2*Math.PI*offset/rate;
  let dI=0,dQ=0,pI=0,pQ=0,mI=0,mQ=0,weight=0,clipped=0;
  for(let index=0;index<samples;index++){
    const i=iq[index*2],q=iq[index*2+1];
    if(i===127||i===-128)clipped++;
    if(q===127||q===-128)clipped++;
    const window=.5-.5*Math.cos(2*Math.PI*index/(samples-1));
    const re=i*window/128,im=q*window/128;
    const c=Math.cos(omega*index),s=Math.sin(omega*index);
    dI+=re; dQ+=im;
    pI+=re*c+im*s; pQ+=im*c-re*s;
    mI+=re*c-im*s; mQ+=im*c+re*s;
    weight+=window;
  }
  return {dcI:dI/weight,dcQ:dQ/weight,mainI:pI/weight,mainQ:pQ/weight,
    imageI:mI/weight,imageQ:mQ/weight,clipped};
}

const magnitude=(i,q)=>Math.hypot(i,q);
const level=(i,q)=>20*Math.log10(Math.max(1e-8,magnitude(i,q)));

export function correctIqBalance(capture,options){
  const reading=measureReference(capture,options);
  const {spectrum,observedHz,binHz}=reading;
  const offset=observedHz-spectrum.centerHz;
  if(Math.abs(offset)<8*binHz||Math.abs(offset)>capture.rate*.44)
    throw new Error('Escolha uma portadora de referência a pelo menos oito bins do centro e dentro dos 88% centrais do I/Q.');
  const first=spectrum.firstSample-(capture.firstSample??0);
  const count=spectralSampleCount(spectrum.length,spectrum.count);
  const selected=capture.iq.subarray(first*2,(first+count)*2);
  const {dcI,dcQ,mainI,mainQ,imageI,imageQ,clipped}=components(selected,capture.rate,offset);
  if(clipped>selected.length*.001)throw new Error('Reduza o ganho. A calibração precisa de uma portadora sem saturação digital.');
  const wanted=magnitude(mainI,mainQ),mirror=magnitude(imageI,imageQ);
  const rejection=level(mainI,mainQ)-level(imageI,imageQ);
  if(mirror>wanted*.5)throw new Error('A imagem está a menos de 6 dB da referência. Use uma única portadora de bancada.');
  const noise=Math.max(-100,level(mainI,mainQ)-reading.marginDb);
  const identifiable=level(imageI,imageQ)-noise>=6;
  const denominator=wanted*wanted;
  const kI=identifiable?(imageI*mainI-imageQ*mainQ)/denominator:0;
  const kQ=identifiable?(imageI*mainQ+imageQ*mainI)/denominator:0;
  const inv=128/(1-kI*kI-kQ*kQ);
  const output=new Int8Array(selected.length);
  let outputClips=0;
  for(let index=0;index<output.length;index+=2){
    const re=selected[index]/128-dcI,im=selected[index+1]/128-dcQ;
    const i=Math.round(((1-kI)*re-kQ*im)*inv);
    const q=Math.round(((1+kI)*im-kQ*re)*inv);
    if(i>127||i<-128)outputClips++;
    if(q>127||q<-128)outputClips++;
    output[index]=clamp(i,-128,127);output[index+1]=clamp(q,-128,127);
  }
  const corrected=components(output,capture.rate,offset);
  const correctedRejection=level(corrected.mainI,corrected.mainQ)-level(corrected.imageI,corrected.imageQ);
  const after=analyzeSpectrum({...capture,iq:output,firstSample:spectrum.firstSample},
    {size:spectrum.length,windows:spectrum.count,windowId:'hann',detector:'average',units:'spectrum',position:0});
  return {output,first,count,observedHz,imageHz:spectrum.centerHz-offset,dcI,dcQ,kI,kQ,identifiable,rejection,
    correctedRejection,outputClips,before:spectrum,after};
}
