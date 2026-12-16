import {fftSpectrum} from './signal.js';
import {analyzeSpectrum,frequencyAt,fftReadout} from './spectrum-analyzer.js';

export const fftSize=2048;
const hannEnergy=3*(fftSize-1)/8;
const toDb=value=>value>0?10*Math.log10(value):null;

export function integrateSpectrum(capture,position,limit){
  const {iq,rate,frequency}=capture;
  const samples=Math.floor(iq.length/2);
  const blocks=Math.min(Math.floor(samples/fftSize),limit);
  if(blocks<1)throw new Error('Abra uma captura com pelo menos 2.048 pares I/Q.');
  const used=blocks*fftSize;
  const start=Math.round(position*(samples-used));
  const total=new Float64Array(fftSize);
  for(let block=0;block<blocks;block++){
    const power=fftSpectrum(iq,fftSize,start+block*fftSize,true);
    for(let bin=0;bin<fftSize;bin++)total[bin]+=power[bin];
  }
  const scale=blocks*hannEnergy*rate;
  const levels=Array.from(total,value=>toDb(value/scale));
  const hz=Math.round(frequency*1e6);
  return describeIntegration({levels,blocks,hz,rate,sample:(capture.firstSample||0)+start,
    source:capture.source,antenna:capture.antenna??null,setup:capture.setup??null,time:capture.time,
    archiveId:capture.archiveId??null});
}

function describeIntegration(integration){
  const {levels,hz,rate,blocks}=integration;
  let peak=0;
  for(let bin=1;bin<fftSize;bin++)if((levels[bin]??-Infinity)>(levels[peak]??-Infinity))peak=bin;
  const ordered=levels.filter(Number.isFinite).sort((a,b)=>a-b);
  const binHz=rate/fftSize;
  return {...integration,binHz,secs:blocks*fftSize/rate,
    peak:levels[peak],peakHz:levels[peak]===null?null:hz+(peak-fftSize/2)*binHz,
    median:ordered[Math.floor(ordered.length/2)]??null,
    power:toDb(levels.reduce((sum,bin)=>bin===null?sum:sum+10**(bin/10),0)*binHz)};
}

function integrationData(value){
  if(value===null)return null;
  const {levels,hz,rate,blocks,sample,source,antenna,setup,time,archiveId}=value??{};
  const smallString=data=>typeof data==='string'&&data.length<=512;
  if(!Array.isArray(levels)||levels.length!==fftSize||levels.some(level=>level!==null&&
      (!Number.isFinite(level)||level>1))||
    !Number.isInteger(hz)||hz<1e6||hz>6e9||!Number.isInteger(rate)||rate<8000||rate>20e6||
    !Number.isInteger(blocks)||blocks<1||blocks>128||!Number.isSafeInteger(sample)||
    sample<0||sample>Number.MAX_SAFE_INTEGER-blocks*fftSize||
    !smallString(source)||(antenna!==null&&!smallString(antenna))||(setup!==null&&!smallString(setup))||
    typeof time!=='string'||!/(?:Z|[+-]\d{2}:\d{2})$/i.test(time)||!Number.isFinite(Date.parse(time))||
    (archiveId!==null&&(typeof archiveId!=='string'||!(/^[a-f0-9]{32}$/i.test(archiveId)))))
    throw new Error('Uma integração contém bins ou metadados inválidos.');
  return {levels,hz,rate,blocks,sample,source,antenna,setup,time:new Date(time).toISOString(),archiveId};
}

export function integrationSession(a,b){
  if(!a&&!b)throw new Error('Calcule uma integração antes de exportar.');
  return {format:'estacao-rf95-integracao',version:1,fftSize,window:'hann',units:'dBFS/Hz',
    a:integrationData(a),b:integrationData(b)};
}

export function parseIntegrationSession(payload){
  if(payload?.format!=='estacao-rf95-integracao'||payload.version!==1||payload.fftSize!==fftSize||
    payload.window!=='hann'||payload.units!=='dBFS/Hz'||(!payload.a&&!payload.b))
    throw new Error('Abra um arquivo JSON da integração espectral A/B.');
  const a=integrationData(payload.a),b=integrationData(payload.b);
  return {a:a&&describeIntegration(a),b:b&&describeIntegration(b)};
}

export function spectraDelta(a,b){
  if(!a||!b||a.hz!==b.hz||a.rate!==b.rate)return null;
  return b.levels.map((level,index)=>Number.isFinite(level)&&Number.isFinite(a.levels[index])?
    level-a.levels[index]:null);
}

const surveyFft=16384;
const surveyBlocks=8;
export const surveySamples=surveyFft+(surveyBlocks-1)*surveyFft/2;

export function observationWindow(capture,offsetHz,widthHz){
  const frequency=Math.round(capture.frequency*1e6),rate=capture.rate;
  const binHz=rate/surveyFft;
  const low=offsetHz-widthHz/2,high=offsetHz+widthHz/2;
  if(!Number.isFinite(offsetHz)||!Number.isFinite(widthHz)||widthHz<2*binHz||low<-.45*rate||high>.45*rate)
    throw new Error('Use pelo menos dois bins e mantenha a faixa dentro dos 90% centrais do I/Q.');
  const startBin=Math.ceil(low/binHz+surveyFft/2),endBin=Math.floor(high/binHz+surveyFft/2);
  return {frequency,rate,source:capture.source,antenna:capture.antenna??'',setup:capture.setup??'',
    offsetHz,widthHz,startBin,endBin};
}

export function observationMatches(entry,query){
  return !entry.parent&&entry.frequency===query.frequency&&entry.rate===query.rate&&
    entry.source===query.source&&(entry.antenna??'')===query.antenna&&(entry.setup??'')===query.setup;
}

export function observeBand(entry,iq,query){
  if(iq.length!==surveySamples*2)throw new Error('Amostras insuficientes para a integração.');
  const capture={iq,rate:entry.rate,frequency:entry.frequency/1e6,source:entry.source,firstSample:entry.firstSample??0};
  const fft=analyzeSpectrum(capture,{size:surveyFft,windows:surveyBlocks,windowId:'hann',units:'density',detector:'average',position:0});
  const {startBin,endBin}=query;
  const channel=fftReadout(fft,startBin,endBin)?.channel;
  const density=fft.levels.slice(startBin,endBin+1).filter(Number.isFinite).sort((a,b)=>a-b);
  const peak=density.at(-1)??null;
  const rail=iq.some(value=>value===127||value===-128);
  return {power:channel?.powerDbfs??null,median:density[Math.floor(density.length/2)]??null,peak,rail,
    startHz:frequencyAt(fft,startBin)-fft.binHz/2,endHz:frequencyAt(fft,endBin)+fft.binHz/2};
}

export function utcSurveySlot(value){
  const time=new Date(Date.parse(value));
  return Number.isFinite(time.getTime())?((time.getUTCDay()+6)%7)*24+time.getUTCHours():null;
}

function quantile(ordered,probability){
  if(!ordered.length)return null;
  const index=(ordered.length-1)*probability,lower=Math.floor(index),upper=Math.ceil(index);
  return ordered[lower]+(index-lower)*(ordered[upper]-ordered[lower]);
}

export function aggregateUtcSurvey(rows,metric){
  const groups=Array.from({length:7*24},()=>({seen:0,levels:[]}));
  for(const row of rows){
    const slot=utcSurveySlot(row.entry.time);
    if(slot===null)continue;
    const group=groups[slot],value=row.result?.[metric];
    group.seen++;
    if(row.status==='Medido'&&Number.isFinite(value))group.levels.push(value);
  }
  return groups.map(({seen,levels},index)=>{
    levels.sort((a,b)=>a-b);
    return {index,day:Math.floor(index/24),hour:index%24,seen,count:levels.length,
      lower:quantile(levels,.25),median:quantile(levels,.5),upper:quantile(levels,.75)};
  });
}
