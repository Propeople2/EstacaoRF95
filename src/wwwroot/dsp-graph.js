import {parseReceivePlan} from './dsp-output.js';
import {compileMergeGraph,dspGraphFormat} from './dsp-merge-graph.js';

const endpoint=new Set(['input','output']);
const keys=(value,allowed)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).every(key=>allowed.includes(key));

export function graphFromRoute({blocks,output,outputOptions}){
  const nodes=blocks.map((block,index)=>({id:'n'+(index+1),...block}));
  const path=['input',...nodes.map(node=>node.id),'output'];
  return {format:dspGraphFormat,version:1,nodes,connections:path.slice(1).map((to,i)=>({from:path[i],to})),
    output,...(Object.keys(outputOptions??{}).length?{outputOptions}:{})};
}

export function compileDspGraph(graph){
  if(graph?.version===2||graph?.version===3)return compileMergeGraph(graph);
  if(!keys(graph,['format','version','nodes','connections','output','outputOptions'])||
    graph.format!==dspGraphFormat||graph.version!==1||!Array.isArray(graph.nodes)||!Array.isArray(graph.connections)||
    graph.nodes.length<1||graph.nodes.length>12||graph.connections.length!==graph.nodes.length+1)
    throw new Error('Use um grafo DSP v1 com 1 a 12 nós e uma rota completa.');
  const nodes=new Map(),next=new Map(),incoming=new Set();
  for(const node of graph.nodes){
    if(!keys(node,['id','type','value'])||typeof node.id!=='string'||!/^n[1-9][0-9]{0,2}$/.test(node.id)||nodes.has(node.id))
      throw new Error('Identificador ou campo de nó inválido no grafo DSP.');
    nodes.set(node.id,node);
  }
  for(const edge of graph.connections){
    if(!keys(edge,['from','to'])||edge.from===edge.to||edge.from==='output'||edge.to==='input'||
      !(endpoint.has(edge.from)||nodes.has(edge.from))||!(endpoint.has(edge.to)||nodes.has(edge.to))||
      next.has(edge.from)||incoming.has(edge.to))
      throw new Error('As conexões precisam ter uma única entrada e uma única saída por nó.');
    next.set(edge.from,edge.to);
    incoming.add(edge.to);
  }
  const ordered=[],visited=new Set();
  let at=next.get('input');
  while(at&&at!=='output'){
    if(visited.has(at))throw new Error('O grafo DSP contém um ciclo.');
    visited.add(at);
    ordered.push(nodes.get(at));
    at=next.get(at);
  }
  if(at!=='output'||ordered.length!==nodes.size)
    throw new Error('Conecte a fonte, todos os nós e a saída numa única rota.');
  const {A:route}=parseReceivePlan({format:'estacao-rf95-dsp',version:1,blocks:ordered,
    output:graph.output,...(graph.outputOptions!==undefined?{outputOptions:graph.outputOptions}:{})});
  return {route,order:ordered.map(node=>node.id)};
}
