import {compileDspGraph,graphFromRoute} from './dsp-graph.js';

export function receiveExtension(data){
  const fields=['format','apiVersion','id','name','version','license','graph'];
  if(!data||typeof data!=='object'||Object.keys(data).some(key=>!fields.includes(key))||
    data.format!=='estacao-rf95-extension'||data.apiVersion!==1||
    typeof data.id!=='string'||!/^[a-z][a-z0-9-]{1,47}$/.test(data.id)||
    typeof data.version!=='string'||!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(data.version)||
    [data.name,data.license].some(value=>typeof value!=='string'||!value.trim()||value.length>80))
    throw Error('Manifesto inválido. Confira API v1, identificador, versão, nome e licença.');
  compileDspGraph(data.graph);
  return structuredClone(data);
}

export function exampleExtension(){
  return receiveExtension({format:'estacao-rf95-extension',apiVersion:1,id:'rf95-polaridade',
    name:'Inversão de quadratura',version:'1.0.0',license:'CC0-1.0',
    graph:graphFromRoute({blocks:[{type:'conjugate'}],output:'IQ'})});
}
