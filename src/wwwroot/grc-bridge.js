import {load} from './vendor/js-yaml-5.5.0.js';
import {dspBlocks,dspFir,parseDspPlan,shiftedDspCenter} from './dsp-studio.js';
import {compileMergeGraph,dspGraphFormat} from './dsp-merge-graph.js';

const flowId='estacao_rf95_dsp';
const mergeFlowId='estacao_rf95_juncao';
const fileSource='blocks_file_source';
const fileSink='blocks_file_sink';
const firId='fir_filter_xxx';
const rotateId='blocks_rotator_cc';
const conjugateId='blocks_conjugate_cc';
const addId='blocks_add_xx';
const halfId='blocks_multiply_const_xx';
const gateIds={skip:'blocks_skiphead',limit:'blocks_head'};
const firTypes=['lowpass','highpass','decimate'];

function inputProfile(rate,center){
  if(!Number.isInteger(rate)||rate<24000||rate>20e6||
    !Number.isInteger(center)||center<1e6||center>6e9)
    throw new Error('O fluxo GRC precisa de taxa e frequência central I/Q válidas.');
}
function flowBlock(name,id,parameters,x,y){
  return {name,id,parameters,states:{coordinate:[x,y],rotation:0,state:'enabled'}};
}
export function grcSampleFile(direction,center,rate){
  return 'rf95_'+direction+'_'+center/1e6+'M_'+rate/1000+'k.cf32';
}
export function encodeGrcIq(iq){
  const data=new DataView(new ArrayBuffer(iq.length*4));
  for(let i=0;i<iq.length;i++)data.setFloat32(i*4,iq[i]/128,true);
  return data.buffer;
}

export function createGrc(plan,{rate,center}){
  if(plan.mergeGraph)return createMergeGrc(plan.mergeGraph,{rate,center});
  const lanes=plan.branch?[plan,plan.branch]:[plan];
  if(lanes.some(lane=>lane.output!==undefined&&lane.output!=='IQ'))
    throw new Error('Selecione I/Q em Saída de recepção para exportar este fluxo GRC.');
  inputProfile(rate,center);
  const options={parameters:{id:flowId,title:'Estação RF 95 · Estúdio DSP',
    generate_options:'no_gui',output_language:'python',run_options:'run'},states:{coordinate:[8,8],state:'enabled'}};
  const variables=[
    flowBlock('rf95_rate','variable',{value:String(rate)},240,8),
    flowBlock('rf95_center','variable',{value:String(center)},440,8)
  ];
  // Each lane reads the same file with its own cursor so a Head block cannot end the other lane.
  const streams=lanes.map((lane,index)=>{
    const suffix=lanes.length===1?'':['a','b'][index],y=176+index*192;
    const source=flowBlock('rf95_source'+(suffix?'_'+suffix:''),fileSource,{type:'complex',vlen:'1',repeat:'False',
      offset:'0',length:'0',file:grcSampleFile('entrada',center,rate)},8,y);
    return [source,...createLane(parseDspPlan({...plan,blocks:lane.blocks}),{rate,center},suffix,y)];
  });
  const connections=streams.flatMap(stream=>stream.slice(1).map((node,i)=>[stream[i].name,'0',node.name,'0']));
  return {options,blocks:[...variables,...streams.flat()],connections,metadata:{file_format:1,grc_version:'3.10.12.0'}};
}

function createMergeGrc(graph,{rate,center}){
  inputProfile(rate,center);
  const {stages}=compileMergeGraph(graph);
  // Reuse the standard literal source, variables and sink definitions.
  const flow=createGrc({format:'estacao-rf95-dsp',version:1,blocks:[{type:'conjugate'}]},{rate,center});
  flow.options.parameters.id=mergeFlowId;
  const sink=flow.blocks.pop();
  flow.blocks.pop();
  flow.connections=[];
  let previous='rf95_source';
  const link=(from,to,port='0')=>flow.connections.push([from,'0',to,port]);
  for(const [index,{branches}] of stages.entries()){
    const prefix='rf95_j'+(index+1),baseX=240+index*1150,sum=prefix+'_sum',mean=prefix+'_mean';
    const centers=branches.map(({id,order,blocks},branch)=>{
      let nextCenter=center,last=previous;
      for(const [position,{type,value}] of blocks.entries()){
        const name=prefix+'_'+order[position],x=baseX+position*180,y=176+branch*176;
        if(type==='conjugate')flow.blocks.push(flowBlock(name,conjugateId,{},x,y));
        else if(type==='center'){
          nextCenter=shiftedDspCenter(nextCenter,rate,value);
          flow.blocks.push(flowBlock(name,rotateId,{phase_inc:String(-2*Math.PI*value/rate),tag_inc_update:'False'},x,y));
        }else throw new Error('Junção '+(index+1)+' · ramo '+id+' · o GRC da junção aceita inversão Q e deslocamento de centro.');
        link(last,name);last=name;
      }
      link(last,sum,String(branch));
      return nextCenter;
    });
    if(centers[0]!==centers[1])throw new Error('Junção '+(index+1)+' · os centros dos ramos precisam coincidir para exportar o GRC.');
    center=centers[0];
    const x=baseX+Math.max(...branches.map(branch=>branch.order.length))*180;
    flow.blocks.push(flowBlock(sum,addId,{type:'complex',vlen:'1',num_inputs:'2'},x,260),
      flowBlock(mean,halfId,{type:'complex',vlen:'1',const:'0.5'},x+184,260));
    link(sum,mean);
    previous=mean;
    sink.states.coordinate=[x+368,260];
  }
  sink.parameters.file=grcSampleFile('saida',center,rate);
  flow.blocks.push(sink);
  link(previous,sink.name);
  return flow;
}

function createLane(stages,{rate,center},suffix,y){
  const stream=[],lane=suffix?'_'+suffix:'';
  for(const [index,{type,value}] of stages.entries()){
    const name='rf95_stage'+lane+'_'+(index+1),x=8+(index+1)*232;
    if(type==='center'){
      center=shiftedDspCenter(center,rate,value);
      stream.push(flowBlock(name,rotateId,{phase_inc:String(-2*Math.PI*value/rate),tag_inc_update:'False'},x,y));
    }else if(type==='conjugate'){
      stream.push(flowBlock(name,conjugateId,{},x,y));
    }else if(Object.hasOwn(gateIds,type)){
      const items=Math.round(value*rate/1000);
      if(items<(type==='limit'?64:0))throw new Error('Informe uma janela GRC válida, com pelo menos 64 pares I/Q no limite de duração.');
      stream.push(flowBlock(name,gateIds[type],{type:'complex',vlen:'1',num_items:String(items)},x,y));
    }else if(firTypes.includes(type)){
      const {coefficients,factor}=dspFir(type,value,rate);
      stream.push(flowBlock(name,firId,{type:'ccf',decim:String(factor),samp_delay:'0',
        taps:JSON.stringify([...coefficients]),comment:'RF95 DSP 1 '+type+' '+value},x,y));
      rate/=factor;
    }else{
      throw new Error('O bloco '+dspBlocks[type].label+' está disponível no plano local. Retire-o para exportar este fluxo GRC.');
    }
  }
  stream.push(flowBlock('rf95_sink'+lane,fileSink,{type:'complex',vlen:'1',append:'False',
    unbuffered:'False',file:grcSampleFile('saida'+lane,center,rate)},8+(stream.length+1)*232,y));
  return stream;
}

const unsupported=()=>new Error('Importe um fluxo GRC linear compatível com uma ou duas vias independentes do Estúdio DSP da Estação RF 95.');
function literalNumber(value){
  if(!['string','number'].includes(typeof value)||!/^[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?$/i.test(String(value)))throw unsupported();
  const number=Number(value);
  if(!Number.isFinite(number))throw unsupported();
  return number;
}

function readFir(parameters,rate){
  const match=/^RF95 DSP 1 (lowpass|highpass|decimate) (\d+)$/.exec(parameters.comment);
  if(!match||parameters.type!=='ccf'||String(parameters.samp_delay??0)!=='0'||
    typeof parameters.taps!=='string'||parameters.taps.length>12000)throw unsupported();
  const [,type,argument]=match,value=Number(argument);
  const {coefficients,factor}=dspFir(type,value,rate);
  let taps;
  try{taps=JSON.parse(parameters.taps);}
  catch{throw unsupported();}
  if(String(parameters.decim)!==String(factor)||!Array.isArray(taps)||taps.length!==coefficients.length||
    !taps.every((tap,i)=>typeof tap==='number'&&Math.abs(tap-coefficients[i])<=1e-12))throw unsupported();
  return {type,value,factor};
}

export function importGrc(text){
  let graph;
  try{graph=load(text,{maxDepth:14,maxAliases:0});}
  catch{throw new Error('O arquivo GRC não contém um documento YAML válido para este importador.');}
  const {options,blocks,connections,metadata}=graph??{};
  if(options?.parameters?.id===mergeFlowId)return readMergeGrc(graph);
  if(metadata?.file_format!==1||options?.parameters?.id!==flowId||
    options.parameters.generate_options!=='no_gui'||
    !Array.isArray(blocks)||blocks.length<5||blocks.length>30||!Array.isArray(connections))throw unsupported();
  const nodes=new Map(),next=new Map(),incoming=new Set();
  for(const block of blocks){
    if(!block||typeof block.name!=='string'||!/^[a-zA-Z_]\w{0,79}$/.test(block.name)||
      nodes.has(block.name)||block.states?.state!=='enabled'||!block.parameters||
      typeof block.parameters!=='object'||Array.isArray(block.parameters))throw unsupported();
    nodes.set(block.name,block);
  }
  const rateNode=nodes.get('rf95_rate'),centerNode=nodes.get('rf95_center');
  if(rateNode?.id!=='variable'||centerNode?.id!=='variable')throw unsupported();
  nodes.delete('rf95_rate');
  nodes.delete('rf95_center');
  const rate=literalNumber(rateNode.parameters.value),center=literalNumber(centerNode.parameters.value);
  inputProfile(rate,center);
  const input={rate,center};
  const sources=[...nodes.values()].filter(node=>node.id===fileSource);
  if(sources.length<1||sources.length>2||connections.length!==nodes.size-sources.length||
    sources.some(({parameters:p})=>p.type!=='complex'||String(p.repeat)!=='False'||String(p.vlen)!=='1'||
      String(p.offset)!=='0'||String(p.length)!=='0'||typeof p.file!=='string'||!p.file||p.file!==sources[0].parameters.file))
    throw unsupported();
  for(const connection of connections){
    if(!Array.isArray(connection)||connection.length!==4)throw unsupported();
    const [from,out,to,port]=connection;
    if(!nodes.has(from)||!nodes.has(to)||String(out)!=='0'||String(port)!=='0'||
      next.has(from)||incoming.has(to))throw unsupported();
    next.set(from,to);
    incoming.add(to);
  }
  if(sources.some(source=>incoming.has(source.name)||!next.has(source.name)))throw unsupported();
  const routes=sources.map(source=>readLane(nodes,next,next.get(source.name),input));
  if(routes.reduce((total,route)=>total+route.blocks.length+2,0)!==nodes.size)throw unsupported();
  if(routes.length===1)return {input,blocks:routes[0].blocks};
  const a=routes.find(route=>route.sink==='rf95_sink_a');
  const b=routes.find(route=>route.sink==='rf95_sink_b');
  if(!a||!b)throw unsupported();
  return {input,blocks:a.blocks,branch:{blocks:b.blocks}};
}

function readMergeGrc(graph){
  const {options,blocks,connections,metadata}=graph;
  const invalid=()=>new Error('GRC de junção incompatível. Use blocos e parâmetros literais exportados pela Estação RF 95.');
  if(metadata?.file_format!==1||options.parameters.generate_options!=='no_gui'||options.parameters.output_language!=='python'||
    !Array.isArray(blocks)||blocks.length<8||blocks.length>22||!Array.isArray(connections)||connections.length>25||
    Object.keys(graph).some(key=>!['options','blocks','connections','metadata'].includes(key)))throw invalid();
  const byName=new Map(),incoming=new Map(),stateDefaults={bus_source:false,bus_sink:false,bus_structure:null};
  const grcDefaults={alias:'',affinity:'',comment:'',maxoutbuf:'0',minoutbuf:'0',begin_tag:'pmt.PMT_NIL'};
  for(const block of blocks){
    if(!block||typeof block.name!=='string'||byName.has(block.name)||block.states?.state!=='enabled'||
      Object.entries(stateDefaults).some(([key,value])=>Object.hasOwn(block.states,key)&&block.states[key]!==value)||
      !block.parameters||typeof block.parameters!=='object'||Array.isArray(block.parameters)||
      Object.keys(block).some(key=>!['id','name','parameters','states'].includes(key)))throw invalid();
    byName.set(block.name,block);
  }
  for(const connection of connections){
    if(!Array.isArray(connection)||connection.length!==4)throw invalid();
    const [from,out,to,port]=connection;
    const key=to+':'+port;
    if(!byName.has(from)||!byName.has(to)||String(out)!=='0'||!['0','1'].includes(String(port))||incoming.has(key))
      throw invalid();
    incoming.set(key,from);
  }
  const rate=literalNumber(byName.get('rf95_rate')?.parameters.value);
  const center=literalNumber(byName.get('rf95_center')?.parameters.value);
  const input={rate,center};
  inputProfile(rate,center);
  const stages=[];
  let previous='rf95_source';
  for(let index=1;index<=3;index++){
    const prefix='rf95_j'+index,sum=prefix+'_sum',mean=prefix+'_mean';
    if(!byName.has(sum))break;
    if(incoming.get(mean+':0')!==sum)throw invalid();
    const stage={format:dspGraphFormat,version:2,output:'IQ',nodes:[],connections:[]};
    for(const [port,id] of ['A','B'].entries()){
      const reversed=[],visited=new Set();
      let name=incoming.get(sum+':'+port);
      while(name!==previous){
        const node=byName.get(name);
        if(!node||!new RegExp('^'+prefix+'_n[1-9][0-9]{0,2}$').test(name)||visited.has(name))throw invalid();
        visited.add(name);
        const nodeId=name.slice(prefix.length+1);
        if(node.id===conjugateId)reversed.push({id:nodeId,type:'conjugate'});
        else if(node.id===rotateId){
          const phase=literalNumber(node.parameters.phase_inc),value=Math.round(-phase*rate/(2*Math.PI));
          reversed.push({id:nodeId,type:'center',value});
        }else throw invalid();
        name=incoming.get(name+':0');
      }
      const nodes=reversed.reverse(),path=['split:'+id,...nodes.map(node=>node.id),'merge:'+id];
      stage.nodes.push(...nodes);
      stage.connections.push(...path.slice(1).map((to,i)=>({from:path[i],to})));
    }
    stages.push(stage);
    previous=mean;
  }
  const mergeGraph=stages.length===1?stages[0]:{format:dspGraphFormat,version:3,output:'IQ',stages};
  const expected=createMergeGrc(mergeGraph,input);
  const edgeKeys=edges=>edges.map(edge=>JSON.stringify(edge.map(String))).sort().join('\n');
  if(edgeKeys(connections)!==edgeKeys(expected.connections)||blocks.length!==expected.blocks.length)throw invalid();
  const defaultOptions={author:'',catch_exceptions:'True',category:'[GRC Hier Blocks]',cmake_opt:'',comment:'',
    copyright:'',description:'',gen_cmake:'On',gen_linking:'dynamic',hier_block_src_path:'.:',max_nouts:'0',placement:'(0,0)',
    qt_qss_theme:'',realtime_scheduling:'',run:'True',run_command:'{python} -u {filename}',sizing_mode:'fixed',
    thread_safe_setters:'',window_size:'(1000,1000)'};
  const matching=(actual,wanted,defaults)=>Object.entries(wanted).every(([key,value])=>
    String(actual[key])===String(value))&&Object.entries(actual).every(([key,value])=>
    Object.hasOwn(wanted,key)||(Object.hasOwn(defaults,key)&&value===defaults[key]));
  if(!matching(options.parameters,expected.options.parameters,defaultOptions))throw invalid();
  for(const expectedBlock of expected.blocks){
    const actual=byName.get(expectedBlock.name);
    if(actual?.id!==expectedBlock.id||!matching(actual.parameters,expectedBlock.parameters,grcDefaults))throw invalid();
  }
  return {input,mergeGraph};
}

function readLane(nodes,next,start,{rate,center}){
  const stages=[];
  let node=nodes.get(start);
  while(node&&node.id!==fileSink&&stages.length<12){
    const parameters=node.parameters;
    if(node.id===rotateId){
      const phase=literalNumber(parameters.phase_inc);
      const shift=-phase*rate/(2*Math.PI),value=Math.round(shift);
      if(Math.abs(shift-value)>1e-7||String(parameters.tag_inc_update??'False')!=='False')throw unsupported();
      center=shiftedDspCenter(center,rate,value);
      stages.push({type:'center',value});
    }else if(node.id===conjugateId){
      stages.push({type:'conjugate'});
    }else if(node.id===gateIds.skip||node.id===gateIds.limit){
      const type=node.id===gateIds.skip?'skip':'limit';
      const items=literalNumber(parameters.num_items),value=Math.round(items*1000/rate);
      if(parameters.type!=='complex'||String(parameters.vlen)!=='1'||items<(type==='limit'?64:0)||
        Math.round(value*rate/1000)!==items)throw unsupported();
      stages.push({type,value});
    }else if(node.id===firId){
      const {type,value,factor}=readFir(parameters,rate);
      stages.push({type,value});
      rate/=factor;
    }else throw unsupported();
    node=nodes.get(next.get(node.name));
  }
  if(!stages.length||node?.id!==fileSink||next.has(node.name)||
    node.parameters.type!=='complex'||String(node.parameters.vlen)!=='1')throw unsupported();
  return {sink:node.name,blocks:parseDspPlan({format:'estacao-rf95-dsp',version:1,blocks:stages})};
}
