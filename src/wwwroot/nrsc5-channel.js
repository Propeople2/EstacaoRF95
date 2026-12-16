import {complexMixer} from './complex-resampler.js';

export const nrsc5Rate=1488375;
export const nrsc5InputLimit=36000000;
export const nrsc5MaxSamples=rate=>Math.min(nrsc5InputLimit,12*rate);
export const nrsc5ChannelFits=(rate,offsetHz=0)=>Number.isInteger(rate)&&
  rate>=nrsc5Rate&&rate<=20000000&&Number.isFinite(offsetHz)&&Math.abs(offsetHz)+320000<=rate/2;

export function prepareNrsc5Channel(iq,rate,offsetHz){
  const count=iq.length/2;
  if(!(iq instanceof Int8Array)||!Number.isInteger(count)||count<rate||count>nrsc5MaxSamples(rate)||
    !nrsc5ChannelFits(rate,offsetHz))
    throw Error('A sintonia NRSC-5 e as bandas laterais precisam caber no recorte compatível.');
  if(rate===nrsc5Rate&&offsetHz===0)return Uint8Array.from(iq,value=>value+128);
  const convert=nrsc5Mixer(rate,offsetHz);
  const result=new Uint8Array(2*Math.floor(count*nrsc5Rate/rate));
  convert(iq,0,count,result,0,result.length/2);
  return result;
}

export async function prepareNrsc5File(file,rate,offsetHz){
  const count=file.size/2;
  if(!Number.isInteger(count)||!nrsc5ChannelFits(rate,offsetHz)||count<rate||count>12*rate)
    throw Error('Use um recorte CI8 de 1 a 12 segundos com o canal NRSC-5 dentro da janela.');
  const frames=Math.floor(count*nrsc5Rate/rate);
  const result=new Uint8Array(2*frames);
  const convert=nrsc5Mixer(rate,offsetHz);
  const radius=Math.ceil(rate/180000),block=131072;
  for(let first=0;first<frames;first+=block){
    const end=Math.min(frames,first+block);
    const startPair=Math.max(0,Math.floor(first*rate/nrsc5Rate)-radius);
    const endPair=Math.min(count,Math.floor((end-1)*rate/nrsc5Rate)+radius+1);
    const iq=new Int8Array(await file.slice(2*startPair,2*endPair).arrayBuffer());
    if(iq.length!==2*(endPair-startPair))throw Error('O arquivo I/Q ficou incompleto durante a leitura.');
    if(rate===nrsc5Rate&&offsetHz===0){
      for(let n=first;n<end;n++){
        result[2*n]=iq[2*(n-startPair)]+128;
        result[2*n+1]=iq[2*(n-startPair)+1]+128;
      }
    }else convert(iq,startPair,count,result,first,end);
  }
  return result;
}

const nrsc5Mixer=(rate,offsetHz)=>complexMixer(rate,offsetHz,nrsc5Rate,320000,Math.ceil(rate/180000),128);
