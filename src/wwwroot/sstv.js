const width=320,height=256,rate=12000;
const toneCenter=1900;
const sync=.004862,separator=.000572;
const martinModes=new Map([
  [44,{mode:'Martin M1',scan:.146432}],
  [40,{mode:'Martin M2',scan:.073216}]
]);
const scottieModes=new Map([
  [60,{mode:'Scottie 1',scan:.138240}],
  [56,{mode:'Scottie 2',scan:.088064}]
]);
const pdModes=new Map([
  [93,{mode:'PD50',width:320,height:256,scan:.091520}],
  [99,{mode:'PD90',width:320,height:256,scan:.170240}],
  [95,{mode:'PD120',width:640,height:496,scan:.121600}],
  [98,{mode:'PD160',width:512,height:400,scan:.195584}],
  [96,{mode:'PD180',width:640,height:496,scan:.183040}],
  [97,{mode:'PD240',width:640,height:496,scan:.244480}],
  [94,{mode:'PD290',width:800,height:616,scan:.228800}]
]);
export const maxSstvSeconds=310;
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));

export function readSstvWave(buffer,maxSeconds=maxSstvSeconds,targetRate=rate){
  return readAudioPcm(buffer,maxSeconds,targetRate).samples;
}
export function openAudioPcm(buffer,maxSeconds=240,maxChannels=2,{allowUnsigned8=false}={}){
  const bytes=new DataView(buffer);
  const four=offset=>String.fromCharCode(...new Uint8Array(buffer,offset,4));
  if(bytes.byteLength<44||four(0)!=='RIFF'||four(8)!=='WAVE')throw new Error('Escolha um arquivo WAV de áudio.');
  let header,data;
  for(let offset=12;offset+8<=bytes.byteLength;){
    const name=four(offset),length=bytes.getUint32(offset+4,true),start=offset+8;
    if(length>bytes.byteLength-start)throw new Error('WAV de áudio truncado.');
    if(name==='fmt '&&length>=16){
      let code=bytes.getUint16(start,true);
      if(code===0xfffe&&length>=40&&bytes.getUint16(start+16,true)>=22&&bytes.getUint16(start+18,true)===16&&
        bytes.getUint32(start+24,true)===1&&bytes.getUint32(start+28,true)===0x00100000&&
        bytes.getUint32(start+32,false)===0x800000aa&&bytes.getUint32(start+36,false)===0x00389b71)code=1;
      header={code,channels:bytes.getUint16(start+2,true),rate:bytes.getUint32(start+4,true),
        alignment:bytes.getUint16(start+12,true),bits:bytes.getUint16(start+14,true)};
    }
    if(name==='data')data={start,length};
    offset=start+length+(length%2);
  }
  const unsigned8=allowUnsigned8&&header?.bits===8;
  const stride=unsigned8?1:2;
  if(!header||!data||header.channels<1||header.channels>maxChannels||header.code!==1||(!unsigned8&&header.bits!==16)||
    header.alignment!==header.channels*stride||header.rate<8000||header.rate>96000||data.length%header.alignment)
    throw new Error('Use áudio WAV PCM de '+(allowUnsigned8?'8 ou 16':'16')+' bits, entre 8 e 96 kHz, com até '+maxChannels+' canais.');
  const frames=data.length/header.alignment;
  if(frames>header.rate*maxSeconds)throw new Error('Escolha um WAV com até '+Math.round(maxSeconds/60)+' minutos.');
  return {frames,rate:header.rate,channels:header.channels,sample:(index,channel=0)=>{
    const offset=data.start+Math.min(frames-1,index)*header.alignment+channel*stride;
    return unsigned8?(bytes.getUint8(offset)-128)/128:bytes.getInt16(offset,true)/32768;
  }};
}

export function readAudioPcm(buffer,maxSeconds=240,targetRate=null,options){
  const pcm=openAudioPcm(buffer,maxSeconds,2,options);
  return audioPcmRange(pcm,targetRate??pcm.rate,0,pcm.frames);
}

export function audioPcmRange(pcm,outputRate,first,last,frames=Math.floor((last-first)*outputRate/pcm.rate)){
  const samples=new Float32Array(frames);
  const step=pcm.rate/outputRate;
  for(let i=0;i<samples.length;i++){
    const left=first+i*step,right=left+step;
    const low=Math.floor(left),high=Math.floor(right);
    let sum=0;
    for(let index=low;index<=high;index++){
      const weight=Math.max(0,Math.min(index+1,right)-Math.max(index,left));
      if(weight)sum+=pcm.sample(index)*weight;
    }
    samples[i]=sum/step;
  }
  return {samples,rate:outputRate};
}

export function audioFrequency(audio){
  const output=new Float32Array(audio.length);
  const period=120;
  const mixerI=Float64Array.from({length:period},(_,i)=>Math.cos(2*Math.PI*toneCenter*i/rate));
  const mixerQ=Float64Array.from({length:period},(_,i)=>-Math.sin(2*Math.PI*toneCenter*i/rate));
  const omega=2*Math.PI*1000/rate,cos=Math.cos(omega),alpha=Math.sin(omega)/Math.SQRT2;
  const b0=(1-cos)/2/(1+alpha),b1=2*b0,a1=-2*cos/(1+alpha),a2=(1-alpha)/(1+alpha);
  const filter=()=>{
    let s1=0,s2=0;
    return input=>{
      const value=b0*input+s1;
      s1=b1*input-a1*value+s2;
      s2=b0*input-a2*value;
      return value;
    };
  };
  const i0=filter(),i1=filter(),q0=filter(),q1=filter();
  let previousI=0,previousQ=0;
  for(let index=0;index<audio.length;index++){
    const sample=audio[index],position=index%period;
    const i=i1(i0(sample*mixerI[position])),q=q1(q0(sample*mixerQ[position]));
    output[index]=i*i+q*q>.000002?
      toneCenter+Math.atan2(q*previousI-i*previousQ,i*previousI+q*previousQ)*rate/(2*Math.PI):NaN;
    previousI=i;
    previousQ=q;
  }
  return output;
}

const avg=(data,seconds,duration)=>{
  const center=Math.round(seconds*rate),radius=Math.round(duration*rate/2);
  let sum=0,count=0;
  for(let index=center-radius;index<=center+radius;index++){
    if(Number.isFinite(data[index])){sum+=data[index];count++;}
  }
  return count>=radius?sum/count:NaN;
};
const near=(a,b,margin=85)=>Math.abs(a-b)<=margin;

function header(data){
  let lowStart=-1;
  for(let index=24;index<data.length-3600;index+=12){
    const seconds=index/rate;
    if(!near(avg(data,seconds,.001),1200)){
      lowStart=-1;
      continue;
    }
    if(lowStart<0)lowStart=index;
    if(index-lowStart!==240)continue;
    const start=lowStart/rate;
    if(!near(avg(data,start-.09,.012),1900)||!near(avg(data,start+.285,.013),1200))continue;
    let code=0,ones=0,valid=true;
    for(let bit=0;bit<8;bit++){
      const tone=avg(data,start+.045+.030*bit,.014);
      if(near(tone,1100,55)){
        ones++;
        if(bit<7)code+=1<<bit;
      }else if(!near(tone,1300,55))valid=false;
    }
    if(valid&&ones%2===0)return {code,firstLine:start+.3};
  }
  return null;
}

export function decodeMartin(audio){
  const data=audioFrequency(audio);
  const leader=header(data);
  if(!leader)throw new Error('Não encontrei um cabeçalho VIS com paridade válida.');
  return martinPicture(data,leader);
}

export function decodeSstv(audio){
  const data=audioFrequency(audio),leader=header(data);
  if(!leader)throw new Error('Não encontrei um cabeçalho VIS com paridade válida.');
  if(leader.code===8)return robotPicture(data,leader);
  if(scottieModes.has(leader.code))return scottiePicture(data,leader);
  if(pdModes.has(leader.code))return pdPicture(data,leader);
  return martinPicture(data,leader);
}

function martinPicture(data,leader){
  const vis=leader.code,profile=martinModes.get(vis);
  if(!profile)throw new Error('VIS '+vis+' identificado. O decodificador abre Martin M1/M2, Robot 36, Scottie 1/2 e PD50 a PD290.');
  const {mode,scan}=profile,line=sync+3*scan+4*separator,pixelTime=scan/width;
  const pixels=new Uint8ClampedArray(width*height*4);
  for(let alpha=3;alpha<pixels.length;alpha+=4)pixels[alpha]=255;
  let expected=leader.firstLine,lines=0,syncs=0;
  for(let row=0;row<height;row++){
    let start=expected,score=Infinity;
    const nominal=Math.round(expected*rate);
    for(let index=Math.max(0,nominal-108);index<=nominal+108;index++){
      if(!near(data[index],1200)||near(data[index-3],1200)||!near(data[index+24],1200)||!near(data[index+43],1200))continue;
      const distance=Math.abs(index-nominal);
      if(distance<score){start=index/rate;score=distance;}
    }
    if(start+line>data.length/rate+.0005)break;
    if(Number.isFinite(score))syncs++;
    for(const [color,channel] of [[0,1],[1,2],[2,0]]){
      const begin=start+sync+separator+color*(scan+separator);
      for(let col=0;col<width;col++){
        const value=avg(data,begin+(col+.5)*pixelTime,.00012);
        pixels[(row*width+col)*4+channel]=Number.isFinite(value)?clamp(Math.round((value-1500)*255/800),0,255):0;
      }
    }
    lines++;
    expected=start+line;
  }
  if(!lines||syncs<Math.min(3,lines))throw new Error('O cabeçalho foi encontrado. O áudio tem poucos sincronismos de linha válidos.');
  return {width,height,pixels,lines,syncs,vis,mode,lineSeconds:line,firstLineSeconds:leader.firstLine};
}

function scottiePicture(data,leader){
  const vis=leader.code,{mode,scan}=scottieModes.get(vis);
  const blank=.0015,sync=.009,line=3*scan+3*blank+sync,pixelTime=scan/width;
  const pixels=new Uint8ClampedArray(width*height*4);
  for(let alpha=3;alpha<pixels.length;alpha+=4)pixels[alpha]=255;
  // Scottie places its regular sync after blue, with an extra sync only before the first green scan.
  let expected=leader.firstLine+sync+2*(blank+scan),lines=0,syncs=0,firstLineSeconds=leader.firstLine;
  for(let row=0;row<height;row++){
    const nominal=Math.round(expected*rate);
    let start=expected,distance=Infinity;
    for(let index=Math.max(3,nominal-144);index<=nominal+144;index++){
      if(!near(data[index],1200)||near(data[index-3],1200)||!near(data[index+67],1200)||!near(data[index+87],1200))continue;
      const delta=Math.abs(index-nominal);
      if(delta<distance){distance=delta;start=index/rate;}
    }
    const green=start-2*scan-blank,blue=start-scan,red=start+sync+blank;
    if(red+scan>data.length/rate+.0005)break;
    if(Number.isFinite(distance))syncs++;
    if(row===0)firstLineSeconds=green;
    for(const [channel,begin] of [[0,red],[1,green],[2,blue]]){
      for(let col=0;col<width;col++){
        const tone=avg(data,begin+(col+.5)*pixelTime,.00012);
        pixels[(row*width+col)*4+channel]=Number.isFinite(tone)?clamp(Math.round((tone-1500)*255/800),0,255):0;
      }
    }
    lines++;
    expected=start+line;
  }
  if(!lines||syncs<Math.min(3,lines))throw new Error('O cabeçalho Scottie foi encontrado. Faltam sincronismos de linha válidos.');
  return {width,height,pixels,lines,syncs,vis,mode,lineSeconds:line,firstLineSeconds};
}

function robotPicture(data,leader){
  const height=240,line=.15,vis=8,mode='Robot 36';
  const pixels=new Uint8ClampedArray(width*height*4);
  for(let pixel=3;pixel<pixels.length;pixel+=4)pixels[pixel]=255;
  const luminance=new Float32Array(width*height);
  const chroma=new Float32Array(width*height).fill(128);
  let expected=leader.firstLine,lines=0,syncs=0;
  const component=(time,fallback)=>{
    const hz=avg(data,time,.00014);
    return Number.isFinite(hz)?clamp((hz-1500)*255/800,0,255):fallback;
  };
  for(let row=0;row<height;row++){
    const nominal=Math.round(expected*rate);
    let best=Infinity,start=expected;
    for(let index=Math.max(3,nominal-144);index<=nominal+144;index++){
      if(!near(data[index],1200)||near(data[index-3],1200)||!near(data[index+70],1200)||!near(data[index+88],1200))continue;
      const distance=Math.abs(index-nominal);
      if(distance<best){best=distance;start=index/rate;}
    }
    if(start+line>data.length/rate+.0005)break;
    if(Number.isFinite(best))syncs++;
    for(let col=0;col<width;col++){
      luminance[row*width+col]=component(start+.012+(col+.5)*.088/width,16);
      chroma[row*width+col]=component(start+.106+(col+.5)*.044/width,128);
    }
    lines++;
    expected=start+line;
  }
  if(!lines||syncs<Math.min(3,lines))throw new Error('O cabeçalho Robot 36 foi encontrado. Faltam sincronismos de linha válidos.');
  for(let row=0;row<lines;row++){
    const even=row-row%2,odd=even+1;
    for(let col=0;col<width;col++){
      writeYuv(pixels,row*width+col,luminance[row*width+col],chroma[even*width+col],chroma[odd*width+col]);
    }
  }
  return {width,height,pixels,lines,syncs,vis,mode,lineSeconds:line,firstLineSeconds:leader.firstLine};
}

function writeYuv(pixels,index,luminance,red,blue){
  const y=1.16438*(luminance-16),cr=red-128,cb=blue-128;
  const offset=4*index;
  pixels[offset]=y+1.59603*cr;
  pixels[offset+1]=y-.39176*cb-.81297*cr;
  pixels[offset+2]=y+2.01723*cb;
}

function pdPicture(data,leader){
  const vis=leader.code,{mode,width,height,scan}=pdModes.get(vis);
  const porch=.02208,pairSeconds=porch+4*scan,pixelTime=scan/width;
  const pixels=new Uint8ClampedArray(width*height*4);
  for(let alpha=3;alpha<pixels.length;alpha+=4)pixels[alpha]=255;
  const component=(time,fallback)=>{
    const hz=avg(data,time,.00012);
    return Number.isFinite(hz)?clamp((hz-1500)*255/800,0,255):fallback;
  };
  const syncNear=(time,tolerance)=>{
    const nominal=Math.round(time*rate);
    let start=null,distance=Infinity;
    for(let index=Math.max(3,nominal-tolerance);index<=nominal+tolerance;index++){
      if(!near(data[index],1200)||near(data[index-3],1200)||!near(data[index+170],1200)||!near(data[index+210],1200))continue;
      const delta=Math.abs(index-nominal);
      if(delta<distance){start=index/rate;distance=delta;}
    }
    return start;
  };
  // Some encoders use the VIS stop pulse as the sync of the first pair.
  const second=syncNear(leader.firstLine+pairSeconds,390);
  const firstLineSeconds=second===null?leader.firstLine:second-pairSeconds;
  let expected=firstLineSeconds,lines=0,syncs=0;
  for(let row=0;row<height;row+=2){
    const locked=syncNear(expected,180);
    const start=locked??expected;
    if(start+pairSeconds>data.length/rate+.0005)break;
    if(locked!==null)syncs++;
    for(let col=0;col<width;col++){
      const begin=start+porch+(col+.5)*pixelTime;
      const red=component(begin+scan,128),blue=component(begin+2*scan,128);
      writeYuv(pixels,row*width+col,component(begin,16),red,blue);
      writeYuv(pixels,(row+1)*width+col,component(begin+3*scan,16),red,blue);
    }
    lines+=2;
    expected=start+pairSeconds;
  }
  if(!lines||syncs<Math.min(3,Math.max(1,lines/2-1)))
    throw new Error('Cabeçalho PD recebido. Faltam sincronismos dos pares de linhas.');
  return {width,height,pixels,lines,syncs,vis,mode,lineSeconds:pairSeconds,lineGroup:2,firstLineSeconds};
}

export function martinExample(vis=44){
  const {scan}=martinModes.get(vis),line=sync+3*scan+4*separator,pixelTime=scan/width;
  const audio=new Float32Array(Math.ceil((.8+.61+.3+height*line+.1)*rate));
  const bands=[[248,230,37],[48,204,224],[227,90,42],[97,225,117],[212,115,235],[231,233,223]];
  let time=.8,offset=Math.round(time*rate),phase=0;
  const tone=(frequency,seconds)=>{
    time+=seconds;
    const end=Math.round(time*rate);
    const step=2*Math.PI*frequency/rate;
    while(offset<end){
      audio[offset++]=.65*Math.sin(phase);
      phase=(phase+step)%(2*Math.PI);
    }
  };
  tone(1900,.3);tone(1200,.01);tone(1900,.3);tone(1200,.03);
  let parity=0;
  for(let bit=0;bit<7;bit++){
    const value=(vis>>bit)&1;
    parity^=value;
    tone(value?1100:1300,.03);
  }
  tone(parity?1100:1300,.03);tone(1200,.03);
  for(let row=0;row<height;row++){
    tone(1200,sync);tone(1500,separator);
    for(const channel of [1,2,0]){
      for(let col=0;col<width;col++){
        const value=bands[Math.floor(col*bands.length/width)][channel]*(row<192?1:.55);
        tone(1500+800*value/255,pixelTime);
      }
      tone(1500,separator);
    }
  }
  return audio;
}
