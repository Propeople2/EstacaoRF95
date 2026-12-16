import {decodeMfskWave,mfskProfiles} from './mfsk16.js';
import {audioPcmRange,openAudioPcm} from './sstv.js';

const rate=8000;
const pictureModes={MFSK16:107,MFSK32:107,MFSK64:180};
const filterRadius=20;
const filter=Float64Array.from({length:filterRadius*2+1},(_,index)=>{
  const distance=index-filterRadius,cutoff=1100/rate;
  const window=.42+.5*Math.cos(Math.PI*distance/filterRadius)+.08*Math.cos(2*Math.PI*distance/filterRadius);
  return window*(distance===0?2*cutoff:Math.sin(2*Math.PI*cutoff*distance)/(Math.PI*distance));
});

function pictureBaseband(samples,centerHz){
  const mixedI=new Float64Array(samples.length),mixedQ=new Float64Array(samples.length);
  const step=2*Math.PI*centerHz/rate;
  for(let index=0;index<samples.length;index++){
    mixedI[index]=samples[index]*Math.cos(step*index);
    mixedQ[index]=-samples[index]*Math.sin(step*index);
  }
  const frequency=new Float32Array(samples.length),strength=new Float32Array(samples.length);
  let previousI=0,previousQ=0;
  for(let index=filterRadius;index<samples.length-filterRadius;index++){
    let re=0,im=0;
    for(let tap=0;tap<filter.length;tap++){
      const source=index+tap-filterRadius;
      re+=filter[tap]*mixedI[source];im+=filter[tap]*mixedQ[source];
    }
    frequency[index]=Math.atan2(previousI*im-previousQ*re,previousI*re+previousQ*im)*rate/(2*Math.PI);
    strength[index]=Math.hypot(re,im);
    previousI=re;previousQ=im;
  }
  return {frequency,strength};
}

function searchPictureStart(base,predicted,guide,window){
  const first=Math.max(filterRadius+128,predicted-window),last=Math.min(base.frequency.length-128,predicted+window);
  let best={sample:predicted,score:0};
  for(let sample=first;sample<last;sample+=2){
    let before=0,after=0,beforePower=0,afterPower=0;
    for(let index=1;index<=112;index++){
      const a=base.strength[sample-index]**2,b=base.strength[sample+index]**2;
      before+=(base.frequency[sample-index]-guide)*a;
      after+=(base.frequency[sample+index]-guide)*b;
      beforePower+=a;afterPower+=b;
    }
    if(Math.min(beforePower,afterPower)<1e-6)continue;
    const aligned=Math.abs(before/beforePower),deviation=Math.abs(after/afterPower);
    const score=Math.min(220,deviation)-2*aligned-28*Math.abs(sample-predicted)/window;
    if(score>best.score)best={sample,score};
  }
  return best;
}

function refinePictureStart(base,edge,guide,bandwidth){
  const mean=(start,end)=>{
    let sum=0,weight=0;
    for(let index=start;index<end;index++){
      const power=base.strength[index]**2;
      sum+=power*base.frequency[index];weight+=power;
    }
    return weight>1e-6?sum/weight:null;
  };
  let best=null;
  const first=Math.max(filterRadius+112,edge-96);
  const last=Math.min(base.frequency.length-filterRadius-44,edge+96);
  for(let sample=first;sample<last;sample++){
    const before=mean(sample-112,sample-32),after=mean(sample+14,sample+42),crossing=mean(sample-2,sample+3);
    if(before===null||after===null||crossing===null)continue;
    const separation=after-before,departure=(guide<0?1:-1)*separation;
    if(Math.abs(before-guide)>bandwidth*.038||departure<bandwidth*.065)continue;
    const approach=mean(sample-25,sample-12);
    if(approach===null||Math.abs(approach-before)>departure*.24)continue;
    const error=Math.abs(crossing-(before+after)/2)/departure+Math.abs(sample-edge)/4800;
    if(error<.17&&(!best||error<best.error))best={sample,error};
  }
  return best?.sample??null;
}

export function readMfskPicture(samples,options){
  const {mode,centerHz,width,height,color,reverse,samplesPerByte,predicted,adjustment=0,clockPpm=0}=options;
  const {lanes,symbolSamples}=mfskProfiles[mode];
  const bandwidth=(2**lanes-1)*rate/symbolSamples;
  const base=pictureBaseband(samples,centerHz),guide=reverse?bandwidth/2:-bandwidth/2;
  const edge=searchPictureStart(base,predicted,guide,Math.round(symbolSamples*1.4));
  const refined=mode==='MFSK64'?null:refinePictureStart(base,edge.sample,guide,bandwidth);
  const start=Math.max(filterRadius,(refined??edge.sample)+adjustment);
  const channels=color?3:1,stride=width*channels;
  const step=samplesPerByte*(1+clockPpm/1e6);
  const available=Math.max(0,Math.floor((samples.length-filterRadius-start)/step));
  const limit=Math.min(stride*height,available);
  const pixels=new Uint8ClampedArray(width*height*4);
  const coverage=color?new Uint8Array(width*height):null;
  let count=0,weak=0,weakRun=0;
  for(let index=0;index<limit;index++){
    const first=Math.round(start+index*step);
    let sum=0,weights=0;
    const trim=samplesPerByte>=8?2:samplesPerByte>=4?1:0;
    for(let sample=first+trim;sample<first+samplesPerByte-trim;sample++){
      const weight=base.strength[sample];
      sum+=weight*base.frequency[sample];weights+=weight;
    }
    if(weights/(samplesPerByte-2*trim)<.006){weakRun++;continue;}
    weak+=weakRun;weakRun=0;count=index+1;
    const value=Math.round(128+(reverse?-1:1)*256*sum/(bandwidth*Math.max(weights,1e-12)));
    const row=Math.floor(index/stride),position=index%stride;
    const output=(row*width+position%width)*4;
    if(coverage){
      const channel=Math.floor(position/width);
      pixels[output+channel]=value;
      coverage[output/4]|=1<<channel;
      if(coverage[output/4]===7)pixels[output+3]=255;
    }else{
      pixels.fill(value,output,output+3);
      pixels[output+3]=255;
    }
  }
  return {pixels,rows:Math.floor(count/stride),width,height,start,guideScore:edge.score,
    alignment:refined!==null?'guia refinada':edge.score>0?'transição da guia':'posição nominal',
    complete:count===stride*height,weak,trailingWeak:weakRun,bytes:count};
}

function pictureHeaders(result){
  const text=result.characters?.map(item=>item.text).join('')??'';
  const symbol=mfskProfiles[result.mode].symbolSamples;
  const flushSymbols=Math.floor((pictureModes[result.mode]+1)/2);
  return [...text.matchAll(/Pic:(\d{1,4})x(\d{1,4})(C?)(?:p([248]))?;/g)].map(match=>{
    const [header,imageWidth,imageHeight,format,pixelSpeed]=match;
    const width=Number(imageWidth),height=Number(imageHeight),color=format==='C',samplesPerByte=Number(pixelSpeed??8);
    const headerTime=result.waveStart+result.characters[match.index+header.length-1].seconds;
    return {header,width,height,color,samplesPerByte,headerTime,windowStart:result.waveStart,
      pixelsSeconds:width*height*(color?3:1)*samplesPerByte/rate,frequencyOffset:result.offsetHz,
      expected:headerTime+(flushSymbols*symbol+352)/rate,errorRate:result.corrected/Math.max(1,result.encodedBits)};
  });
}

const validDimensions=({width,height,pixelsSeconds})=>width>=1&&width<=1024&&height>=1&&height<=1024&&pixelsSeconds<=360;

export function scanMfskPicturesWave(buffer,options,progress=()=>{}){
  const {mode,centerHz,start,duration,reverse=false}=options;
  if(!Object.hasOwn(pictureModes,mode))throw new Error('Escolha MFSK16, MFSK32 ou MFSK64 para buscar imagens.');
  if(!Number.isFinite(start)||start<0||!Number.isFinite(duration)||duration<12||duration>1800)
    throw new Error('Informe uma janela de busca de 12 a 1.800 segundos.');
  const pcm=openAudioPcm(buffer,Infinity,2,{allowUnsigned8:true});
  const end=Math.min(pcm.frames/pcm.rate,start+duration),candidates=[];
  if(end-start<12)throw new Error('A busca precisa de pelo menos 12 segundos no WAV.');
  let previousWindow=-1,inspected=0;
  for(let position=start;position<end;position+=8){
    const window=Math.min(position,end-12);
    if(window===previousWindow)break;
    const result=decodeMfskWave(buffer,{mode,centerHz,reverse,start:window,duration:12});
    previousWindow=window;
    for(const candidate of pictureHeaders(result).filter(validDimensions)){
      const index=candidates.findIndex(item=>item.header===candidate.header&&Math.abs(item.headerTime-candidate.headerTime)<.3);
      if(index===-1)candidates.push(candidate);
      else if(candidate.errorRate<candidates[index].errorRate)candidates[index]=candidate;
    }
    if(++inspected%8===0)progress({inspected,seconds:Math.min(end-start,window+12-start),span:end-start});
  }
  candidates.sort((a,b)=>a.headerTime-b.headerTime);
  return {mode,centerHz,start,end,reverse,inspected,candidates};
}

export function decodeMfskPictureWave(buffer,options){
  const {mode,centerHz,start,reverse=false,adjustment=0,clockPpm=0}=options;
  if(!Object.hasOwn(pictureModes,mode))throw new Error('Escolha MFSK16, MFSK32 ou MFSK64 para ler imagens.');
  if(!Number.isInteger(adjustment)||Math.abs(adjustment)>1000||!Number.isFinite(clockPpm)||Math.abs(clockPpm)>1000)
    throw new Error('Use ajustes de posição e relógio entre −1.000 e +1.000.');
  const pcm=openAudioPcm(buffer,Infinity,2,{allowUnsigned8:true});
  if(!pcm.frames)throw new Error('O WAV está vazio.');
  const text=decodeMfskWave(buffer,{mode,centerHz,start,reverse,duration:12});
  const headers=pictureHeaders(text);
  const candidate=options.headerTime===undefined?headers[0]:headers.find(item=>Math.abs(item.headerTime-options.headerTime)<.3);
  if(!candidate)throw new Error('Nenhum cabeçalho Pic: confirmado nos 12 s após o ponto indicado.');
  if(!validDimensions(candidate))throw new Error('A imagem MFSK excede 1.024 pixels por lado ou 360 s de áudio.');
  const {header,width,height,color,samplesPerByte,expected,pixelsSeconds,frequencyOffset}=candidate;
  const first=Math.max(0,Math.floor((expected-.25)*pcm.rate));
  const last=Math.min(pcm.frames,Math.ceil((expected+pixelsSeconds*(1+clockPpm/1e6)+.35)*pcm.rate));
  const {samples}=audioPcmRange(pcm,rate,first,last);
  const result=readMfskPicture(samples,{mode,centerHz:centerHz+frequencyOffset,width,height,color,reverse,
    samplesPerByte,predicted:Math.round((expected-first/pcm.rate)*rate),adjustment,clockPpm});
  if(!result.bytes)throw new Error('Cabeçalho Pic: encontrado. O WAV termina antes dos dados de imagem.');
  const audioStart=first/pcm.rate+result.start/rate;
  const audioEnd=audioStart+result.bytes*samplesPerByte*(1+clockPpm/1e6)/rate;
  return {...result,mode,format:color?'RGB':'Cinza',header,
    audioStart,expected,frequencyOffset,samplesPerByte,pixelsSeconds,clockPpm,adjustment,centerHz,reverse,
    wav:{sampleRate:pcm.rate,channels:pcm.channels,frames:pcm.frames,windowStart:text.waveStart,
      headerSeconds:candidate.headerTime,firstSample:Math.round(audioStart*pcm.rate),
      endSampleExclusive:Math.min(pcm.frames,Math.round(audioEnd*pcm.rate))}};
}
