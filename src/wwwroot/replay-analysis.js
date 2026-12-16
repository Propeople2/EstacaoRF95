import {fftSpectrum,sigmf} from './signal.js';
import {packSigmfArchive,withSigmfArchiveMetadata,sourceSampleCenters} from './sigmf-archive.js';
import {sliceSessionClipOrigin} from './recording-index.js';

export async function packReplayAnalysis(capture,first,end,lowHz,highHz,model=null){
  const result=analyzeReplayIq(capture,first,end,lowHz,highHz);
  if(!result.windows)throw Error(result.warnings.join('. '));
  const iq=capture.iq.subarray(2*first,2*end),firstSample=result.firstSample;
  const sessionClipOrigin=capture.sessionClipOrigin?sliceSessionClipOrigin(capture.sessionClipOrigin,firstSample,end-first):null;
  const part=sessionClipOrigin?.parts[0];
  const stamp=Date.parse(part?.partUtc??capture.time);
  const time=Number.isFinite(stamp)?new Date(stamp+1000*(part?.offsetInPart??first)/capture.rate).toISOString():null;
  let sourceRegion=capture.sourceRegion;
  if(sourceRegion){
    const centers=sourceSampleCenters(sourceRegion,sourceRegion.rate/capture.rate,firstSample-capture.sourceRegionBase,end-first);
    sourceRegion={...sourceRegion,firstOutputSourceSample:centers.first};
  }
  const cut={...capture,firstSample,time,triggerSample:null,iq};
  const meta=withSigmfArchiveMetadata(sigmf(cut),{...cut,sessionClipOrigin,sourceRegion,sampleCount:end-first});
  meta.global['rf95:replay_analysis']={format:1,engine:'rf95-spectrum/1',modelVersion:model?.version??null,
    ...(model?{model}:{}),
    lowHz,highHz,gainDb:Number.isFinite(capture.gainDb)?capture.gainDb:null,result};
  return packSigmfArchive('analise-local',meta,iq);
}

export function analyzeReplayIq(capture,first,end,lowHz,highHz){
  const rate=capture.rate,baseHz=capture.frequency*1e6-rate/2;
  if(!Number.isSafeInteger(first)||!Number.isSafeInteger(end)||first<0||end<=first||2*end>capture.iq.length)
    throw Error('O trecho solicitado está incompleto.');
  if(!(lowHz>=baseHz && highHz<=baseHz+rate && highHz>lowHz))throw Error('Faixa fora da captura.');
  const iq=capture.iq.subarray(2*first,2*end),pairs=end-first;
  const result={centerHz:(lowHz+highHz)/2,widthHz:highHz-lowHz,seconds:pairs/rate,
    firstSample:(capture.firstSample??0)+first,endSampleExclusive:(capture.firstSample??0)+end,
    peakHz:null,snrDb:null,windows:0,warnings:[]};
  if(capture.sessionClipOrigin){
    try{sliceSessionClipOrigin(capture.sessionClipOrigin,result.firstSample,pairs);}
    catch{result.warnings.push('Trecho incompleto: o mapa de origem não cobre as amostras continuamente');return result;}
  }
  let clipped=0;
  for(let i=0;i<iq.length;i++)if(iq[i]===127||iq[i]===-128)clipped++;
  if(clipped)result.warnings.push('Amostras I/Q no limite de amplitude: possível saturação');
  if(pairs<256){result.warnings.push('Trecho curto demais para medir o espectro');return result;}
  let size=256;
  while(size<4096 && size*2<=pairs && rate/size>result.widthHz/8)size*=2;
  const lo=Math.ceil((lowHz-baseHz)*size/rate),hi=Math.ceil((highHz-baseHz)*size/rate);
  if(lo>=hi){result.warnings.push('Faixa mais estreita que a resolução da FFT');return result;}
  const windows=Math.min(64,Math.floor(pairs/size)),power=new Float64Array(size);
  for(let w=0;w<windows;w++){
    const offset=Math.round(w*(pairs-size)/Math.max(1,windows-1));
    const spectrum=fftSpectrum(iq,size,offset,true);
    for(let k=0;k<size;k++)power[k]+=spectrum[k];
  }
  result.windows=windows;
  const noise=[],guard=2;
  let peak=lo,total=0;
  for(let k=0;k<size;k++){
    if(k>=lo&&k<hi){total+=power[k];if(power[k]>power[peak])peak=k;}
    else if(k<lo-guard||k>=hi+guard)noise.push(power[k]);
  }
  if(total>0)result.peakHz=baseHz+peak*rate/size;
  noise.sort((a,b)=>a-b);
  // For averaged white-noise periodograms the median is below the mean.
  const medianRatio=windows===1?Math.LN2:(1-1/(9*windows))**3;
  const floor=noise[Math.floor(noise.length/2)]*(hi-lo)/medianRatio;
  if(noise.length>=8 && floor>0 && total>floor)result.snrDb=10*Math.log10((total-floor)/floor);
  if(total===0||(floor>0&&total<3*floor))result.warnings.push('Sinal fraco ou indistinguível do ruído');
  if(result.snrDb===null)result.warnings.push('SNR indisponível para esta seleção');
  return result;
}
