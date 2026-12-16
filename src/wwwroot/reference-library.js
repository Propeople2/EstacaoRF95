import {captureDecoders,compatibilityCapture,readCompatibilityCapture} from './compatibility.js';
import {dspTextOutputs,parseDspTextOptions} from './dsp-output.js';
import {validEvidenceAnchor} from './measurement-evidence.js';

export const referenceFormat='estacao-rf95-biblioteca-iq';
export const referenceLimit=24;

const profiles=[
  {id:'rds',decoder:'RDS',title:'RDS FM',options:{offsetHz:0},text:'7A95\nRF95 FM\nESTACAO RF 95 - RADIO DATA'},
  {id:'psk',decoder:'PSK31',title:'BPSK31',options:{offset:1005},text:'RF 95 psk31'}
];
export const referenceBuiltins=profiles.flatMap(({id,decoder,title,options,text})=>[true,false].map(detected=>({
  id:'local-'+id+(detected?'-sinal':'-silencio'),name:title+(detected?' · mensagem conhecida':' · silêncio'),
  fixture:id,decoder,options,expected:{detected,observed:detected?text:''}
})));

export function builtInReferenceCapture(example){
  const capture=compatibilityCapture(example.fixture);
  const silence=!example.expected.detected;
  return {...capture,iq:silence?new Int8Array(capture.iq.length):capture.iq,
    source:'Exemplo sintético · '+example.name,time:null,firstSample:0,fromFile:true};
}

function referenceOptions(decoder,options){
  if(Object.hasOwn(dspTextOutputs,decoder))return parseDspTextOptions(decoder,options);
  if(decoder==='RDS'){
    const offsetHz=options?.offsetHz??0;
    if(!Number.isSafeInteger(offsetHz)||Math.abs(offsetHz)>9000000)throw Error('Deslocamento RDS inválido.');
    return {offsetHz};
  }
  return {};
}

export function parseReferenceLibrary(data){
  if(data?.format!==referenceFormat||data.formatVersion!==1||!Array.isArray(data.examples)||data.examples.length>referenceLimit)
    throw Error('Abra uma biblioteca I/Q versão 1 com até '+referenceLimit+' referências.');
  const used=new Set();
  return data.examples.map(example=>{
    const {id,name,decoder,options,expected,anchor,firstSample,endSampleExclusive}=example??{};
    if(typeof id!=='string'||!/^arquivo-[a-f0-9-]{36}$/.test(id)||used.has(id)||
      typeof name!=='string'||!name.trim()||name.length>100||!Object.hasOwn(captureDecoders,decoder)||
      !validEvidenceAnchor(anchor)||!anchor.archiveId||
      !Number.isSafeInteger(firstSample)||!Number.isSafeInteger(endSampleExclusive))
      throw Error('Referência de captura fora do formato ou repetida.');
    const pairs=endSampleExclusive-firstSample;
    if(firstSample<anchor.rootSample||endSampleExclusive>anchor.rootSample+anchor.bytes/2||
      pairs<2048||pairs>Math.min(4000000,20*anchor.rate))throw Error('Intervalo da referência fora dos limites da captura.');
    if(typeof expected?.detected!=='boolean'||typeof expected.observed!=='string'||expected.observed.length>4000||
      expected.detected!==Boolean(expected.observed.trim()))throw Error('Informe o texto de referência ou marque ausência de detecção.');
    used.add(id);
    return {id,name:name.trim(),decoder,options:referenceOptions(decoder,options),anchor,firstSample,endSampleExclusive,
      expected:{detected:expected.detected,observed:expected.detected?expected.observed.replace(/\r\n/g,'\n'):''}};
  });
}

export function evaluateReference(capture,example){
  const result=readCompatibilityCapture({capture,decoder:example.decoder,options:example.options,expected:''});
  const {detected,observed,elapsedMs,parameters}=result;
  const actual={detected,observed:observed.replace(/\r\n/g,'\n')};
  const passed=actual.detected===example.expected.detected&&actual.observed===example.expected.observed;
  return {actual,passed,elapsedMs,parameters};
}
