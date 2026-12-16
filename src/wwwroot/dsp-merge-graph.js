import {encodeDspIq,parseDspPlan,runDspFloat} from './dsp-studio.js';

export const dspGraphFormat='estacao-rf95-grafo-dsp';
export const mergeBranches=['A','B'];
export const mergePorts={'split:A':'Divisor · saída A','split:B':'Divisor · saída B',
  'merge:A':'Média · entrada A','merge:B':'Média · entrada B'};
const planFormat='estacao-rf95-dsp';
const keys=(value,names)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).every(key=>names.includes(key));

export function newMergeGraph(){
  return {format:dspGraphFormat,version:2,output:'IQ',
    nodes:[{id:'n1',type:'conjugate'},{id:'n2',type:'conjugate'}],
    connections:[{from:'split:A',to:'n1'},{from:'n1',to:'merge:A'},
      {from:'split:B',to:'n2'},{from:'n2',to:'merge:B'}]};
}

export function compileMergeGraph(graph){
  if(graph?.version===3){
    if(!keys(graph,['format','version','output','stages'])||graph.format!==dspGraphFormat||
      graph.output!=='IQ'||!Array.isArray(graph.stages)||graph.stages.length<2||graph.stages.length>3||
      graph.stages.reduce((total,stage)=>total+(stage?.nodes?.length??0),0)>12)
      throw new Error('Use um grafo DSP v3 com duas ou três junções em série e até 12 nós de processamento.');
    return {stages:graph.stages.map((stage,index)=>{
      try{return compileMergeStage(stage);}
      catch(error){throw new Error('Junção '+(index+1)+' · '+error.message);}
    })};
  }
  return {stages:[compileMergeStage(graph)]};
}

export function compileMergeStage(graph){
  if(!keys(graph,['format','version','nodes','connections','output'])||graph.format!==dspGraphFormat||
    graph.version!==2||graph.output!=='IQ'||!Array.isArray(graph.nodes)||!Array.isArray(graph.connections)||
    graph.nodes.length<2||graph.nodes.length>12||graph.connections.length!==graph.nodes.length+2)
    throw new Error('Use um grafo DSP v2 I/Q com dois ramos, de 2 a 12 nós e todas as portas ligadas.');
  const nodes=new Map(),next=new Map(),incoming=new Set();
  for(const node of graph.nodes){
    if(!keys(node,['id','type','value'])||typeof node.id!=='string'||!/^n[1-9][0-9]{0,2}$/.test(node.id)||nodes.has(node.id))
      throw new Error('Identificador ou campo de nó inválido no grafo DSP.');
    nodes.set(node.id,node);
  }
  for(const edge of graph.connections){
    if(!keys(edge,['from','to'])||
      !(edge.from==='split:A'||edge.from==='split:B'||nodes.has(edge.from))||
      !(edge.to==='merge:A'||edge.to==='merge:B'||nodes.has(edge.to)))
      throw new Error('Porta inválida no grafo. Use uma saída do divisor ou de um nó e uma entrada da média ou de um nó.');
    if(next.has(edge.from)||incoming.has(edge.to))throw new Error('Cada porta aceita uma única conexão.');
    next.set(edge.from,edge.to);
    incoming.add(edge.to);
  }
  const visited=new Set();
  const branches=mergeBranches.map(id=>{
    const order=[];
    let at=next.get('split:'+id);
    while(nodes.has(at)){
      if(visited.has(at))throw new Error('O grafo contém um ciclo ou nó compartilhado entre ramos.');
      visited.add(at);
      order.push(at);
      at=next.get(at);
    }
    if(at!=='merge:'+id||!order.length)
      throw new Error('Ramo '+id+' · ligue a saída '+id+' do divisor à entrada '+id+' da média por pelo menos um nó.');
    const blocks=parseDspPlan({format:planFormat,version:1,blocks:order.map(key=>nodes.get(key))});
    return {id,order,blocks};
  });
  if(visited.size!==nodes.size)throw new Error('O grafo contém um ciclo ou nós fora dos dois ramos.');
  return {branches};
}

export function runMergeGraph(input,graph){
  const {stages}=compileMergeGraph(graph);
  let stream=input,offset=0;
  const log=[];
  for(const [index,{branches}] of stages.entries()){
    try{
      const next=runMergeStage(stream,branches);
      offset+=next.offset*input.rate/stream.rate;
      stream=next;
      log.push(...next.log.map(step=>stages.length===1?step:{...step,name:'J'+(index+1)+' · '+step.name}));
    }catch(error){
      if(stages.length===1)throw error;
      throw new Error('Junção '+(index+1)+' · '+error.message);
    }
  }
  return {rate:stream.rate,center:stream.center,offset,...encodeDspIq(stream.iq),log};
}

function runMergeStage(input,branches){
  const [a,b]=branches.map(({id,order,blocks})=>{
    try{
      const result=runDspFloat(input,{format:planFormat,version:1,blocks});
      const [entry,...steps]=result.log;
      const log=steps.map((step,index)=>({...step,name:id+' / '+order[index].toUpperCase()+' · '+step.name}));
      return {...result,entry,log};
    }catch(error){throw new Error('Ramo '+id+' · '+error.message);}
  });
  if(a.rate!==b.rate)throw new Error('Junção I/Q · taxas diferentes nos ramos ('+a.rate+' e '+b.rate+' S/s).');
  if(a.center!==b.center)throw new Error('Junção I/Q · centros de frequência diferentes nos ramos.');
  if(a.offset!==b.offset||a.iq.length!==b.iq.length)
    throw new Error('Junção I/Q · os ramos precisam começar na mesma amostra e ter o mesmo número de pares.');
  let power=0;
  for(let i=0;i<a.iq.length;i++){
    a.iq[i]=(a.iq[i]+b.iq[i])/2;
    power+=a.iq[i]*a.iq[i];
  }
  const divider={...a.entry,name:'Divisor I/Q · A e B'};
  const join={name:'Junção · média I/Q',note:'(A + B) / 2, componente por componente',rate:a.rate,center:a.center,
    samples:a.iq.length/2,rms:10*Math.log10(Math.max(1e-12,2*power/a.iq.length))};
  return {iq:a.iq,rate:a.rate,center:a.center,offset:a.offset,log:[divider,...a.log,...b.log,join]};
}
