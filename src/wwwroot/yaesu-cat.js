const checks=[
  ['ID;',/^ID(\d{4})$/,'model'],
  ['FA;',/^FA(\d{9})$/,'vfoA'],
  ['FB;',/^FB(\d{9})$/,'vfoB']
];
const modes10=[
  ['MD0;',/^MD0([1-9A-F])$/,'mainMode'],
  ['MD1;',/^MD1([1-9A-F])$/,'subMode']
];
const modes101=[
  ['IF;',/^IF[A-Z0-9]{3}\d{9}[+-]\d{4}[01]{2}([1-9A-F])[0-5][0-2]00[0-2]$/,'mainMode'],
  ['OI;',/^OI[A-Z0-9]{3}\d{9}[+-]\d{4}[01]{2}([1-9A-F])[0-5][0-2]00[0-2]$/,'subMode']
];
const readable=new Set([...checks,...modes10,...modes101].map(([command])=>command));
export const catModels={'0761':'FTDX10','0681':'FTDX101D','0682':'FTDX101MP'};
const modes=['LSB','USB','CW-U','FM','AM','RTTY-L','CW-L','DATA-L','RTTY-U',
  'DATA-FM','FM-N','DATA-U','AM-N','PSK','DATA-FM-N'];
export const catRates=[4800,9600,19200,38400];
export const catTimeouts=[10,100,1000,3000];
export const catScenarios={'normal':'FTDX10 · respostas fragmentadas','mp':'FTDX101MP · respostas fragmentadas','delay':'Resposta atrasada em FB',
  'malformed':'Resposta inválida em MD0','disconnect':'Porta interrompida em FB'};
export const catTraceLimit=16384;

export function catSimulation(scenario){
  if(!Object.hasOwn(catScenarios,scenario))throw Error('Cenário CAT inválido.');
  return {
    'ID;':[{data:'ID0'},{data:scenario==='mp'?'682;':'761;'}],
    'FA;':[{data:'FA014250000;'}],
    'FB;':scenario==='disconnect'?null:[{data:'FB007',delayMs:scenario==='delay'?150:0},{data:'074000;'}],
    'MD0;':[{data:scenario==='malformed'?'MD0Z;':'MD02;'}],
    'MD1;':[{data:'MD11;'}],
    'IF;':[{data:'IF001014250000+000000200000;'}],
    'OI;':[{data:'OI001007074000+000000100000;'}]
  };
}

export function readCatTrace(text){
  if(typeof text!=='string'||text.length>catTraceLimit)throw Error('Use um rastro CAT JSON de até 16 KiB.');
  const document=JSON.parse(text);
  if(document?.version!==1||!document.responses||Array.isArray(document.responses)||typeof document.responses!=='object')
    throw Error('O rastro CAT precisa de version 1 e um objeto responses.');
  const responses={};
  for(const [command,parts] of Object.entries(document.responses)){
    if(!readable.has(command)||parts!==null&&(!Array.isArray(parts)||parts.length>16))
      throw Error('O rastro aceita somente as consultas de leitura ID, FA, FB, MD0, MD1, IF e OI, com até 16 partes por resposta.');
    responses[command]=parts?.map(part=>{
      if(typeof part?.data!=='string'||!/^[A-Z0-9?;+\r\n-]{1,64}$/.test(part.data)||
         part.delayMs!==undefined&&(!Number.isInteger(part.delayMs)||part.delayMs<0||part.delayMs>10000))
        throw Error('Parte de resposta CAT inválida.');
      return {data:part.data,delayMs:part.delayMs??0};
    })??null;
  }
  return responses;
}

function wait(ms,signal){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);
    function abort(){clearTimeout(timer);reject(signal.reason);}
    signal.addEventListener('abort',abort,{once:true});
  });
}

export function catReplay(responses,rate){
  return async function* (command,signal){
    const parts=responses[command];
    if(parts===null)throw Error('Transporte CAT interrompido.');
    await wait(Math.ceil(command.length*10000/rate),signal);
    for(const part of parts??[]){
      await wait((part.delayMs??0)+Math.ceil(part.data.length*10000/rate),signal);
      yield part.data;
    }
  };
}

export async function inspectCat(exchange,{rate,timeout,signal}){
  if(!catRates.includes(rate)||!catTimeouts.includes(timeout))throw Error('Taxa ou tempo limite CAT inválido.');
  const trace=[],snapshot={},pending=[...checks];
  for(const [command,format,field] of pending){
    const start=performance.now(),deadline=AbortSignal.timeout(timeout);
    const step={command,response:'',elapsedMs:0,status:'pending'};
    trace.push(step);
    try{
      let match=null;
      for await(const part of exchange(command,AbortSignal.any([signal,deadline]))){
        step.response+=part.replace(/[\r\n]/g,'');
        if(step.response.length>64)throw Error('Resposta CAT acima do limite.');
        if(step.response.includes(';')){
          if(step.response==='?;')throw Error('O rádio recusou a consulta CAT.');
          match=format.exec(step.response.slice(0,-1));
          if(!step.response.endsWith(';')||!match)throw Error('Resposta CAT incompatível com '+command);
          break;
        }
      }
      if(!match)throw Error('A resposta CAT terminou sem quadro completo.');
      if(field==='model'){
        if(!Object.hasOwn(catModels,match[1]))throw Error('Modelo CAT fora dos três perfis Yaesu deste diagnóstico.');
        pending.push(...(match[1]==='0761'?modes10:modes101));
      }
      snapshot[field]=field==='model'?match[1]:field.endsWith('Mode')?modes[parseInt(match[1],16)-1]:Number(match[1]);
      step.status='ok';
    }catch(error){
      step.status=signal.aborted?'cancelled':deadline.aborted?'timeout':'failed';
      step.elapsedMs=Math.round(performance.now()-start);
      return {rate,timeout,trace,status:step.status,snapshot:null,
        message:step.status==='cancelled'?'Consulta CAT cancelada.':step.status==='timeout'?'Tempo limite na consulta '+command:error.message};
    }
    step.elapsedMs=Math.round(performance.now()-start);
  }
  return {rate,timeout,trace,status:'ok',snapshot,message:'Leitura CAT concluída.'};
}
