function counters(session){
  return {bytes:session.bytes,iqBlocks:session.blocks,draws:session.spectrumDraws,
    waterfallDraws:session.waterfallDraws,waterfallRowsProduced:session.waterfallRowsProduced,
    waterfallNewHeadDraws:session.waterfallNewHeadDraws,waterfallPaintMs:session.waterfallPaintMs,
    queuedAudio:session.queuedAudio,underruns:session.gaps,discardedAudio:session.dropped,
    processedIqPairs:session.processedIqPairs,processingOverruns:session.processingOverruns,
    scheduledAudioMs:Math.round(session.scheduledAudioMs),recoverySilenceMs:Math.round(session.recoverySilenceMs)};
}

export function scheduleReceptionAudio(session,clock,duration){
  let start=session.nextTime;
  if(start<=clock){
    const cushion=session.minimumAudioBufferMs/1000;
    if(session.firstStart!==undefined){
      session.gaps++;
      session.recoverySilenceMs+=(clock-start)*1000+session.minimumAudioBufferMs;
    }
    start=clock+cushion;
  }
  if(start>=clock+session.minimumAudioBufferMs/1000+.8){
    session.dropped++;
    return null;
  }
  session.firstStart??=start;
  session.nextTime=start+duration;
  session.queuedAudio++;
  session.scheduledAudioMs+=duration*1000;
  return start;
}

export function receptionMetrics(session,now,final=false){
  const current=counters(session);
  const deltaMs=now-session.metricsAt;
  if(deltaMs<(final?100:750))return;
  const previous=session.metricsCounters;
  const waterfallDraws=current.waterfallDraws-previous.waterfallDraws;
  const point={elapsedMs:Math.round(now-session.startAt),durationMs:Math.round(deltaMs),
    inputMiBs:(current.bytes-previous.bytes)*1000/(1048576*deltaMs),
    spectrumFps:(current.draws-previous.draws)*1000/deltaMs,
    waterfallFps:waterfallDraws*1000/deltaMs,
    waterfallNewHeadFps:(current.waterfallNewHeadDraws-previous.waterfallNewHeadDraws)*1000/deltaMs,
    waterfallMeanPaintMs:waterfallDraws?(current.waterfallPaintMs-previous.waterfallPaintMs)/waterfallDraws:null,
    audioBufferMs:Math.max(0,Math.round((session.nextTime-session.context.currentTime)*1000)),
    processingMs:session.processingMs??null,...current};
  session.metricsAt=now;
  session.metricsCounters=current;
  session.metrics.push(point);
  if(session.metrics.length>120)session.metrics.shift();
}

export function startReceptionMetrics(session,now){
  Object.assign(session,{startAt:now,metricsAt:now,metrics:[],spectrumDraws:0,queuedAudio:0,
    waterfallDraws:0,waterfallRowsProduced:0,waterfallNewHeadDraws:0,waterfallPaintMs:0,
    waterfallHeadSample:null,waterfallCanvas:null,
    firstByteMs:null,headersMs:null,outcome:'Abrindo fluxo I/Q',processedIqPairs:0,
    processingOverruns:0,processingHistory:new Float64Array(256),scheduledAudioMs:0,recoverySilenceMs:0});
  session.metricsCounters=counters(session);
}

export function recordReceptionWaterfall(session,elapsedMs,sample,width,height,held){
  session.waterfallDraws++;
  session.waterfallPaintMs+=elapsedMs;
  session.waterfallCanvas={width,height};
  if(!held&&Number.isSafeInteger(sample)&&
    (session.waterfallHeadSample===null||sample>session.waterfallHeadSample)){
    session.waterfallNewHeadDraws++;
    session.waterfallHeadSample=sample;
  }
}

export function endReceptionMetrics(session,now,utc){
  receptionMetrics(session,now,true);
  session.endedUtc=utc;
  session.endReason??='operator-stop';
}

export function interruptedReceptionNote(session){
  if(session.endReason==='source-error')return 'Falha na recepção';
  if(session.endReason==='source-eof')return 'Fluxo I/Q encerrado pela fonte';
  return 'Recepção interrompida pelo operador';
}

export function recordReceptionProcessing(session,pairs,rate,elapsedMs){
  session.processingMs=elapsedMs;
  session.processingBudgetMs=pairs*1000/rate;
  session.processingHistory[session.blocks%session.processingHistory.length]=elapsedMs;
  session.processedIqPairs+=pairs;
  if(elapsedMs>session.processingBudgetMs)session.processingOverruns++;
}

export function receptionSnapshot(session,now){
  const c=session.captureInfo;
  const history=session.processingHistory.slice(0,Math.min(session.blocks,session.processingHistory.length)).sort();
  const p95=history.length?history[Math.ceil(history.length*.95)-1]:null;
  const hackRfReportState=session.hackRfDiagnostics!==true?'disabled':
    session.hackRf?'reported':session.endedUtc?'unavailable':'waiting';
  return {receiver:session.label,startedUtc:session.startedUtc,endedUtc:session.endedUtc??null,outcome:session.outcome,
    endReason:session.endReason??null,discardedTrailingIqBytes:session.discardedTrailingIqBytes??null,
    elapsedMs:Math.round(now-session.startAt),headersMs:session.headersMs,firstByteMs:session.firstByteMs,
    centerHz:c?Math.round(c.frequency*1e6):null,configuredRate:session.configuredRate,sampleRate:c?.rate??null,
    audioEngine:session.audioEngine??null,processingMs:session.processingMs??null,
    minimumAudioBufferMs:session.minimumAudioBufferMs??null,
    hackRfDiagnostics:session.hackRfDiagnostics===true,hackRfReportState,hackRf:session.hackRf??null,
    processingBudgetMs:session.processingBudgetMs??null,processingP95Ms:p95,processingP95Blocks:history.length,
    clipPercent:session.clipPercent??null,
    reconnectAttempt:session.reconnectAttempt??0,
    totals:counters(session),waterfallCanvas:session.waterfallCanvas,usbSamplesLost:null,points:session.metrics.slice()};
}

export function audioPeakReading(previous,level,now){
  if(!previous||level>=previous.peak)return {peak:level,holdUntil:now+650,at:now};
  const elapsed=Math.max(0,now-Math.max(previous.at,previous.holdUntil));
  return {peak:Math.max(level,previous.peak-.055*elapsed),holdUntil:previous.holdUntil,at:now};
}
