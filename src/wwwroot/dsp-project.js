import {compileDspGraph} from './dsp-graph.js';
import {dspInputLimit} from './dsp-studio.js';

export const dspProjectLanes=['A','B'];
const format='estacao-rf95-projeto-dsp';
export const dspProjectRevisionLimit=12;
const keys=(value,names)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===names.length&&names.every(name=>Object.hasOwn(value,name));
const integer=(value,min,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(value)&&value>=min&&value<=max;

export function newDspProject(){
  return {format,version:1,lanes:{A:{source:null,graph:null},B:{source:null,graph:null}},revisions:[]};
}

export function dspArchiveSource(entry){
  return {id:entry.id,sha256:entry.sha256?.toLowerCase()??'',frequency:entry.frequency,rate:entry.rate,
    bytes:entry.bytes,firstSample:entry.firstSample??0,time:entry.time};
}

export function compileDspProjectLane(lane){
  if(!keys(lane,['source','graph'])||!lane.source)throw new Error('Vincule uma captura do Arquivo RF.');
  const {source,graph}=lane;
  if(!keys(source,['id','sha256','frequency','rate','bytes','firstSample','time','start','end'])||
    typeof source.id!=='string'||!/^[a-f0-9]{32}$/.test(source.id)||
    typeof source.sha256!=='string'||!/^[a-f0-9]{64}$/.test(source.sha256)||
    !integer(source.frequency,1000000,6000000000)||!integer(source.rate,1,20000000)||
    !integer(source.bytes,128)||source.bytes%2||!integer(source.firstSample,0)||
    !Number.isSafeInteger(source.firstSample+source.bytes/2)||
    typeof source.time!=='string'||!Number.isFinite(Date.parse(source.time)))
    throw new Error('A captura precisa ter metadados válidos e SHA-256 no Arquivo RF.');
  if(!integer(source.start,0)||!integer(source.end,source.start+64,source.bytes/2)||
    source.end-source.start>dspInputLimit)
    throw new Error('Informe um intervalo I/Q válido com 64 a '+dspInputLimit+' pares.');
  if(!graph)throw new Error('Vincule um grafo DSP.');
  const {route}=compileDspGraph(graph);
  if(!route)return {source,plan:{mergeGraph:graph}};
  if(route.output!=='IQ')throw new Error('Selecione saída I/Q no grafo desta via.');
  return {source,plan:{format:'estacao-rf95-dsp',version:1,blocks:route.blocks,output:route.output}};
}

export function compileDspProject(project){
  if((!keys(project,['format','version','lanes'])&&!keys(project,['format','version','lanes','revisions']))||
    project.format!==format||project.version!==1)throw new Error('Use um projeto DSP A/B v1.');
  if(Object.hasOwn(project,'revisions')){
    if(!Array.isArray(project.revisions)||project.revisions.length>dspProjectRevisionLimit)
      throw new Error('Histórico de revisões DSP inválido.');
    for(const [index,revision] of project.revisions.entries()){
      try {
        if(!keys(revision,['name','time','lanes'])||typeof revision.name!=='string'||!revision.name.trim()||
          revision.name.length>60||typeof revision.time!=='string'||!Number.isFinite(Date.parse(revision.time)))
          throw new Error('Nome ou horário inválido.');
        compileLanes(revision.lanes);
      }catch(error){throw new Error('Revisão '+(index+1)+' · '+error.message);}
    }
  }
  return compileLanes(project.lanes);
}

function compileLanes(lanes){
  if(!keys(lanes,dspProjectLanes))throw new Error('O projeto precisa ter as vias A e B.');
  return dspProjectLanes.map(id=>{
    try{return {id,...compileDspProjectLane(lanes[id])};}
    catch(error){throw new Error('Via '+id+' · '+error.message);}
  });
}
