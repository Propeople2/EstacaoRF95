import {clamp} from './signal.js';

export const dspBlocks={
  center:{label:'Deslocar centro',unit:'Hz',initial:24000},
  dc:{label:'Remover média I/Q'},
  lowpass:{label:'Passa-baixas FIR',unit:'Hz',initial:12000},
  highpass:{label:'Passa-altas FIR',unit:'Hz',initial:12000},
  notch:{label:'Rejeita-faixa I/Q',unit:'Hz',initial:1000},
  decimate:{label:'Decimar com filtro',unit:'×',initial:4},
  skip:{label:'Avançar início do I/Q',unit:'ms',initial:20},
  limit:{label:'Limitar duração do I/Q',unit:'ms',initial:100},
  agc:{label:'Controle automático de ganho',unit:'dBFS',initial:-18},
  conjugate:{label:'Inverter polaridade Q'}
};
export const dspInputLimit=4_000_000;
const factors=[2,3,4,5,8,10,16];

export function channelDspPlan({rate,center,tunedHz,widthHz}){
  if(!Number.isInteger(rate)||rate<24000||rate>20e6||!Number.isInteger(center)||
    !Number.isInteger(tunedHz)||!Number.isInteger(widthHz)||widthHz<900||widthHz>220000)
    throw new Error('Use uma captura I/Q válida e selecione um filtro RF de 900 a 220.000 Hz.');
  const offset=tunedHz-center,cutoff=Math.round(widthHz/2);
  shiftedDspCenter(center,rate,offset);
  if(Math.abs(offset)+widthHz/2>rate*.45)
    throw new Error('A sintonia e a largura do filtro precisam caber na janela I/Q.');
  const minimum=Math.max(24000,widthHz*2);
  const candidates=[{rate,steps:[]}],seen=new Set([rate]);
  let best=candidates[0];
  for(const item of candidates){
    if(item.rate<best.rate)best=item;
    for(const factor of factors){
      const output=item.rate/factor;
      if(!Number.isInteger(output)||output<minimum||seen.has(output))continue;
      seen.add(output);
      candidates.push({rate:output,steps:[...item.steps,{type:'decimate',value:factor}]});
    }
  }
  dspFir('lowpass',cutoff,best.rate);
  const blocks=[...(offset?[{type:'center',value:offset}]:[]),...best.steps,{type:'lowpass',value:cutoff}];
  return {format:'estacao-rf95-dsp',version:1,blocks,rate:best.rate};
}

export function previewReplayChannel(capture,first,end,low,high,preserveRate=false){
  if(!Number.isSafeInteger(first)||!Number.isSafeInteger(end)||first<0||end>capture.iq.length/2||end-first<64||
      end-first>dspInputLimit)
    throw new Error('Selecione entre 64 e '+dspInputLimit+' pares I/Q disponíveis.');
  const center=Math.round(capture.frequency*1e6),tunedHz=Math.round((low+high)/2),widthHz=Math.round(high-low);
  let plan;
  if(preserveRate){
    const offset=tunedHz-center,cutoff=Math.round(widthHz/2);
    if(Math.abs(offset)+cutoff>capture.rate*.45)
      throw new Error('A faixa selecionada deve ficar dentro da banda útil para o filtro XCiT.');
    const blocks=[...(offset?[{type:'center',value:offset}]:[]),{type:'lowpass',value:cutoff}];
    plan={format:'estacao-rf95-dsp',version:1,blocks,rate:capture.rate};
  }else plan=channelDspPlan({rate:capture.rate,center,tunedHz,widthHz});
  let rate=capture.rate,pairs=end-first,offset=0;
  for(const {type,value} of plan.blocks){
    if(type==='center')continue;
    const {coefficients,factor}=dspFir(type,value,rate);
    const taps=coefficients.length;
    if(pairs<taps+16)throw new Error('O trecho é curto demais para a ordem do filtro.');
    offset+=(taps-1)/2*capture.rate/rate;
    pairs=1+Math.floor((pairs-taps)/factor);
    rate/=factor;
  }
  return {plan,center,tunedHz,widthHz,pairs,offset};
}

export function parseDspPlan(data){
  if(data?.format!=='estacao-rf95-dsp'||data.version!==1||!Array.isArray(data.blocks)||
    !data.blocks.length||data.blocks.length>12)throw new Error('O plano precisa ter de 1 a 12 blocos no formato DSP da Estação RF 95.');
  return data.blocks.map(block=>{
    if(!block||!Object.hasOwn(dspBlocks,block.type))throw new Error('Bloco DSP desconhecido.');
    const schema=dspBlocks[block.type];
    if(!schema.unit)return {type:block.type};
    if(!Number.isInteger(block.value)||Math.abs(block.value)>10_000_000)
      throw new Error('Informe um valor inteiro no bloco '+schema.label+'.');
    return {type:block.type,value:block.value};
  });
}

export function dspFir(type,value,rate){
  const decimate=type==='decimate';
  if(decimate){
    if(!factors.includes(value)||rate%value!==0||rate/value<24000)
      throw new Error('Use um fator 2, 3, 4, 5, 8, 10 ou 16 com taxa divisível e saída de pelo menos 24 kS/s.');
  }else if(value<rate*.008||value>rate*.45){
    throw new Error('Escolha um corte entre 0,8% e 45% da taxa. Reduza a taxa primeiro para filtros estreitos.');
  }
  const factor=decimate?value:1;
  const cutoff=decimate?rate/factor*.35:value;
  const taps=decimate?Math.max(31,12*factor+1):Math.min(255,Math.max(31,Math.ceil(rate/cutoff*3)|1));
  const half=(taps-1)/2;
  const coefficients=new Float64Array(taps);
  let sum=0;
  for(let i=0;i<taps;i++){
    const tap=i-half, normalized=cutoff/rate;
    const value=tap?Math.sin(2*Math.PI*normalized*tap)/(Math.PI*tap):2*normalized;
    const phase=2*Math.PI*i/(taps-1);
    coefficients[i]=value*(.42-.5*Math.cos(phase)+.08*Math.cos(2*phase));
    sum+=coefficients[i];
  }
  for(let i=0;i<taps;i++)coefficients[i]/=sum;
  if(type==='highpass'){
    for(let i=0;i<taps;i++)coefficients[i]=-coefficients[i];
    coefficients[half]+=1;
  }
  return {coefficients,factor};
}

function fir(iq,{coefficients,factor}){
  const taps=coefficients.length,half=(taps-1)/2,samples=iq.length/2;
  if(samples<taps+16)throw new Error('O trecho é curto demais para a ordem do filtro.');
  const output=new Float32Array(2*(1+Math.floor((samples-taps)/factor)));
  for(let i=0;i<output.length/2;i++){
    let re=0,im=0,source=i*factor*2;
    for(let tap=0;tap<taps;tap++,source+=2){
      re+=coefficients[tap]*iq[source];
      im+=coefficients[tap]*iq[source+1];
    }
    output[i*2]=re;output[i*2+1]=im;
  }
  return {iq:output,skipped:half};
}

export function shiftedDspCenter(center,rate,offset){
  if(Math.abs(offset)>rate*.45||center+offset<1e6||center+offset>6e9)
    throw new Error('O novo centro precisa ficar na janela de I/Q e na faixa da estação.');
  return center+offset;
}

function shift(iq,rate,offset){
  const omega=-2*Math.PI*offset/rate;
  const stepI=Math.cos(omega),stepQ=Math.sin(omega);
  let phaseI=1,phaseQ=0;
  for(let i=0;i<iq.length;i+=2){
    const re=iq[i],im=iq[i+1];
    iq[i]=re*phaseI-im*phaseQ;
    iq[i+1]=re*phaseQ+im*phaseI;
    const next=phaseI*stepI-phaseQ*stepQ;
    phaseQ=phaseI*stepQ+phaseQ*stepI;phaseI=next;
    if((i&8191)===8190){
      const length=Math.hypot(phaseI,phaseQ);
      phaseI/=length;phaseQ/=length;
    }
  }
}

function dcRemove(iq){
  let sumI=0,sumQ=0;
  const count=iq.length/2;
  for(let i=0;i<iq.length;i+=2){sumI+=iq[i];sumQ+=iq[i+1];}
  const dcI=sumI/count,dcQ=sumQ/count;
  for(let i=0;i<iq.length;i+=2){iq[i]-=dcI;iq[i+1]-=dcQ;}
}

function rejectTone(iq,rate,offset){
  const radius=.985;
  const phase=2*Math.PI*offset/rate;
  const re=Math.cos(phase),im=Math.sin(phase);
  const gain=(1+radius)/2;
  let historyI=0,historyQ=0;
  for(let i=0;i<iq.length;i+=2){
    const currentI=iq[i],currentQ=iq[i+1];
    // One complex pole and zero attenuate the selected sideband only.
    const rotatedI=re*historyI-im*historyQ,rotatedQ=im*historyI+re*historyQ;
    const responseI=currentI-rotatedI,responseQ=currentQ-rotatedQ;
    historyI=currentI-radius*responseI;historyQ=currentQ-radius*responseQ;
    iq[i]=gain*responseI;iq[i+1]=gain*responseQ;
  }
  return rate*Math.acos(2*radius/(1+radius*radius))/Math.PI;
}

function rms(iq){
  let power=0;
  for(let i=0;i<iq.length;i++)power+=iq[i]*iq[i];
  return power?10*Math.log10(power/(iq.length/2)):null;
}

function autoGain(iq,rate,targetDb){
  const attack=1-Math.exp(-1/(.002*rate));
  const release=1-Math.exp(-1/(.080*rate));
  const target=10**(targetDb/20);
  const floor=(1/128)**2;
  let level=Math.max(floor,iq[0]**2+iq[1]**2);
  for(let index=0;index<iq.length;index+=2){
    const power=iq[index]**2+iq[index+1]**2;
    level+=(power-level)*(power>level?attack:release);
    const gain=clamp(target/Math.sqrt(Math.max(floor,level)),.125,32);
    iq[index]*=gain;
    iq[index+1]*=gain;
  }
}

export const offlineFmInputLimit=12_000_000;

export function runDsp(input,plan,inputLimit=dspInputLimit){
  if(!(input.iq instanceof Int8Array))throw new Error('Entrada DSP inválida.');
  const result=runDspFloat(input,plan,inputLimit);
  return {...result,...encodeDspIq(result.iq)};
}

export function runDspFloat(input,plan,inputLimit=dspInputLimit){
  const blocks=parseDspPlan(plan);
  if(!(input.iq instanceof Int8Array||input.iq instanceof Float32Array)||input.iq.length%2!==0||
    input.iq.length<128||input.iq.length>Math.min(inputLimit,offlineFmInputLimit)*2||
    !Number.isInteger(input.rate)||input.rate<24000||input.rate>20_000_000||
    !Number.isInteger(input.center)||input.center<1e6||input.center>6e9)throw new Error('Entrada DSP inválida.');
  let rate=input.rate,center=input.center,offset=0;
  let iq=input.iq instanceof Float32Array?input.iq.slice():Float32Array.from(input.iq,value=>value/128);
  const log=[{name:'Entrada I/Q',samples:iq.length/2,rate,center,rms:rms(iq)}];
  for(const block of blocks){
    const {type,value}=block;
    let note='';
    if(type==='center'){
      center=shiftedDspCenter(center,rate,value);
      shift(iq,rate,value);
      note=(value>0?'+':'')+value+' Hz';
    }else if(type==='dc'){
      dcRemove(iq);
    }else if(type==='conjugate'){
      for(let i=1;i<iq.length;i+=2)iq[i]=-iq[i];
      note='Eixo de frequência refletido em torno do centro';
    }else if(type==='agc'){
      if(value < -48 || value > -3)throw new Error('Escolha um alvo RMS entre −48 e −3 dBFS para o AGC.');
      autoGain(iq,rate,value);
      note='Alvo '+value+' dBFS RMS · ataque 2 ms · retorno 80 ms';
    }else if(type==='notch'){
      if(Math.abs(value)>rate*.45)throw new Error('Escolha um desvio dentro de ±45% da taxa I/Q para o rejeita-faixa.');
      const width=rejectTone(iq,rate,value);
      note=(value>0?'+':'')+value+' Hz em relação ao centro · largura a −3 dB: '+Math.round(width)+' Hz';
    }else if(type==='skip'||type==='limit'){
      const count=Math.round(value*rate/1000);
      const advance=type==='skip';
      const remaining=advance?iq.length/2-count:count;
      if(count<0||remaining<64||remaining>iq.length/2)
        throw new Error('A janela do bloco '+dspBlocks[type].label+' precisa caber no trecho e manter ao menos 64 pares I/Q.');
      iq=advance?iq.subarray(count*2):iq.subarray(0,count*2);
      if(advance)offset+=count*input.rate/rate;
      note=value+' ms · '+count+' pares I/Q';
    }else if(['lowpass','highpass','decimate'].includes(type)){
      const filter=dspFir(type,value,rate);
      const filtered=fir(iq,filter);
      iq=filtered.iq;offset+=filtered.skipped*input.rate/rate;
      rate/=filter.factor;
      note=type==='decimate'?'÷'+value+' · filtro anti-alias':value+' Hz · '+filter.coefficients.length+' coeficientes';
    }
    log.push({name:dspBlocks[type].label,note,samples:iq.length/2,rate,center,rms:rms(iq)});
  }
  return {iq,rate,center,offset,log};
}

export function encodeDspIq(iq){
  let clips=0;
  const result=Int8Array.from(iq,value=>{
    const digital=Math.round(value*128);
    if(digital>127||digital<-128)clips++;
    return clamp(digital,-128,127);
  });
  return {iq:result,clips};
}
