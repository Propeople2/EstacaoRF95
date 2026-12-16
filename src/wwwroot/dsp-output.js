import {parseDspPlan,runDsp} from './dsp-studio.js';
import {demodulate} from './signal.js';
import {decode as decodeAprs} from './aprs.js';
import {decodeCW,decodeRTTY} from './digital.js';
import {decodePskVaricode,pskModes,qpskModes} from './psk31.js';

export const dspOutputs={IQ:'I/Q',AM:'Áudio AM',SAM:'Áudio AM síncrona',DSB:'Áudio DSB',FM:'Áudio FM',WFM:'Áudio FM comercial',
  USB:'Áudio USB',LSB:'Áudio LSB',CW:'Áudio CW','CW-R':'Áudio CW reverso',APRS:'Quadros APRS · AX.25',
  CW_TEXT:'Texto Morse · CW',RTTY:'Texto RTTY · ITA2',
  ...Object.fromEntries(Object.keys(qpskModes).map(mode=>[mode,'Texto '+mode])),
  ...Object.fromEntries(Object.keys(pskModes).map(mode=>[mode,'Texto B'+mode]))};
const channels={AM:12000,SAM:12000,DSB:12000,FM:12500,WFM:180000,USB:6000,LSB:6000,CW:2400,'CW-R':2400};
const offset={label:'Deslocamento (Hz)',initial:0,min:-25000,max:25000,step:1};
export const dspTextOutputs={
  CW_TEXT:{digitalMode:'CW',decode:decodeCW,fields:{
    offset,speed:{label:'Velocidade (WPM)',initial:18,min:5,max:60,step:1},
    threshold:{label:'Limiar (%)',initial:35,min:5,max:90,step:1}}},
  RTTY:{digitalMode:'RTTY',decode:decodeRTTY,fields:{
    offset,baud:{label:'Taxa de símbolos (Bd)',initial:45.45,min:35,max:102,step:'any'},
    shift:{label:'Separação (Hz)',initial:170,min:50,max:850,step:1},
    invert:{label:'Inverter marca e espaço',initial:false}}},
  ...Object.fromEntries(Object.keys(qpskModes).map(mode=>[mode,{digitalMode:mode,
    decode:(capture,options)=>decodePskVaricode(capture,{...options,mode}),
    fields:{offset,reverse:{label:'Inverter polaridade QPSK',initial:false}}}])),
  ...Object.fromEntries(Object.keys(pskModes).map(mode=>[mode,{digitalMode:mode,
    decode:(capture,options)=>decodePskVaricode(capture,{...options,mode}),fields:{offset}}]))
};

export function parseDspOutput(plan){
  const mode=plan.output===undefined?'IQ':plan.output;
  if(typeof mode!=='string'||!Object.hasOwn(dspOutputs,mode))
    throw new Error('Saída de recepção desconhecida no plano DSP.');
  return mode;
}

export function parseDspTextOptions(mode,options){
  const fields=Object.hasOwn(dspTextOutputs,mode)?dspTextOutputs[mode].fields:null;
  if(options===undefined)options={};
  else if(!fields||!options||typeof options!=='object'||Array.isArray(options))
    throw new Error('Opções de recepção incompatíveis com a saída do plano DSP.');
  for(const key of Object.keys(options)){
    if(!Object.hasOwn(fields,key))throw new Error('Opção de recepção desconhecida no plano DSP.');
    const {label,initial,min,max,step}=fields[key],value=options[key];
    const valid=typeof initial==='boolean'?typeof value==='boolean':
      Number.isFinite(value)&&value>=min&&value<=max&&(step!==1||Number.isInteger(value));
    if(!valid)throw new Error('Valor inválido no plano DSP · '+label+'.');
  }
  return Object.fromEntries(Object.entries(fields??{}).map(([key,field])=>[
    key,Object.hasOwn(options,key)?options[key]:field.initial
  ]));
}

export function parseReceivePlan(plan){
  const a=parseReceiveRoute(plan);
  if(!Object.hasOwn(plan,'branch'))return {A:a,B:null};
  const b=plan.branch;
  if(!b||typeof b!=='object'||Array.isArray(b)||
    Object.keys(b).some(key=>!['blocks','output','outputOptions'].includes(key)))
    throw new Error('A via B precisa ter seus próprios blocos, saída e ajustes.');
  return {A:a,B:parseReceiveRoute({...b,format:plan.format,version:plan.version})};
}

function parseReceiveRoute(plan){
  const blocks=parseDspPlan(plan);
  const mode=parseDspOutput(plan);
  const options=parseDspTextOptions(mode,plan.outputOptions);
  return {blocks,output:mode,outputOptions:options};
}

export function runReceivePlan(input,plan){
  const {A,B}=parseReceivePlan(plan);
  if(!B)return runReceiveRoute(input,plan,A);
  const run=(route,label)=>{
    try{return runReceiveRoute(input,plan,route);}
    catch(error){throw new Error('Via '+label+' · '+error.message);}
  };
  const primary=run(A,'A');
  return {...primary,branch:run(B,'B')};
}

function runReceiveRoute(input,plan,{blocks,output:mode,outputOptions:options}){
  const result=runDsp(input,{format:plan.format,version:plan.version,blocks});
  const capture={iq:result.iq,rate:result.rate};
  if(mode==='IQ')return result;
  if(mode==='APRS'){
    if(capture.iq.length/2/capture.rate>20)
      throw new Error('Selecione até 20 s de I/Q para esta saída APRS.');
    return {...result,terminal:{mode,frames:decodeAprs(capture,0,{clockSearch:true})}};
  }
  if(Object.hasOwn(dspTextOutputs,mode)){
    const {digitalMode,decode}=dspTextOutputs[mode];
    const sideband=mode==='RTTY'?options.shift/2:0;
    if(Math.abs(options.offset)+sideband>=capture.rate/2)
      throw new Error('Ajuste o deslocamento e a separação para dentro da janela da saída I/Q.');
    return {...result,terminal:{mode,digitalMode,options,decoded:decode(capture,options)}};
  }
  if(mode==='WFM'&&capture.rate<192000)
    throw new Error('Mantenha pelo menos 192 kS/s após os filtros para FM comercial.');
  const audio=demodulate(capture,mode,{channelWidth:channels[mode],
    bandwidth:mode==='WFM'?15000:6000,stereo:mode==='WFM'});
  return {...result,terminal:{mode,audio}};
}
