import {liveProcessing,liveBlockLayout} from './live-receiver.js';

// One private receiver session. No Web Audio graph, recorder, or shared radio state.
// frequency is MHz, sampleRate (I/Q) and the returned mono rate are Hz.
export async function preview146({source,options,frequency,signal,post}){
  signal?.throwIfAborted();
  const route=source==='live'?'hackrf/listen':source==='pluto'?'pluto/listen':null;
  const validRate=rate=>Number.isInteger(rate)&&rate>=320000&&rate<=20000000;
  if(!route||!Number.isFinite(frequency)||frequency<88||frequency>108||!validRate(options?.sampleRate))
    throw Error('WFM · confira a fonte, a sintonia e a taxa de amostras.');

  const request=new AbortController(),stop=request.signal;
  const abort=()=>request.abort(signal.reason);
  signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(()=>request.abort(new DOMException('WFM · tempo de leitura excedido.','TimeoutError')),15000);
  let reader;
  const cancel=()=>{reader?.cancel(stop.reason).catch(()=>{});};

  try{
    const hz=Math.round(frequency*1e6);
    const response=await post(route,{...options,frequency:hz},stop);
    if(!response?.body||response.ok===false){
      response?.body?.cancel().catch(()=>{});
      throw Error('WFM · fluxo I/Q indisponível.');
    }
    reader=response.body.getReader();
    if(stop.aborted){cancel();stop.throwIfAborted();}
    stop.addEventListener('abort',cancel,{once:true});
    const rate=Number(response.headers.get('X-IQ-Rate')??options.sampleRate);
    const offsetHz=hz-Number(response.headers.get('X-IQ-Frequency')??hz);
    if(!validRate(rate)||!Number.isFinite(offsetHz)||Math.abs(offsetHz)+95000>rate/2)
      throw Error('WFM · canal fora da janela recebida.');

    const receiver=liveProcessing(rate,stop,()=>{});
    const engine=receiver.engine;
    const primary={mode:'WFM',options:{offsetHz,channelWidth:180000,bandwidth:15000,deemphasis:75,stereo:false,squelch:0}};
    const {sampleGroup}=liveBlockLayout(rate);
    const monoRate=rate/sampleGroup,frames=Math.floor(monoRate*3.2);
    const pcm=new Float32Array(frames);
    const block=new Int8Array(receiver.blockBytes);
    let used=0,copied=0;
    // An HTTP chunk can split even an individual I/Q pair. Accumulate bytes so
    // only complete decimation groups enter the same continuous DSP session.
    while(copied<frames){
      const {value,done}=await reader.read();
      stop.throwIfAborted();
      if(done)throw Error('WFM · prévia interrompida antes de 3,2 s.');
      for(let pos=0;pos<value.length&&copied<frames;){
        const limit=Math.min(block.length,(frames-copied)*sampleGroup*2);
        const take=Math.min(limit-used,value.length-pos);
        block.set(value.subarray(pos,pos+take),used);used+=take;pos+=take;
        if(used!==limit)continue;
        const {audio}=await receiver.process(block.subarray(0,used),primary,false,null);
        stop.throwIfAborted();
        if(receiver.engine!==engine||audio.sampleRate!==monoRate||audio.audio.length!==used/(2*sampleGroup))
          throw Error('WFM · descontinuidade na demodulação.');
        pcm.set(audio.audio,copied);copied+=audio.audio.length;used=0;
      }
    }
    return {audio:pcm,rate:monoRate};
  }catch(e){
    stop.throwIfAborted();
    throw e;
  }finally{
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
    request.abort();
    reader?.releaseLock();
  }
}

