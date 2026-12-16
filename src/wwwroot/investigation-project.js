import {validEvidenceAnchor} from './measurement-evidence.js';
import {windowLabels} from './spectrum-analyzer.js';

const format='estacao-rf95-projeto-investigacao';
const modes=['AM','SAM','DSB','FM','WFM','USB','LSB','CW','CW-R'];
const inRange=(value,min,max)=>Number.isFinite(value)&&value>=min&&value<=max;

export function readProjectLayout(layout){
  const keys=entries=>entries.length<=250&&entries.every(([key])=>/^[a-z][a-zA-Z0-9-]{1,150}$/.test(key));
  const read=(section,valid)=>{
    if(!section||Array.isArray(section)||typeof section!=='object')throw Error('Layout do projeto inválido.');
    const entries=Object.entries(section);
    if(!keys(entries)||!entries.every(([,value])=>valid(value)))throw Error('Layout do projeto inválido.');
    return Object.fromEntries(entries);
  };
  return {
    placements:read(layout?.placements,value=>['left','right','window'].includes(value)),
    bounds:read(layout?.bounds,rect=>Array.isArray(rect)&&rect.length===4&&rect.every(Number.isSafeInteger)&&
      Math.abs(rect[0])<=65536&&Math.abs(rect[1])<=65536&&inRange(rect[2],200,16384)&&inRange(rect[3],150,16384))
  };
}

export function readInvestigationProject(data){
  if(data?.format!==format||data.formatVersion!==1)throw Error('Escolha um projeto de investigação RF 95.');
  const {capture,instrument,view,radio,fft,replay,layout}=data;
  if(!validEvidenceAnchor(capture)||!['investigate','analyzer'].includes(instrument)||
    ![1,2,5,10,18,30,50,100].includes(view?.ms)||![view?.a,view?.b].every(value=>inRange(value,0,1)))
    throw Error('Identificação da captura ou posição do projeto inválida.');
  if(!['A','B'].includes(radio?.active)||!['A','B'].every(id=>{
    const vfo=radio.vfos?.[id];
    return inRange(vfo?.frequency,1,6000)&&modes.includes(vfo.mode);
  }))throw Error('VFO do projeto inválido.');
  if(![1024,2048,8192,16384].includes(fft?.size)||![1,4,8,16].includes(fft.windows)||
    !Object.hasOwn(windowLabels,fft.windowId)||!['average','max','min','median'].includes(fft.detector)||
    !['spectrum','density'].includes(fft.units)||![fft.guardHz,fft.spacingHz].every(value=>inRange(value,0,20e6)))
    throw Error('Ajustes de FFT do projeto inválidos.');
  const nyquist=capture.rate/2,center=capture.frequencyMHz*1e6;
  if(!Array.isArray(fft.markers)||fft.markers.length!==2||
    !fft.markers.every(value=>value===null||inRange(value,center-nyquist,center+nyquist)))
    throw Error('Marcadores de FFT do projeto inválidos.');
  if(replay!==null){
    if(!Array.isArray(replay)||replay.length!==4)throw Error('Recorte tempo × frequência inválido.');
    const [first,end,low,high]=replay;
    if(!Number.isSafeInteger(first)||!Number.isSafeInteger(end)||first<capture.rootSample||end-first<1024||
      end>capture.rootSample+capture.bytes/2||!inRange(low,center-nyquist,center+nyquist)||
      !inRange(high,center-nyquist,center+nyquist)||low>=high)throw Error('Recorte tempo × frequência fora da captura.');
  }
  return {...data,layout:readProjectLayout(layout)};
}

export function makeInvestigationProject(fields){
  return readInvestigationProject({format,formatVersion:1,...fields});
}
