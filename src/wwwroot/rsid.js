import {audioPcmRange,openAudioPcm} from './sstv.js';
import {fftSpectrum} from './signal.js';
import {rsidPrimaryNames,rsidSecondaryNames} from './rsid-catalog.js';

const rate=11025,size=2048,symbolSamples=1024,hop=256,bins=size/2;
const spacing=rate/symbolSamples,symbols=15;
const groups=[[0,3,6,9,12],[1,4,7,10,13],[2,5,8,11,14]];
const primary={1:['BPSK31'],2:['BPSK63'],4:['BPSK125'],6:['Extensão RSID'],26:['CW'],36:['AX.25 1.200'],
  39:['RTTY45'],40:['RTTY50'],41:['RTTY75'],57:['MFSK16','mfsk','MFSK16'],60:['MFSK8','mfsk','MFSK8'],
  69:['Olivia 8/250','olivia','8/250'],70:['Olivia 16/500','olivia','16/500'],71:['Olivia 32/1000','olivia','32/1000'],
  72:['Olivia 8/500','olivia','8/500'],73:['Olivia 16/1000','olivia','16/1000'],75:['Olivia 4/250','olivia','4/250'],
  147:['MFSK32','mfsk','MFSK32'],203:['Olivia 4/125','olivia','4/125'],263:['Fim de transmissão']};
const secondary={620:['MFSK64','mfsk','MFSK64'],625:['MFSK128'],687:['MFSK31'],1026:['MFSK64L'],1029:['MFSK128L']};

function multiply(a,b){
  let product=0;
  while(b){
    if(b&1)product^=a;
    b>>>=1;
    a<<=1;
    if(a&16)a^=0x19;
  }
  return product;
}
function generatorPolynomial(){
  let polynomial=[1],root=1;
  for(let exponent=1;exponent<=12;exponent++){
    root=multiply(root,2);
    const next=new Uint8Array(polynomial.length+1);
    for(let coefficient=0;coefficient<polynomial.length;coefficient++){
      next[coefficient]^=multiply(polynomial[coefficient],root);
      next[coefficient+1]^=polynomial[coefficient];
    }
    polynomial=next;
  }
  return polynomial;
}

const polynomial=generatorPolynomial();
const signature=(word,positions)=>positions.reduce((key,index)=>(key<<4)|word[index],0);
let codebook=null;
function rsidCodebook(){
  if(codebook)return codebook;
  const index=groups.map(()=>new Map());
  const words=Array.from({length:4096},(_,id)=>{
    const data=[id>>8,(id>>4)&15,id&15],word=new Uint8Array(symbols);
    for(let lane=0;lane<data.length;lane++){
      for(let coefficient=0;coefficient<polynomial.length;coefficient++)word[lane+coefficient]^=multiply(data[lane],polynomial[coefficient]);
    }
    groups.forEach((positions,group)=>{
      const key=signature(word,positions),ids=index[group].get(key);
      if(ids)ids.push(id);
      else index[group].set(key,[id]);
    });
    return word;
  });
  return codebook={index,words};
}

export function decodeRsidTones(tones){
  if(tones.length!==symbols||tones.some(value=>!Number.isInteger(value)||value<0||value>15))return null;
  const {index,words}=rsidCodebook();
  let best=null;
  for(const [group,positions] of groups.entries()){
    const ids=index[group].get(signature(tones,positions));
    if(!ids)continue;
    for(const id of ids){
      const word=words[id];
      let errors=0;
      for(let symbol=0;symbol<symbols&&errors<=2;symbol++)errors+=Number(word[symbol]!==tones[symbol]);
      if(errors<=2&&(!best||errors<best.errors))best={id,errors};
    }
  }
  return best;
}

function spectrumFrame(samples,start,iq,low,high){
  iq.fill(0);
  let peak=0;
  for(let index=0;index<symbolSamples;index++){
    const value=samples[start+index];
    iq[(512+index)*2]=value*128;
    peak=Math.max(peak,Math.abs(value));
  }
  if(peak<.001)return null;
  const levels=fftSpectrum(iq,size).slice(bins);
  const measured=levels.slice(low,high+1).sort((a,b)=>a-b),floor=measured[Math.floor(measured.length/2)];
  const detected=[];
  for(let bin=low;bin<=high;bin++){
    if(levels[bin]<floor+12||levels[bin]<=levels[bin-1]||levels[bin]<levels[bin+1])continue;
    detected.push(bin);
  }
  detected.sort((a,b)=>levels[b]-levels[a]);
  return {levels,dominant:detected.slice(0,5),floor};
}
function decisionsForGrid(window,low){
  const tones=new Uint8Array(symbols);
  let sum=0,clear=0;
  for(let index=0;index<symbols;index++){
    const frame=window[index];
    if(!frame)continue;
    let peak=low;
    for(let bin=low+2;bin<=low+30;bin+=2)if(frame.levels[bin]>frame.levels[peak])peak=bin;
    const contrast=frame.levels[peak]-frame.floor;
    sum+=Math.max(0,contrast);
    clear+=Number(contrast>=10);
    tones[index]=(peak-low)/2;
  }
  return clear>=13?{tones,contrast:sum/symbols}:null;
}
function classifyRsid(rows){
  const escapes=rows.filter(row=>row.id===6),candidates=[];
  for(const row of rows){
    const escape=Object.hasOwn(rsidSecondaryNames,row.id)?escapes.find(item=>row.seconds-item.seconds>=1.95&&
      row.seconds-item.seconds<=2.7&&Math.abs(row.centerHz-item.centerHz)<=spacing&&row.reverse===item.reverse):null;
    const names=escape?rsidSecondaryNames:rsidPrimaryNames;
    if(row.id===6||!Object.hasOwn(names,row.id))continue;
    const mode=(escape?secondary:primary)[row.id]??[names[row.id]];
    candidates.push({...row,extended:Boolean(escape),extensionTime:escape?.seconds??null,
      name:mode[0],destination:mode[1]??null,preset:mode[2]??null});
  }
  candidates.sort((a,b)=>a.errors-b.errors||Number(b.extended)-Number(a.extended)||b.contrast-a.contrast);
  const accepted=[];
  for(const item of candidates){
    if(accepted.some(row=>Math.abs(row.seconds-item.seconds)<1&&Math.abs(row.centerHz-item.centerHz)<spacing*2.5))continue;
    accepted.push(item);
  }
  return accepted.sort((a,b)=>a.seconds-b.seconds);
}

export function scanRsidWave(buffer,{start=0,duration=120,lowHz=350,highHz=3000}={},progress=()=>{}){
  const pcm=openAudioPcm(buffer,Infinity,2,{allowUnsigned8:true});
  if(!Number.isFinite(start)||start<0||!Number.isFinite(duration)||duration<2||duration>600||
    !Number.isFinite(lowHz)||!Number.isFinite(highHz)||lowHz<100||highHz>4500||highHz-lowHz<250)
    throw new Error('Informe pelo menos 250 Hz de largura de áudio e uma duração de 2 a 600 s.');
  const first=Math.round(start*pcm.rate),last=Math.min(pcm.frames,first+Math.round(duration*pcm.rate));
  if(last-first<pcm.rate*2)throw new Error('Selecione pelo menos 2 segundos dentro da gravação.');
  const {samples}=audioPcmRange(pcm,rate,first,last);
  const low=Math.ceil(lowHz*size/rate),high=Math.floor(highHz*size/rate),windowCount=1+(symbols-1)*symbolSamples/hop;
  const frames=Array(windowCount),iq=new Float32Array(size*2),rows=[];
  for(let position=0,frameIndex=0;position+symbolSamples<=samples.length;position+=hop,frameIndex++){
    const current=frames[frameIndex%windowCount]=spectrumFrame(samples,position,iq,low,high);
    if(frameIndex%256===0)progress({seconds:position/rate,span:samples.length/rate});
    if(frameIndex<windowCount-1||!current?.dominant.length)continue;
    const firstIndex=frameIndex-windowCount+1;
    const window=Array.from({length:symbols},(_,index)=>frames[(firstIndex+index*symbolSamples/hop)%windowCount]);
    if(!window[0]?.dominant.length)continue;
    const grids=new Set();
    for(const peak of current.dominant){
      for(let tone=0;tone<16;tone++){
        const bottom=peak-2*tone;
        if(bottom>=low&&bottom+30<=high)grids.add(bottom);
      }
    }
    const seconds=(first/pcm.rate)+firstIndex*hop/rate;
    for(const bottom of grids){
      const decision=decisionsForGrid(window,bottom);
      if(!decision||new Set(decision.tones).size<4)continue;
      for(const reverse of [false,true]){
        const toneOrder=reverse?decision.tones.map(tone=>15-tone):decision.tones;
        const identification=decodeRsidTones(toneOrder);
        if(!identification||!Object.hasOwn(rsidPrimaryNames,identification.id)&&!Object.hasOwn(rsidSecondaryNames,identification.id))continue;
        const row={...identification,seconds,centerHz:(bottom+14)*rate/size,contrast:decision.contrast,reverse,tones:[...toneOrder]};
        const previous=rows.findIndex(item=>item.id===row.id&&Math.abs(item.seconds-row.seconds)<=.18&&
          Math.abs(item.centerHz-row.centerHz)<=spacing&&item.reverse===row.reverse);
        if(previous<0)rows.push(row);
        else if(row.errors<rows[previous].errors||row.errors===rows[previous].errors&&row.contrast>rows[previous].contrast)rows[previous]=row;
      }
    }
    if(rows.length>=512)break;
  }
  return {start:first/pcm.rate,duration:samples.length/rate,lowHz,highHz,rows:classifyRsid(rows.sort((a,b)=>a.seconds-b.seconds)),
    limitReached:rows.length>=512,spacing};
}
