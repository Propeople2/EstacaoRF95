import {createDemodulator,fftSpectrum,channelReadings} from './signal.js';
import {createRdsMonitor} from './rds.js';
import {createCwStream} from './digital.js';

export function liveBlockLayout(rate,milliseconds=130){
  const clockStride=Math.max(1,Math.round(rate/400000));
  const sampleGroup=clockStride*8;
  const blockBytes=Math.max(1,Math.floor(rate*milliseconds/1000/sampleGroup))*sampleGroup*2;
  return {clockStride,sampleGroup,blockBytes};
}

export function liveReceiver(rate, milliseconds=130) {
  const {clockStride,sampleGroup,blockBytes}=liveBlockLayout(rate,milliseconds);
  const channels=[{},{}];
  let cwReader=null;

  function demodulate(index,iq,config) {
    if(!config){
      channels[index]={};
      return null;
    }
    const {trackingHz=0,...fixedOptions}=config.options;
    const key=JSON.stringify({mode:config.mode,rds:config.rds,options:fixedOptions});
    let channel=channels[index];
    if(channel.key!==key){
      const usableRate=rate/clockStride;
      const rds=config.rds===true&&config.mode==='WFM'&&usableRate>=128000?createRdsMonitor(usableRate):null;
      channel={key,rds,nextRds:1.75,dsp:createDemodulator(rate,config.mode,{...config.options,clockStride,
        ...(rds?{multiplexSink:rds.push}:{})})};
      channels[index]=channel;
    }
    const audio=channel.dsp.process(iq,trackingHz);
    if(channel.rds&&channel.rds.seconds>=channel.nextRds){
      channel.nextRds=channel.rds.seconds+1.5;
      audio.rds=channel.rds.read();
    }
    return audio;
  }

  function process(iq,primary,dual,secondary) {
    const complete=iq.subarray(0,iq.length-iq.length%(sampleGroup*2));
    const left=demodulate(0,complete,primary);
    if(primary.cw){
      const key=JSON.stringify(primary.cw);
      if(cwReader?.key!==key)cwReader={key,read:createCwStream(rate,primary.cw)};
      left.cw=cwReader.read(complete);
    }else cwReader=null;
    const other=demodulate(1,complete,dual?secondary:null);
    if(!dual)return left;
    return {...left,right:other?.audio??new Float32Array(left.audio.length),
      channels:channelReadings(left,other),
      peak:Math.max(left.peak,other?.peak??0),
      rms:Math.hypot(left.rms,other?.rms??0)/Math.SQRT2,
      squelched:left.squelched&&(other?.squelched??true)};
  }

  return {blockBytes,process};
}

export function measureLiveBlock(receiver,iq,primary,dual,secondary){
  const audio=receiver.process(iq,primary,dual,secondary);
  const spectrumOffset=Math.min(1000,Math.max(0,iq.length/2-1024));
  const fft=fftSpectrum(iq,1024,spectrumOffset);
  let amplitude=0,windows=0,clipped=0;
  for(let index=0;index+1<iq.length;index+=64){
    amplitude+=Math.hypot(iq[index],iq[index+1])/128;
    if(iq[index]===127||iq[index]===-128)clipped++;
    if(iq[index+1]===127||iq[index+1]===-128)clipped++;
    windows++;
  }
  return {audio,fft,spectrumOffset,level:amplitude/Math.max(1,windows),clipPercent:100*clipped/Math.max(1,windows*2)};
}

export function liveProcessing(rate,signal,onFallback){
  const {blockBytes}=liveBlockLayout(rate,130);
  let worker,pending,local;
  try{worker=new Worker(new URL('./live-receiver-worker.js',import.meta.url),{type:'module'});}
  catch(error){onFallback(error.message);}

  function settle(callback,value){
    if(!pending)return;
    const {timer}=pending;
    pending=null;
    clearTimeout(timer);
    callback(value);
  }
  function retire(error){
    worker?.terminate();
    worker=null;
    if(pending)settle(pending.reject,error);
  }
  function fail(message){
    retire(new Error(message));
    if(!signal.aborted)onFallback(message);
  }
  if(worker){
    worker.addEventListener('message',({data})=>{
      if(!pending)return;
      if(data.error)fail(data.error);
      else settle(pending.resolve,data.result);
    });
    worker.addEventListener('error',event=>{
      event.preventDefault();
      fail('O processo de áudio encontrou um erro.');
    });
    worker.addEventListener('messageerror',()=>fail('O navegador não devolveu o bloco processado.'));
  }
  signal.addEventListener('abort',()=>retire(signal.reason),{once:true});

  async function process(iq,primary,dual,secondary){
    signal.throwIfAborted();
    if(pending)throw new Error('Uma leitura de áudio já está em processamento.');
    if(worker){
      const transfer=iq.slice();
      try{
        return await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>fail('O processo de áudio excedeu dois segundos.'),2000);
          pending={timer,resolve,reject};
          worker.postMessage({rate,iq:transfer,primary,dual,secondary},[transfer.buffer]);
        });
      }catch(error){
        signal.throwIfAborted();
        if(worker)fail(error.message);
      }
    }
    local??=liveReceiver(rate);
    return measureLiveBlock(local,iq,primary,dual,secondary);
  }
  return {blockBytes,process,get engine(){return worker?'worker':'local';}};
}
