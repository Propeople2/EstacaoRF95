import {fftSpectrum,fftWindows} from './signal.js';

export const windowLabels={hann:'Hann',blackman:'Blackman-Harris',flattop:'Flat-top'};
export function spectralSampleCount(size,windows){
  return size+(windows-1)*Math.floor(size/2);
}

export function fftWindowMetrics(rate,length,windowId){
  const window=fftWindows[windowId];
  let weight=0,energy=0;
  for(let bin=0;bin<length;bin++){
    const value=window(2*Math.PI*bin/(length-1));
    weight+=value;energy+=value*value;
  }
  return {binHz:rate/length,enbw:rate*energy/(weight*weight),weight,energy};
}

export function analyzeSpectrum(capture,{size,windows,windowId,detector,units,position},observeBlock){
  const {iq,rate}=capture;
  const samples=iq.length/2;
  const length=Math.min(size,2**Math.floor(Math.log2(samples)));
  if(length<1024)throw new Error('Abra I/Q com pelo menos 1.024 pares de amostras.');
  const hop=length/2;
  const count=Math.min(windows,1+Math.floor((samples-length)/hop));
  const used=spectralSampleCount(length,count);
  const start=Math.round(position*(samples-used));
  const {binHz,enbw,weight,energy}=fftWindowMetrics(rate,length,windowId);
  const normalized=units==='density'?rate*energy:weight*weight;
  const total=new Float64Array(length);
  if(detector==='min')total.fill(Infinity);
  const blocks=detector==='median'?[]:null;
  for(let block=0;block<count;block++){
    const power=fftSpectrum(iq,length,start+block*hop,true,windowId);
    if(observeBlock)observeBlock(power,normalized);
    if(blocks){blocks.push(power);continue;}
    for(let bin=0;bin<length;bin++){
      if(detector==='max')total[bin]=Math.max(total[bin],power[bin]);
      else if(detector==='min')total[bin]=Math.min(total[bin],power[bin]);
      else total[bin]+=power[bin]/count;
    }
  }
  if(blocks){
    const ordered=new Float64Array(count),middle=Math.floor(count/2);
    for(let bin=0;bin<length;bin++){
      for(let block=0;block<count;block++)ordered[block]=blocks[block][bin];
      ordered.sort();
      total[bin]=(ordered[middle]+ordered[Math.floor((count-1)/2)])/2;
    }
  }
  const scale=units==='density'?'dBFS/Hz':'dBFS';
  const levels=Array.from(total,power=>power>0?10*Math.log10(power/normalized):null);
  let peak=0;
  for(let bin=1;bin<length;bin++)if(total[bin]>total[peak])peak=bin;
  return {levels,length,binHz,enbw,count,scale,centerHz:Math.round(capture.frequency*1e6),
    peak:levels[peak]==null?null:peak,firstSample:(capture.firstSample??0)+start,source:capture.source,
    options:{windowId,detector,units}};
}

export function spectrumHistory(capture,plan){
  const frames=[];
  const summary=analyzeSpectrum(capture,{...plan,detector:'average'},(powers,normalized)=>{
    frames.push(powers.map(power=>power>0?10*Math.log10(power/normalized):null));
  });
  const {levels,...metadata}=summary;
  return {...metadata,hop:summary.length/2,
    inspectedSamples:spectralSampleCount(summary.length,summary.count),frames:frames.reverse()};
}

export function fftOccupancy(history,threshold){
  if(!Number.isFinite(threshold))throw new Error('Informe um limiar espectral válido.');
  const hits=new Uint16Array(history.length);
  for(const frame of history.frames){
    for(let bin=0;bin<hits.length;bin++){
      const level=frame[bin];
      if(level!==null&&level>=threshold)hits[bin]++;
    }
  }
  return hits;
}

export function compareSpectra(reference,current){
  if(!reference||!current)return null;
  if(['length','centerHz','binHz','enbw','scale','count'].some(key=>reference[key]!==current[key])||
    ['detector','windowId'].some(key=>reference.options[key]!==current.options[key]))return null;
  return current.levels.map((value,bin)=>Number.isFinite(value)&&Number.isFinite(reference.levels[bin])?
    value-reference.levels[bin]:null);
}

export function comparePeakMotion(reference,current){
  function observation(trace){
    let peak=-1;
    for(let bin=0;bin<trace.levels.length;bin++)
      if(Number.isFinite(trace.levels[bin])&&(peak<0||trace.levels[bin]>trace.levels[peak]))peak=bin;
    const floor=trace.levels.filter(Number.isFinite).sort((a,b)=>a-b);
    const guard={hann:3,blackman:5,flattop:6}[trace.options.windowId];
    const strong=peak>=0&&floor.length>=16&&trace.levels[peak]-floor[Math.floor(floor.length/2)]>=8;
    const distinct=strong&&!trace.levels.some((level,bin)=>Math.abs(peak-bin)>guard&&
      Number.isFinite(level)&&level>=trace.levels[peak]-6);
    const center=trace.centerHz,usableHalf=trace.binHz*trace.length*.45;
    return {centerHz:center,peakHz:peak<0?null:frequencyAt(trace,peak),binHz:trace.binHz,
      source:trace.source??null,utc:trace.time??null,firstSample:trace.firstSample,
      usableLowHz:center-usableHalf,usableHighHz:center+usableHalf,distinct};
  }
  const a=observation(reference),b=observation(current);
  const resolutionHz=Math.max(a.binHz,b.binHz),toleranceHz=2*resolutionHz;
  const centerShiftHz=b.centerHz-a.centerHz;
  const report={a,b,centerShiftHz,toleranceHz,peakShiftHz:a.peakHz!==null&&b.peakHz!==null?b.peakHz-a.peakHz:null,models:[]};
  const inconclusive=reason=>({...report,outcome:'inconclusive',reason});
  if(!a.distinct||!b.distinct)return inconclusive('Pico fraco, ausente ou concorrente em pelo menos uma observação.');
  if(Math.abs(centerShiftHz)<=2*toleranceHz)
    return inconclusive('Os centros estão próximos demais para distinguir as hipóteses com esta resolução.');
  const inside=(observation,hz)=>observation.usableLowHz<=hz&&hz<=observation.usableHighHz;
  if(!inside(a,a.peakHz)||!inside(b,b.peakHz)||!inside(b,a.peakHz)||!inside(a,b.peakHz))
    return inconclusive('Os dois picos precisam estar na faixa útil em comum entre as observações.');
  report.models=[
    {id:'fixed',expectedHz:a.peakHz,label:'Frequência absoluta fixa'},
    {id:'center',expectedHz:a.peakHz+centerShiftHz,label:'Acompanha o centro'},
    {id:'mirror',expectedHz:a.peakHz+2*centerShiftHz,label:'Imagem espelhada de portadora fixa'}
  ].map(model=>({...model,residualHz:b.peakHz-model.expectedHz}));
  const matches=report.models.filter(model=>Math.abs(model.residualHz)<=toleranceHz);
  if(matches.length!==1)return inconclusive('Nenhuma hipótese isolada explica os dois picos na tolerância da FFT.');
  const hit=matches[0];
  return {...report,outcome:hit.id==='fixed'?'external-evidence':'artifact-suspected',reason:hit.label,matched:hit.id};
}

export function readSpectrumReference(data){
  const {format,formatVersion,trace}=data??{};
  const {length,centerHz,binHz,enbw,count,options,scale,levels,source,time,firstSample}=trace??{};
  if(format!=='estacao-rf95-traco-fft'||formatVersion!==1||
      ![1024,2048,4096,8192,16384].includes(length)||
      !Number.isSafeInteger(centerHz)||centerHz<1e6||centerHz>6e9||
      !Number.isFinite(binHz)||binHz<=0||binHz*length>20e6||
      !Number.isFinite(enbw)||enbw<binHz||enbw>5*binHz||
      !Number.isInteger(count)||count<1||count>16||
      !options||!Object.hasOwn(windowLabels,options.windowId)||
      !['average','max','min','median'].includes(options.detector)||
      !['spectrum','density'].includes(options.units)||
      scale!==(options.units==='density'?'dBFS/Hz':'dBFS')||
      !Array.isArray(levels)||levels.length!==length||levels.some(level=>level!==null&&!Number.isFinite(level))||
      typeof source!=='string'||source.length>1024||
      (time!==null&&(typeof time!=='string'||!Number.isFinite(Date.parse(time))))||
      !Number.isSafeInteger(firstSample)||firstSample<0)
    throw new Error('Referência FFT inválida: confira a grade, os níveis e os metadados.');
  const {windowId,detector,units}=options;
  return {length,centerHz,binHz,enbw,count,options:{windowId,detector,units},scale,levels,source,time,firstSample};
}

export const frequencyAt=(spectrum,bin)=>spectrum.centerHz+(bin-spectrum.length/2)*spectrum.binHz;
export function binAt(spectrum,frequency){
  return Math.max(0,Math.min(spectrum.length-1,
    Math.round((frequency-spectrum.centerHz)/spectrum.binHz+spectrum.length/2)));
}

export function channelBands(spectrum,a,b,spacingHz=0){
  if(!Number.isInteger(a)||!Number.isInteger(b)||a===b)return null;
  const first=Math.min(a,b),last=Math.max(a,b);
  const size=last-first+1;
  const shift=spacingHz?Math.round(spacingHz/spectrum.binHz):size;
  const bounds=(from,to)=>({from,to,startHz:frequencyAt(spectrum,from)-spectrum.binHz/2,
    endHz:frequencyAt(spectrum,to)+spectrum.binHz/2,covered:from>=0&&to<spectrum.length});
  return {main:bounds(first,last),spacingHz:shift*spectrum.binHz,overlap:shift<size,
    lower:bounds(first-shift,last-shift),upper:bounds(first+shift,last+shift)};
}

export function fftReadout(spectrum,a=null,b=null,guardHz=0,spacingHz=0){
  const {levels,binHz,enbw,options,peak}=spectrum;
  if(peak===null)return null;
  const windowGuard={hann:3,blackman:5,flattop:6}[options.windowId];
  const guard=Math.max(windowGuard,Math.ceil(guardHz/binHz));
  const powers=levels.map(level=>Number.isFinite(level)?10**(level/10):0);
  const sum=powers.reduce((total,value)=>total+value,0);
  if(!sum)return null;
  const factor=options.units==='density'?binHz:binHz/enbw;
  const db=power=>power>0?10*Math.log10(power*factor):null;
  const noise=levels.filter(Number.isFinite).sort((x,y)=>x-y);
  const floor=noise.length?noise[Math.floor(noise.length*.5)]:null;
  let spur=null;
  for(let bin=1;bin<levels.length-1;bin++){
    if(Math.abs(bin-peak)<=guard||!Number.isFinite(levels[bin])||
      levels[bin]<(levels[bin-1]??-Infinity)||levels[bin]<=(levels[bin+1]??-Infinity))continue;
    if(spur===null||levels[bin]>levels[spur])spur=bin;
  }
  if(spur!==null&&(floor===null||levels[spur]-floor<6))spur=null;
  const result={guardHz:guard*binHz,peakHz:frequencyAt(spectrum,peak),spurHz:spur===null?null:frequencyAt(spectrum,spur),
    spurLevel:spur===null?null:levels[spur],separationDb:spur===null?null:levels[peak]-levels[spur],
    floor,channel:null,adjacent:null,occupied:null,totalDbfs:null};
  if(options.detector!=='average')return result;
  let low=-1,high=levels.length-1,accumulated=0;
  for(let bin=0;bin<powers.length;bin++){
    accumulated+=powers[bin];
    if(low<0&&accumulated>=sum*.005)low=bin;
    if(accumulated>=sum*.995){high=bin;break;}
  }
  result.totalDbfs=db(sum);
  result.occupied={startHz:frequencyAt(spectrum,low)-binHz/2,endHz:frequencyAt(spectrum,high)+binHz/2,
    widthHz:(high-low+1)*binHz};
  if(Number.isInteger(a)&&Number.isInteger(b)){
    const first=Math.min(a,b),last=Math.max(a,b);
    const sumBins=(from,to)=>powers.slice(from,to+1).reduce((total,value)=>total+value,0);
    const integrated=(from,to)=>db(sumBins(from,to));
    const bins=last-first+1,channelPower=sumBins(first,last);
    const lowEnd=first-guard-1,highStart=last+guard+1;
    const hasNoiseReference=lowEnd-bins+1>=0&&highStart+bins<=powers.length;
    const noisePower=hasNoiseReference?(sumBins(lowEnd-bins+1,lowEnd)+sumBins(highStart,highStart+bins-1))/2:null;
    const snrDb=noisePower>0&&channelPower>noisePower?10*Math.log10((channelPower-noisePower)/noisePower):null;
    result.channel={startHz:frequencyAt(spectrum,first)-binHz/2,endHz:frequencyAt(spectrum,last)+binHz/2,
      powerDbfs:db(channelPower),snrDb,estimatedNoiseDbfs:db(noisePower)};
    const bands=channelBands(spectrum,a,b,spacingHz);
    if(bands){
      const side=({from,to,covered,startHz,endHz})=>{
        const powerDbfs=covered&&!bands.overlap?integrated(from,to):null;
        const main=result.channel.powerDbfs;
        return {startHz,endHz,covered,powerDbfs,relativeDb:powerDbfs!==null&&main!==null?powerDbfs-main:null};
      };
      result.adjacent={spacingHz:bands.spacingHz,overlap:bands.overlap,lower:side(bands.lower),upper:side(bands.upper)};
    }
  }
  return result;
}

export function detectSpectralBands(spectrum,{marginDb,minimumBins,ignoreDc}){
  const {levels,length}=spectrum;
  const step=32,radius=96;
  const counts=Math.ceil((length-1)/step)+1;
  const anchors=Array.from({length:counts},(_,index)=>{
    const bin=index*step;
    const available=levels.slice(Math.max(0,bin-radius),bin+radius+1).filter(Number.isFinite).sort((a,b)=>a-b);
    return available.length>=16?available[Math.floor((available.length-1)*.35)]:null;
  });
  const floor=levels.map((_,bin)=>{
    const index=Math.floor(bin/step),a=anchors[index],b=anchors[index+1];
    return Number.isFinite(a)&&Number.isFinite(b)?a+(b-a)*(bin%step)/step:a??b??null;
  });
  const candidates=[];
  const start=Math.ceil(length*.05),end=Math.floor(length*.95);
  const dcGuard={hann:3,blackman:5,flattop:6}[spectrum.options.windowId];
  let band=null;
  const close=()=>{
    if(band&&band.last-band.first+1>=minimumBins){
      const {first,last,peak}=band;
      const lowerHz=frequencyAt(spectrum,first)-spectrum.binHz/2;
      const upperHz=frequencyAt(spectrum,last)+spectrum.binHz/2;
      candidates.push({...band,lowerHz,upperHz,widthHz:upperHz-lowerHz,peakHz:frequencyAt(spectrum,peak),
        peakLevel:levels[peak],localFloor:floor[peak],marginDb:levels[peak]-floor[peak],
        boundary:first===start||last===end-1});
    }
    band=null;
  };
  for(let bin=start;bin<end;bin++){
    const covered=Number.isFinite(levels[bin])&&Number.isFinite(floor[bin])&&(!ignoreDc||Math.abs(bin-length/2)>dcGuard);
    const hit=covered&&levels[bin]-floor[bin]>=marginDb;
    if(!hit){
      if(!covered||(band&&bin-band.last>1))close();
      continue;
    }
    if(!band)band={first:bin,last:bin,peak:bin};
    band.last=bin;
    if(levels[bin]>levels[band.peak])band.peak=bin;
  }
  close();
  return {floor,candidates:candidates.sort((a,b)=>b.peakLevel-a.peakLevel||a.peakHz-b.peakHz)};
}
