import {clamp} from './signal.js';
import {fftTable,fftButterflies} from './fft-kernel.js';

export function estimateRttyTones({samples,rate},shift){
  if(!Number.isFinite(shift)||shift<50||shift>850)throw Error('Informe um desvio de 50 a 850 Hz.');
  const size=2**Math.floor(Math.log2(Math.min(4096,samples.length)));
  if(size<2048)throw Error('O WAV é curto para medir os tons RTTY.');
  const plan=fftTable(size),re=new Float64Array(size),im=new Float64Array(size);
  const bin=rate/size,limit=Math.min(size/2-1,Math.ceil(4000/bin)),low=Math.ceil(180/bin);
  const powers=new Float64Array(limit+1);
  const frames=Math.min(10,Math.floor(samples.length/size));
  const taper=Float64Array.from({length:size},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/size));
  for(let frame=0;frame<frames;frame++){
    const first=frames===1?0:Math.round(frame*(samples.length-size)/(frames-1));
    for(let i=0;i<size;i++)re[plan.reverse[i]]=samples[first+i]*taper[i];
    im.fill(0);fftButterflies(re,im,plan);
    for(let k=low-1;k<=limit;k++)powers[k]+=re[k]**2+im[k]**2;
  }
  const floor=powers.slice(low,limit).sort()[Math.floor((limit-low)/2)];
  const peaks=[];
  for(let k=low;k<limit;k++)if(powers[k]>powers[k-1]&&powers[k]>powers[k+1]){
    const a=Math.log(Math.max(1e-20,powers[k-1])),b=Math.log(powers[k]),c=Math.log(Math.max(1e-20,powers[k+1]));
    peaks.push({hz:(k+(a-c)/(2*(a-2*b+c)))*bin,power:powers[k]});
  }
  peaks.sort((a,b)=>b.power-a.power);
  const shortlist=peaks.filter(p=>p.power>Math.max(floor*16,peaks[0].power*.018,1e-5)).slice(0,24);
  let best=null;
  for(const a of shortlist)for(const b of shortlist){
    const center=(a.hz+b.hz)/2;
    if(center<600||center>3500||Math.abs(b.hz-a.hz-shift)>Math.max(8,2*bin))continue;
    const score=a.power*b.power;
    if(!best||score>best.score)best={lowHz:a.hz,highHz:b.hz,center,score};
  }
  if(!best)return null;
  const estimates=[[],[]],window=Math.round(rate*.006);
  const stride=Math.max(window,Math.floor(samples.length/800));
  // Fit constant-frequency spans inside the symbols to avoid spectral sidelobes.
  for(let start=0;start+window+2<=samples.length;start+=stride){
    let numerator=0,power=0,squared=0;
    for(let i=start+1;i<start+window;i++){
      const x=samples[i],neighbors=samples[i-1]+samples[i+1];
      power+=x*x;numerator+=x*neighbors;squared+=neighbors*neighbors;
    }
    if(power<window*.00002||squared<=0||(squared-numerator*numerator/power)/squared>.015)continue;
    const hz=Math.acos(clamp(numerator/(2*power),-1,1))*rate/(2*Math.PI);
    const index=hz<best.center?0:1;
    if(Math.abs(hz-(index===0?best.lowHz:best.highHz))<Math.min(35,shift*.4))estimates[index].push(hz);
  }
  const centerOf=(values,fallback)=>values.length>=3?values.sort((a,b)=>a-b)[Math.floor(values.length/2)]:fallback;
  best.lowHz=centerOf(estimates[0],best.lowHz);best.highHz=centerOf(estimates[1],best.highHz);
  best.center=(best.lowHz+best.highHz)/2;
  return best;
}

const symbols = {
  A:'.-',B:'-...',C:'-.-.',D:'-..',E:'.',F:'..-.',G:'--.',H:'....',I:'..',J:'.---',K:'-.-',L:'.-..',
  M:'--',N:'-.',O:'---',P:'.--.',Q:'--.-',R:'.-.',S:'...',T:'-',U:'..-',V:'...-',W:'.--',X:'-..-',Y:'-.--',Z:'--..',
  '0':'-----','1':'.----','2':'..---','3':'...--','4':'....-','5':'.....','6':'-....','7':'--...','8':'---..','9':'----.',
  '.':'.-.-.-',',':'--..--','?':'..--..','/':'-..-.','-':'-....-',
  ':':'---...','(':'-.--.',')':'-.--.-',"'":'.----.','"':'.-..-.','=':'-...-','+':'.-.-.','@':'.--.-.'
};
export function contestText(template,serial){
  const text=template.trim().toUpperCase().replace(/\s+/g,' ').replaceAll('{NR}',String(serial).padStart(3,'0'));
  if(!text||[...text].some(c=>c!==' '&&!Object.hasOwn(symbols,c)))throw Error('Use texto Morse válido e {NR} para o número de concurso.');
  return text;
}
export function contestAudio(text,speed,weight,tone){
  const rate=8000,unit=1.2/speed,delta=(weight-50)/50;
  const runs=[];
  const words=text.split(' ');
  for(const [wi,word] of words.entries()){
    for(const [ci,char] of [...word].entries()){
      const code=symbols[char];
      for(const [i,mark] of [...code].entries()){
        runs.push((mark==='.'?1:3)+delta);
        const gap=i<code.length-1?1:ci<word.length-1?3:wi<words.length-1?7:1;
        runs.push(-(gap-delta));
      }
    }
  }
  const length=runs.reduce((n,r)=>n+Math.abs(r),0);
  const audio=new Float32Array(Math.ceil(length*unit*rate));
  let units=0,start=0;
  for(const r of runs){
    units+=Math.abs(r);
    const end=Math.round(units*unit*rate);
    if(r>0)for(let n=start;n<end;n++)audio[n]=.4*Math.sin(2*Math.PI*tone*(n-start)/rate)*Math.min(1,(n-start)/32,(end-n)/32);
    start=end;
  }
  return {audio,sampleRate:rate};
}
const morseLetters=new Map(Object.entries(symbols).map(([letter,code])=>[code,letter]));
export const paddleLetter=marks=>morseLetters.get(marks);
const letters=['','E','\n','A',' ','S','I','U','\r','D','R','J','N','F','C','K','T','Z','L','W','H','Y','P','Q','O','B','G','','M','X','V',''];
const figures=['','3','\n','-',' ','\'','8','7','\r','?','4','',',',':','!','(','5','"',')','2','#','6','0','1','9','?','&','','.','/',';',''];

function baseband(capture, targetRate, offset=0) {
  const stride=Math.max(1,Math.floor(capture.rate/targetRate));
  const rate=capture.rate/stride, count=Math.floor(capture.iq.length/(2*stride));
  const iValues=new Float32Array(count),qValues=new Float32Array(count);
  const phase=-2*Math.PI*offset/capture.rate;
  const rc=Math.cos(phase),rs=Math.sin(phase);
  let c=1,s=0;
  for(let i=0;i<count;i++){
    let x=0,y=0;
    const start=i*stride*2,end=start+stride*2;
    for(let k=start;k<end;k+=2){
      const inphase=capture.iq[k],quadrature=capture.iq[k+1];
      x+=inphase*c-quadrature*s;y+=inphase*s+quadrature*c;
      const next=c*rc-s*rs;s=s*rc+c*rs;c=next;
    }
    iValues[i]=x/(stride*128);qValues[i]=y/(stride*128);
  }
  return {iValues,qValues,rate};
}

export const cwDecodeWidths=[0,25,50,100,250];

function cwEnvelopeDetector(rate,bandwidth){
  if(!cwDecodeWidths.includes(bandwidth))throw Error('Largura inválida no leitor de Morse.');
  const stages=bandwidth?4:1;
  // The combined response is -3 dB at the edges of the selected band.
  const k=2*Math.sin(Math.PI*bandwidth/(2*rate))**2/(2**(1/stages)-1);
  const alpha=bandwidth?Math.sqrt(k*(k+2))-k:1-Math.exp(-2*Math.PI*60/rate);
  const filteredI=new Float64Array(stages),filteredQ=new Float64Array(stages);
  return (i,q)=>{
    for(let stage=0;stage<stages;stage++){
      filteredI[stage]+=alpha*(i-filteredI[stage]);
      filteredQ[stage]+=alpha*(q-filteredQ[stage]);
      i=filteredI[stage];q=filteredQ[stage];
    }
    return Math.hypot(i,q);
  };
}

export function createCwStream(rate,{speed=18,threshold=35,offset=0,bandwidth=0}={}){
  const stride=Math.max(1,Math.floor(rate/1600)),workingRate=rate/stride,unit=workingRate*1.2/speed;
  const rotation=-2*Math.PI*offset/rate,stepI=Math.cos(rotation),stepQ=Math.sin(rotation);
  const detect=cwEnvelopeDetector(workingRate,bandwidth),release=Math.exp(-1/(workingRate*3));
  let phaseI=1,phaseQ=0,sumI=0,sumQ=0,count=0,peak=0;
  let active=false,duration=0,code='',hadLetter=false,wordBreak=false;
  return iq=>{
    let text='',accepted=0;
    for(let n=0;n<iq.length;n+=2){
      sumI+=iq[n]*phaseI-iq[n+1]*phaseQ;
      sumQ+=iq[n]*phaseQ+iq[n+1]*phaseI;
      const next=phaseI*stepI-phaseQ*stepQ;
      phaseQ=phaseI*stepQ+phaseQ*stepI;phaseI=next;
      if(++count<stride)continue;
      const magnitude=detect(sumI/(128*stride),sumQ/(128*stride));
      sumI=sumQ=count=0;
      peak=Math.max(magnitude,peak*release);
      const keyed=magnitude>Math.max(.006,peak*threshold/100);
      if(keyed!==active){
        if(active&&duration>=unit*.4&&code.length<8)code+=duration<2*unit?'.':'-';
        duration=0;active=keyed;
      }
      duration++;
      if(!active&&code&&duration>=2.1*unit){
        text+=(wordBreak?' ':'')+(morseLetters.get(code)??'·');
        code='';wordBreak=false;hadLetter=true;accepted++;
      }
      if(!active&&hadLetter&&duration>5*unit)wordBreak=true;
    }
    const norm=Math.hypot(phaseI,phaseQ);phaseI/=norm;phaseQ/=norm;
    return {text,accepted};
  };
}
export function decodeCW(capture,{speed=18,threshold=35,offset=0,bandwidth=0}={}) {
  const {iValues,qValues,rate}=baseband(capture,1600,offset);
  const envelope=new Float32Array(iValues.length);
  const detect=cwEnvelopeDetector(rate,bandwidth);
  let peak=0;
  for(let i=0;i<envelope.length;i++){
    envelope[i]=detect(iValues[i],qValues[i]);peak=Math.max(peak,envelope[i]);
  }
  return decodeMorseEnvelope(envelope,rate,{speed,threshold,peak});
}

function decodeMorseEnvelope(envelope,rate,{speed,threshold,peak,spacing=1}){
  if(peak<.006)return {text:'',marks:0,envelope,rate};
  const unit=rate*1.2/speed, cutoff=peak*threshold/100;
  const characterGap=1+.55*(3*spacing-1), wordGap=5*spacing;
  let start=0,active=false,code='',text='',marks=0;
  const flush=()=>{if(code)text+=morseLetters.get(code)||'·';code=''};
  for(let i=0;i<=envelope.length;i++){
    const next=i<envelope.length&&envelope[i]>cutoff;
    if(next===active&&i<envelope.length)continue;
    const duration=(i-start)/unit;
    if(active&&duration>=.4){
      code+=duration<2?'.':'-';marks++;
    }else if(!active&&duration>=characterGap){
      flush();
      if(duration>wordGap&&text&&!text.endsWith(' '))text+=' ';
    }
    start=i;active=next;
  }
  flush();
  return {text:text.trim(),marks,envelope,rate};
}

export function decodeCwAudio({samples,rate},{tone=750,speed=18,effectiveSpeed=0,threshold=35}={}){
  if(!(samples instanceof Float32Array)||!Number.isInteger(rate)||rate<8000||rate>48000||
    samples.length<rate/5||samples.length>60*rate)throw new Error('Abra áudio PCM de 0,2 a 60 segundos.');
  if(!Number.isFinite(tone)||tone<300||tone>2400||!Number.isFinite(speed)||speed<5||speed>60||
    !Number.isFinite(effectiveSpeed)||effectiveSpeed<0||(effectiveSpeed!==0&&(effectiveSpeed<5||effectiveSpeed>speed))||
    !Number.isFinite(threshold)||threshold<5||threshold>90)
    throw new Error('Informe tom entre 300 e 2.400 Hz, velocidade de 5 a 60 WPM, espaçamento válido e limiar de 5 a 90%.');
  const stride=Math.max(1,Math.floor(rate/1200)),envelope=new Float32Array(Math.floor(samples.length/stride));
  const alpha=1-Math.exp(-2*Math.PI*55/rate);
  const theta=2*Math.PI*tone/rate,kI=Math.cos(theta),kQ=Math.sin(theta);
  let phaseI=1,phaseQ=0,firstI=0,firstQ=0,lastI=0,lastQ=0,peak=0,index=0,totalPower=0,tunedPower=0;
  for(let i=0;i<envelope.length*stride;i++){
    const value=samples[i]*2;
    totalPower+=samples[i]*samples[i];
    firstI+=alpha*(value*phaseI-firstI);firstQ+=alpha*(value*phaseQ-firstQ);
    lastI+=alpha*(firstI-lastI);lastQ+=alpha*(firstQ-lastQ);
    const nextI=phaseI*kI-phaseQ*kQ;
    phaseQ=phaseI*kQ+phaseQ*kI;phaseI=nextI;
    if((i+1)%stride===0){
      const level=Math.hypot(lastI,lastQ);
      envelope[index++]=level;
      tunedPower+=level*level*stride/2;
      peak=Math.max(peak,level);
    }
  }
  const spacing=effectiveSpeed?(50*speed/effectiveSpeed-31)/19:1;
  const fraction=totalPower?Math.min(1,tunedPower/totalPower):0;
  const decoded=decodeMorseEnvelope(envelope,rate/stride,{speed,threshold,peak:fraction>=.005?peak:0,spacing});
  return {...decoded,tone,effectiveSpeed:effectiveSpeed||speed,toneFraction:fraction};
}

// The international S.1 table leaves the F, G and H figure positions for national use.
const rttyFigureTables={
  legacy:figures,
  us:Object.assign([...figures],{5:'[BEL]',9:'$',11:"'",12:',',13:'!',14:':'}),
  ccitt:Object.assign([...figures],{9:'[WRU]',11:'[BEL]',12:',',13:'□',14:':',17:'+',20:'□',26:'□',30:'='})
};

export function decodeRTTY(capture,{baud=45.45,shift=170,offset=0,invert=false,usos=false,lineMode='raw',alphabet='legacy'}={}) {
  return decodeRttyBaseband(baseband(capture,2500,offset),{baud,shift,invert,usos,lineMode,alphabet});
}

export function readRttyBlock(previous,{iq,rate,first,end,segment,options={}}){
  const {baud=45.45,shift=170,offset=0,invert=false}=options;
  const step=Math.max(1,Math.floor(rate/2500));
  const contiguous=previous?.end===first&&previous.segment===segment&&previous.rate===rate;
  const tail=contiguous?previous.tail:new Int8Array();
  const base=first-tail.length/2,joined=new Int8Array(tail.length+iq.length);
  joined.set(tail);joined.set(iq,tail.length);
  const stream={figures:contiguous&&previous.figures,scanFrom:contiguous?Math.ceil((previous.next-base)/step):0};
  const pass=decodeRttyBaseband(baseband({iq:joined,rate},2500,offset),{baud,shift,invert},stream);
  const next=stream.next===undefined?(contiguous?previous.next:base):base+step*stream.next;
  // Keep enough history for a start bit whose stop and filter margin arrive in the next block.
  const keep=Math.ceil(rate/baud*10);
  const skip=Math.max(0,Math.floor((joined.length/2-keep)/step)*step);
  return {state:{rate,segment,end,next,figures:stream.figures,tail:joined.slice(skip*2)},
    text:pass.text,accepted:pass.accepted,missingBefore:previous?Math.max(0,first-previous.end):0};
}
export function decodeRttyAudio({samples,rate},{center=2210,baud=45.45,shift=170,invert=false,usos=false,lineMode='raw',alphabet='legacy'}={}){
  if(!(samples instanceof Float32Array)||!Number.isInteger(rate)||rate<8000||rate>48000||
    samples.length<rate/5||samples.length>rate*60)
    throw new Error('Abra áudio RTTY de 0,2 a 60 s.');
  if(!Number.isFinite(center)||center<600||center>3500||!Number.isFinite(baud)||baud<35||baud>102||
    !Number.isFinite(shift)||shift<50||shift>850)
    throw new Error('Confira o centro de áudio, o baud e o desvio da entrada RTTY.');
  const stride=Math.floor(rate/2500),count=Math.floor(samples.length/stride);
  const iValues=new Float32Array(count),qValues=new Float32Array(count);
  const theta=-2*Math.PI*center/rate,kI=Math.cos(theta),kQ=Math.sin(theta);
  let carrierI=1,carrierQ=0;
  for(let frame=0;frame<count;frame++){
    let re=0,im=0;
    for(let j=0;j<stride;j++){
      const value=samples[frame*stride+j];
      re+=value*carrierI;im+=value*carrierQ;
      const next=carrierI*kI-carrierQ*kQ;
      carrierQ=carrierI*kQ+carrierQ*kI;carrierI=next;
    }
    iValues[frame]=re/stride;qValues[frame]=im/stride;
  }
  return decodeRttyBaseband({iValues,qValues,rate:rate/stride},{baud,shift,invert,usos,lineMode,alphabet});
}

function decodeRttyBaseband({iValues,qValues,rate},{baud,shift,invert,usos=false,lineMode='raw',alphabet='legacy'},stream=null){
  if(!Object.hasOwn(rttyFigureTables,alphabet))throw Error('Escolha um alfabeto RTTY válido.');
  const figureTable=rttyFigureTables[alphabet];
  if(rate<Math.max(shift*2,baud*16))throw new Error('Taxa de amostragem insuficiente para o desvio e a velocidade RTTY.');
  const samples=rate/baud;
  const radius=Math.max(2,Math.round(samples*.23));
  const tone=shift/2, radians=2*Math.PI*tone/rate;
  const decisions=new Int8Array(iValues.length), quality=new Float32Array(iValues.length);
  const cos=new Float64Array(iValues.length),sin=new Float64Array(iValues.length);
  for(let i=0;i<iValues.length;i++){cos[i]=Math.cos(i*radians);sin[i]=Math.sin(i*radians)}
  const prefix=[new Float64Array(iValues.length+1),new Float64Array(iValues.length+1),
    new Float64Array(iValues.length+1),new Float64Array(iValues.length+1)];
  for(let i=0;i<iValues.length;i++){
    const x=iValues[i],y=qValues[i],c=cos[i],s=sin[i];
    prefix[0][i+1]=prefix[0][i]+x*c+y*s;
    prefix[1][i+1]=prefix[1][i]+y*c-x*s;
    prefix[2][i+1]=prefix[2][i]+x*c-y*s;
    prefix[3][i+1]=prefix[3][i]+y*c+x*s;
  }
  for(let i=radius;i<iValues.length-radius;i++){
    const lo=i-radius,hi=i+radius;
    const changes=prefix.map(sum=>sum[hi]-sum[lo]);
    const high=changes[0]**2+changes[1]**2,low=changes[2]**2+changes[3]**2;
    decisions[i]=Number(invert?low>=high:high>=low);
    quality[i]=Math.abs(high-low)/(high+low+1e-10);
  }
  let mode=stream?.figures?figureTable:letters,text='',accepted=0,skipped=0,pendingCr=false;
  const at=(start,symbol)=>Math.round(start+samples*symbol);
  for(let i=Math.max(radius+1,stream?.scanFrom??0);i+samples*7<iValues.length-radius;i++){
    if(decisions[i]!==0||decisions[i-1]!==1)continue;
    if(decisions[at(i,.45)]!==0||decisions[at(i,6.42)]!==1)continue;
    let code=0, confidence=quality[at(i,.45)]+quality[at(i,6.42)];
    for(let bit=0;bit<5;bit++){
      const center=at(i,1.5+bit);
      code|=decisions[center]<<bit;confidence+=quality[center];
    }
    if(confidence/7<.24){skipped++;continue}
    if(lineMode!=='raw'){
      if(code===2&&(pendingCr||lineMode==='any'))text+='\n';
      if(pendingCr&&code!==2&&lineMode==='any')text+='\n';
      pendingCr=code===8;
    }
    if(code===27)mode=figureTable;
    else if(code===31)mode=letters;
    else if(lineMode==='raw'||(code!==2&&code!==8))text+=mode[code]||'';
    if(letters[code]===' '&&usos)mode=letters;
    accepted++;i=at(i,6.8);
    if(stream)stream.next=i+1;
  }
  if(pendingCr&&lineMode==='any')text+='\n';
  if(stream)stream.figures=mode===figureTable;
  return {text,accepted,skipped,decisions,rate};
}

export function demoTelegraph(mode,frequency) {
  const rate=24000, series=[];
  if(mode==='CW'){
    const message='ESTACAO RF 95';
    const unit=1.2/18;
    for(const [wordIndex,word] of message.split(' ').entries()){
      if(wordIndex)series.push([0,7*unit]);
      for(const [letterIndex,letter] of [...word].entries()){
        if(letterIndex)series.push([0,3*unit]);
        for(const [symbolIndex,symbol] of [...symbols[letter]].entries()){
          if(symbolIndex)series.push([0,unit]);
          series.push([1,(symbol==='-'?3:1)*unit]);
        }
      }
    }
    series.push([0,unit*8]);
  }else{
    const length=1/45.45;
    series.push([1,length*6]);
    for(const code of [31,...[...'ESTACAO RF '].map(ch=>letters.indexOf(ch)),27,figures.indexOf('9'),figures.indexOf('5'),31]){
      series.push([0,length]);
      for(let bit=0;bit<5;bit++)series.push([(code>>bit)&1,length]);
      series.push([1,length*1.5]);
    }
    series.push([1,length*6]);
  }
  const iq=new Int8Array(series.reduce((sum,[,seconds])=>sum+Math.round(seconds*rate),0)*2);
  let position=0,phase=0;
  for(const [level,seconds] of series){
    const count=Math.round(seconds*rate);
    const hz=mode==='CW'?0:level?85:-85;
    const amplitude=mode==='CW'&&!level?0:96;
    for(let i=0;i<count;i++){
      phase+=2*Math.PI*hz/rate;
      iq[position++]=Math.round(amplitude*Math.cos(phase));
      iq[position++]=Math.round(amplitude*Math.sin(phase));
    }
  }
  return {iq,rate,frequency,source:'Exemplo digital '+mode,time:new Date().toISOString()};
}
