import {stereoMultiplex} from './fm-stereo.js';
import {appendPosition} from './navigation.js';
import {createCtcssDetector} from './ctcss.js';
import {createDcsDetector} from './dcs.js';
import {createAudioAgc} from './audio-agc.js';
import {createNoiseBlanker} from './noise-blanker.js';
import {createAudioDenoiser} from './audio-denoiser.js';
import {fftTable,fftButterflies} from './fft-kernel.js';

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
export const fmt = (value, digits = 3) => Number(value).toLocaleString('pt-BR', {
  minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false
});
export const decimal = value => Number(String(value).trim().replace(',', '.'));
export function parseFrequency(value) {
  const entry=/^(\d+(?:[.,]\d+)?)\s*(ghz|g|mhz|m|khz|k|hz|h)?$/i.exec(String(value).trim());
  if(!entry)return NaN;
  const unit=entry[2]?.[0].toLowerCase()??'m';
  const hz=Math.round(decimal(entry[1])*{g:1e9,m:1e6,k:1e3,h:1}[unit]);
  return hz>=1e6&&hz<=6e9?hz/1e6:NaN;
}
export function formatFrequency(value,minimum=3){
  const hertz=Math.round(value*1e6);
  let digits=6;
  while(digits>minimum&&hertz%10**(6-digits+1)===0)digits--;
  return fmt(hertz/1e6,digits);
}

export const known = [
  [3.7, 0.006, 'HF'], [7.1, 0.006, 'HF'], [14.23, 0.008, 'HF'],
  [88.9, 0.18, 'FM'], [98.5, 0.2, 'FM'], [104.3, 0.2, 'FM'],
  [137.9, 0.12, 'Satélite'], [145.8, 0.02, 'VHF'], [162.025, 0.025, 'AIS'],
  [433.92, 0.1, 'Sensor'], [915.35, 0.18, 'Sensor'], [1090, 1.5, 'ADS-B'],
  [1420.406, 0.12, 'Observação'], [1694.1, 0.65, 'Satélite'], [2440, 16, 'Ocupação'],
  [2470, 8, 'Ocupação'], [3500, 14, 'Ocupação'], [5220, 16, 'Ocupação'], [5785, 14, 'Ocupação']
];

export function demoSweep(start, end, tick, size = 2048) {
  const span = end - start;
  return Array.from({length:size}, (_, index) => {
    const frequency = start + (index + .5) * span / size;
    let db = -104 + 4 * Math.sin(index * 13.12 + tick * .42) + 2.5 * Math.sin(index * .72 - tick * .11);
    for (let i = 0; i < known.length; i++) {
      const [center, width] = known[i];
      const power = 28 + (i * 17 % 32) + 5 * Math.sin(tick * .2 + i);
      const radius = Math.max(width * .66, span / size * 1.1);
      db += power * Math.exp(-(((frequency - center) / radius) ** 2));
    }
    return db;
  });
}

export function peaks(data, start, end, threshold, limit = 16, measured = null) {
  const hits = [];
  const unit = (end - start) / data.length;
  let active = null;
  for (let index = 0; index <= data.length; index++) {
    const value = data[index];
    if (value != null && value >= threshold) {
      active ??= { first:index, index, value };
      if (value > active.value) Object.assign(active, {index, value});
    } else if (active) {
      const center=measured?.centersHz?.[active.index],binWidth=measured?.widthsHz?.[active.index];
      const frequency = Number.isFinite(center)?center/1e6:start + (active.index + .5) * unit;
      const width=(index-active.first)*unit;
      hits.push({frequency,level:active.value,width:Math.max(width,(binWidth??0)/1e6),
        ...(Number.isFinite(binWidth)?{binWidth}:{})});
      active = null;
    }
  }
  return hits.sort((a,b) => b.level - a.level).slice(0, limit);
}

export function occupancy(frames,start,end,threshold) {
  const width=frames[0]?.length??0;
  return Array.from({length:width},(_,index)=>{
    let observations=0, detections=0, peak=-Infinity;
    for(const frame of frames){
      const power=frame[index];
      if(!Number.isFinite(power))continue;
      observations++;
      if(power>=threshold)detections++;
      peak=Math.max(peak,power);
    }
    return {
      frequency:start+(end-start)*(index+.5)/width, observations,
      percentage:observations?100*detections/observations:null, peak:observations?peak:null
    };
  });
}

export function syntheticIQ({frequency = 433.92, rate = 192000, duration = 240, type = 'OOK', tone = 850, strength = .65, program = false} = {}) {
  const count = Math.round(rate * duration / 1000);
  const iq = new Int8Array(count * 2);
  const pattern = [1,0,1,0,1,1,0,0,1,1,0,1,0,0,0,0];
  let phase = 0, seed = 9271;
  for (let i = 0; i < count; i++) {
    const t = i / rate;
    const symbol = Math.floor(t / .0013) % pattern.length;
    const bit = pattern[symbol];
    const phrasing = program ? .45 + .55 * Math.pow(Math.sin(2 * Math.PI * .62 * t), 2) : 1;
    const voice = phrasing * (.62 * Math.sin(Math.PI * 2 * tone * t) + .18 * Math.sin(Math.PI * 2 * 1.49 * tone * t));
    const offset = type === 'CHIRP' ? tone * (2 * i / Math.max(1,count-1) - 1) :
      type === 'WFM' ? 75000 * voice : type === 'FM' ? 2000 * voice : type === 'FSK' ? (bit ? 4000 : -4000) : 2400;
    phase += 2 * Math.PI * offset / rate;
    let amp = type === 'OOK' ? (bit ? .9 : .035) : type === 'AM' ? .7 + .28 * voice : .79;
    if(program) amp *= .75 + .25 * Math.cos(2 * Math.PI * .19 * t);
    if (type === 'CW') amp = Math.floor(t * 12) % 3 ? .84 : .015;
    if (type === 'BPSK') amp *= bit ? 1 : -1;
    seed = Math.imul(1664525, seed) + 1013904223 | 0;
    const noise = ((seed >>> 0) / 4294967296 - .5) * .045;
    let real=amp*Math.cos(phase),imag=amp*Math.sin(phase);
    if(type==='MULTITOM'){
      const angle=2*Math.PI*tone*t;
      real=(2*Math.cos(angle)+Math.cos(2*angle))/3;
      imag=Math.sin(2*angle)/3;
    }
    iq[i * 2] = Math.round(clamp((real * strength + noise) * 127, -128, 127));
    iq[i * 2 + 1] = Math.round(clamp((imag * strength - noise) * 127, -128, 127));
  }
  return {iq, rate, frequency, source:'Simulação', time:new Date().toISOString(), type};
}

export function syntheticPulseTrain({frequency,rate,duration,offset,period,width,edge,strength}){
  const periodPairs=Math.round(period*rate/1000);
  const widthPairs=Math.round(width*rate/1000);
  const edgePairs=Math.round(edge*rate/1000);
  const count=Math.round(duration*rate/1000);
  if(widthPairs<2||widthPairs>=periodPairs||edgePairs*2>widthPairs||count<3*periodPairs||
      Math.abs(offset)>=rate/2)
    throw new Error('Use largura menor que o período, transições que caibam no pulso e duração de pelo menos três períodos.');
  const iq=new Int8Array(count*2);
  const phaseStep=2*Math.PI*offset/rate;
  const amplitude=127*strength;
  const first=Math.floor((periodPairs-widthPairs)/2);
  for(let index=first;index<count;index+=periodPairs){
    const pairs=Math.min(widthPairs,count-index);
    for(let sample=0;sample<pairs;sample++){
      const envelope=edgePairs?Math.min(1,sample/edgePairs,(widthPairs-1-sample)/edgePairs):1;
      const angle=(index+sample)*phaseStep;
      iq[2*(index+sample)]=Math.round(amplitude*envelope*Math.cos(angle));
      iq[2*(index+sample)+1]=Math.round(amplitude*envelope*Math.sin(angle));
    }
  }
  return {iq,rate,frequency,time:new Date().toISOString(),source:'Gerador digital · Pulsos',type:'PULSE',
    note:'Período '+period+' ms · largura '+width+' ms · borda '+edge+' ms · portadora '+offset+' Hz'};
}

export function pulseTiming({iq,rate}){
  let peak=0;
  for(let pair=0;pair<iq.length;pair+=2)peak=Math.max(peak,iq[pair]**2+iq[pair+1]**2);
  if(peak===0)return null;
  const threshold=peak/4;
  let start=-1,last=-1,pulses=0,width=0,totalPeriod=0,intervals=0;
  for(let pair=0;pair<iq.length/2;pair++){
    const on=iq[2*pair]**2+iq[2*pair+1]**2>=threshold;
    if(on&&start===-1)start=pair;
    if(!on&&start!==-1){
      if(start!==0){
        width+=pair-start;
        pulses++;
        if(last>=0){totalPeriod+=start-last;intervals++;}
        last=start;
      }
      start=-1;
    }
  }
  if(intervals===0)return null;
  const period=totalPeriod/intervals/rate;
  const widthSeconds=width/pulses/rate;
  return {pulses,periodMs:period*1000,widthMs:widthSeconds*1000,prf:1/period,duty:100*widthSeconds/period};
}

export function pulseEvents(iq,first,end,rise,fall,minPairs){
  if(!Number.isFinite(rise)||!Number.isFinite(fall)||fall<1||rise>100||fall>rise)
    throw new Error('Use limiares entre 1 e 100%, com a descida igual ou abaixo da subida.');
  if(!Number.isInteger(minPairs)||minPairs<1||!Number.isInteger(first)||!Number.isInteger(end)||
    first<0||end>iq.length/2||end-first<2||end-first>2_000_000)
    throw new Error('Selecione até 2 milhões de pares entre os cursores e uma largura mínima válida.');
  const magnitudeSquared=index=>iq[index*2]**2+iq[index*2+1]**2;
  let peak=0;
  for(let index=first;index<end;index++)peak=Math.max(peak,magnitudeSquared(index));
  const events=[];
  let considered=0,short=0,partial=0,previous=null;
  if(peak>0){
    const upper=peak*(rise/100)**2,lower=peak*(fall/100)**2;
    let start=magnitudeSquared(first)>=upper?first:null;
    let pulsePeak=start===null?0:magnitudeSquared(first);
    for(let index=first+1;index<end;index++){
      const level=magnitudeSquared(index);
      if(start===null){
        if(level>=upper){start=index;pulsePeak=level;}
      }else if(level<lower){
        if(start===first)partial++;
        else if(index-start<minPairs)short++;
        else{
          considered++;
          if(events.length<1024)events.push({start,end:index,width:index-start,
            interval:previous===null?null:start-previous,peakDb:10*Math.log10(pulsePeak/128**2)});
          previous=start;
        }
        start=null;
      }else pulsePeak=Math.max(pulsePeak,level);
    }
    if(start!==null)partial++;
  }
  return {events,considered,short,partial,peakDb:peak>0?10*Math.log10(peak/128**2):null};
}

export function syntheticPair(frequency) {
  const rate=192000, iq=new Int8Array(rate*8);
  for(let sample=0;sample<iq.length/2;sample++){
    const time=sample/rate;
    const first=36*(1+.48*Math.sin(2*Math.PI*650*time));
    const second=33*(1+.48*Math.sin(2*Math.PI*1230*time));
    const angle=2*Math.PI*24000*time;
    iq[sample*2]=Math.round((first+second)*Math.cos(angle));
    iq[sample*2+1]=Math.round((second-first)*Math.sin(angle));
  }
  return {iq,rate,frequency,source:'Simulação · dois canais AM',time:new Date().toISOString()};
}

export function syntheticFmStereo(frequency,{rate=384000,seconds=4,pilot=.09,pilotOffset=0}={}){
  const iq=new Int8Array(Math.round(rate*seconds)*2);
  let phase=0;
  for(let i=0;i<iq.length/2;i++){
    const time=i/rate;
    const left=.32*Math.sin(2*Math.PI*650*time);
    const right=.32*Math.sin(2*Math.PI*1230*time);
    const carrier=2*Math.PI*(19000+pilotOffset)*time+.47;
    phase+=2*Math.PI*75000/rate*((left+right)/2+(left-right)/2*Math.sin(carrier*2)+pilot*Math.sin(carrier));
    iq[i*2]=Math.round(100*Math.cos(phase));
    iq[i*2+1]=Math.round(100*Math.sin(phase));
  }
  return {iq,rate,frequency,source:'Simulação · multiplex FM estéreo',time:new Date().toISOString()};
}

export const fftWindows={
  rectangular:()=>1,
  hann:phase=>.5-.5*Math.cos(phase),
  blackman:phase=>.35875-.48829*Math.cos(phase)+.14128*Math.cos(2*phase)-.01168*Math.cos(3*phase),
  flattop:phase=>.21557895-.41663158*Math.cos(phase)+.277263158*Math.cos(2*phase)-.083578947*Math.cos(3*phase)+.006947368*Math.cos(4*phase)
};
export function fftSpectrum(iq, size = 2048, sampleOffset = 0, rawPower = false, windowId='hann') {
  const real = new Float64Array(size), imaginary = new Float64Array(size);
  const plan=fftTable(size),{reverse,windows}=plan;
  let weights=windows.get(windowId);
  if(!weights){
    const windowWeight=fftWindows[windowId];
    weights=Float64Array.from({length:size},(_,i)=>windowWeight(2*Math.PI*i/(size-1)));
    windows.set(windowId,weights);
  }
  for (let i = 0; i < size; i++) {
    const window = weights[i],bitReversed=reverse[i];
    real[bitReversed] = (iq[(sampleOffset+i) * 2] ?? 0) * window / 128;
    imaginary[bitReversed] = (iq[(sampleOffset+i) * 2+1] ?? 0) * window / 128;
  }
  fftButterflies(real,imaginary,plan);
  return Array.from({length:size}, (_, i) => {
    const k = (i + size / 2) % size;
    if(rawPower)return real[k]**2+imaginary[k]**2;
    return 20 * Math.log10(Math.max(1e-6, Math.hypot(real[k], imaginary[k]) * 2 / size));
  });
}

export function cwCarrierOffset(capture,tunedOffset){
  const count=Math.floor(capture.iq.length/2);
  const targetSize=Math.max(32768,2**Math.ceil(Math.log2(capture.rate/80)));
  const size=Math.min(262144,targetSize,2**Math.floor(Math.log2(count)));
  const bin=capture.rate/size;
  if(size<256||bin>80)throw Error('Captura curta para medir o batimento CW.');
  const lo=Math.max(1,Math.ceil(size/2+(tunedOffset-1200)/bin));
  const hi=Math.min(size-2,Math.floor(size/2+(tunedOffset+1200)/bin));
  if(hi-lo<8)throw Error('Sintonia CW fora da janela disponível.');
  const powers=new Float64Array(hi-lo+3);
  const frames=Math.min(8,Math.floor(count/size),262144/size);
  for(let frame=0;frame<frames;frame++){
    const start=frames===1?0:Math.round(frame*(count-size)/(frames-1));
    const spectrum=fftSpectrum(capture.iq,size,start,true);
    for(let k=lo-1;k<=hi+1;k++)powers[k-lo+1]+=spectrum[k];
  }
  let peak=1;
  for(let k=2;k<powers.length-1;k++)if(powers[k]>powers[peak])peak=k;
  let rival=0;
  for(let k=0;k<powers.length;k++)if(Math.abs(peak-k)>2)rival=Math.max(rival,powers[k]);
  const [a,b,c]=powers.slice(peak-1,peak+2).map(x=>Math.log(Math.max(1e-30,x)));
  if(powers[peak]<=0||powers[peak]<rival*8||b<=a||b<=c)throw Error('Portadora CW ausente ou ambígua no trecho.');
  return Math.round((lo+peak-1+(a-c)/(2*(a-2*b+c))-size/2)*bin);
}

export function inspectIQ(capture, position, spanMilliseconds = 18, points = 480) {
  const {iq, rate} = capture;
  const samples = iq.length / 2;
  const count = Math.min(samples, Math.max(32, Math.round(rate * spanMilliseconds / 1000)));
  const offset = Math.round((samples - count) * position);
  const envelope = [], iChannel = [], qChannel = [], constellation = [];
  for (let i = 0; i < points; i++) {
    const base = offset + Math.floor(i * count / points);
    const end = offset + Math.max(Math.floor((i+1)*count/points), Math.floor(i*count/points)+1);
    let amplitude = 0;
    for (let k = base; k < Math.min(samples, end); k++) amplitude += Math.hypot(iq[k*2],iq[k*2+1]) / 128;
    envelope.push(amplitude / Math.max(1, Math.min(samples, end)-base));
    iChannel.push(iq[base*2] / 128);
    qChannel.push(iq[base*2+1] / 128);
    if (i % 2 === 0) constellation.push([iChannel.at(-1),qChannel.at(-1)]);
  }
  const maximum = Math.max(...envelope);
  const pulse = envelope.map(value => Number(value > maximum * .5 && maximum > .015));
  const edges = pulse.flatMap((value,index) => index > 0 && value !== pulse[index-1] ? [index] : []);
  const delta = edges.slice(1).map((edge,index) => (edge-edges[index]) * count / points / rate * 1000);
  return {envelope, iChannel, qChannel, constellation, pulse, edges, delta, duration: count / rate * 1000, offset:offset/rate*1000};
}

export function demodulate(capture, mode, options) {
  return createDemodulator(capture.rate, mode, options).process(capture.iq);
}

export function channelEdges(width,lower=0,upper=0){
  const limit=Math.min(50000,Math.floor(width*.35/50)*50);
  return [-width/2+clamp(lower,-limit,limit),width/2+clamp(upper,-limit,limit)];
}

export function receiverChannelFilter(rate,mode,{channelWidth=0,pbtLow=0,pbtHigh=0,clockStride=0}={}){
  const wideFm=mode==='WFM';
  const stride=clockStride?(wideFm?clockStride:clockStride*8):Math.max(1,Math.floor(rate/(wideFm?320000:48000)));
  const intermediateRate=rate/stride,cap=intermediateRate*.45;
  const [edgeLow,edgeHigh]=channelEdges(channelWidth,pbtLow,pbtHigh);
  const lower=clamp(edgeLow,-cap,0),upper=clamp(edgeHigh,0,cap);
  const shift=(upper+lower)/2,angle=Math.PI*(upper-lower)/intermediateRate;
  const cos=Math.cos(angle),q=Math.sin(angle)*Math.SQRT1_2;
  return {enabled:channelWidth>0,stride,intermediateRate,lower,upper,shift,
    b:(1-cos)/(2*(1+q)),a1:-2*cos/(1+q),a2:(1-q)/(1+q)};
}

export function channelFilterDb(filter,offsetHz){
  if(Math.abs(offsetHz)>filter.intermediateRate/2)return null;
  if(!filter.enabled)return 0;
  const theta=2*Math.PI*(offsetHz-filter.shift)/filter.intermediateRate;
  const cos=Math.cos(theta),sin=Math.sin(theta);
  const numerator=filter.b*2*(1+cos);
  const denominator=Math.hypot(1+filter.a1*cos+filter.a2*Math.cos(2*theta),filter.a1*sin+filter.a2*Math.sin(2*theta));
  return 20*Math.log10(Math.max(1e-8,numerator/denominator));
}

function synchronousAm(rate){
  const step=2*Math.PI/rate;
  const natural=step*120,alpha=Math.min(.35,Math.SQRT2*natural),beta=natural*natural;
  const maximum=step*1200,averaging=1-Math.exp(-1/(rate*.04));
  let phase=0,frequency=0,alignment=0,carrier=0,confidence=0;
  const locked=()=>carrier>.018&&alignment>.86;
  function process(i,q,amplitude){
    const c=Math.cos(phase),s=Math.sin(phase),real=i*c+q*s,imaginary=q*c-i*s;
    const error=Math.atan2(imaginary,real);
    carrier+=averaging*(amplitude-carrier);
    alignment+=averaging*((amplitude>.012?real/amplitude:0)-alignment);
    if(amplitude>.012)frequency=clamp(frequency+beta*error,-maximum,maximum);
    phase=(phase+frequency+(amplitude>.012?alpha*error:0))%(2*Math.PI);
    confidence+=averaging*((locked()?1:0)-confidence);
    return amplitude+(real-amplitude)*confidence;
  }
  return {process,get locked(){return locked();},get hz(){return frequency/step;}};
}

function audioPeakFilter(rate,frequency,width){
  const angle=2*Math.PI*frequency/rate;
  const alpha=Math.sin(angle)*width/(2*frequency);
  const feed=alpha/(1+alpha),a1=-2*Math.cos(angle)/(1+alpha),a2=(1-alpha)/(1+alpha);
  let state1=0,state2=0;
  return value=>{
    const output=feed*value+state1;
    state1=state2-a1*output;
    state2=-feed*value-a2*output;
    return output;
  };
}

function audioRejectFilter(rate,frequency,width){
  const angle=2*Math.PI*frequency/rate,alpha=Math.sin(angle)*width/(2*frequency);
  const normal=1/(1+alpha),feedback=-2*Math.cos(angle)*normal,pole=(1-alpha)*normal;
  let first=0,second=0;
  return input=>{
    const output=normal*input+first;
    first=feedback*(input-output)+second;
    second=normal*input-pole*output;
    return output;
  };
}

function automaticNotch(rate){
  const size=2**Math.round(Math.log2(rate*.16)),step=rate/size;
  const lo=Math.ceil(200/step),hi=Math.min(size/2-3,Math.floor(3200/step));
  if(lo>=hi||size<256)return null;
  const plan=fftTable(size),samples=new Float64Array(size),re=new Float64Array(size),im=new Float64Array(size);
  const window=Float64Array.from({length:size},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/size));
  let n=0,previous=0,center=0,reject=null;
  function track(){
    for(let i=0;i<size;i++)re[plan.reverse[i]]=samples[i]*window[i];
    im.fill(0);fftButterflies(re,im,plan);
    const power=k=>re[k]**2+im[k]**2;
    let peak=lo;
    for(let k=lo+1;k<=hi;k++)if(power(k)>power(peak))peak=k;
    let rival=0;
    for(let k=lo;k<=hi;k++)if(Math.abs(k-peak)>3)rival=Math.max(rival,power(k));
    const a=Math.log(Math.max(1e-20,power(peak-1))),b=Math.log(Math.max(1e-20,power(peak))),c=Math.log(Math.max(1e-20,power(peak+1)));
    const tone=4*Math.sqrt(power(peak))/size>.008&&b>a&&b>c&&power(peak)>rival*4?
      (peak+(a-c)/(2*(a-2*b+c)))*step:0;
    if(tone&&Math.abs(tone-previous)<step&&Math.abs(tone-center)>step){
      center=tone;reject=audioRejectFilter(rate,tone,55);
    }else if(!tone||Math.abs(tone-center)>2*step){
      center=0;reject=null;
    }
    previous=tone;
  }
  return {push(value){
    samples[n++]=value;if(n===size){n=0;track();}
    return reject?reject(value):value;
  },get center(){return center;}};
}
function audioContour(rate,{center=0,db=0,q=1}={}){
  if(!db||center<50||center>=rate*.45||!Number.isFinite(q)||q<.3||q>11)return null;
  const a=10**(db/40),w=2*Math.PI*center/rate,alpha=Math.sin(w)/(2*q);
  const scale=1/(1+alpha/a);
  const b0=(1+alpha*a)*scale,b1=-2*Math.cos(w)*scale,b2=(1-alpha*a)*scale,a2=(1-alpha/a)*scale;
  let s1=0,s2=0;
  return input=>{
    const output=input*b0+s1;
    s1=b1*(input-output)+s2;s2=input*b2-output*a2;
    return output;
  };
}
const rxCutSections={6:[],12:[Math.SQRT1_2],18:[1],24:[.5411961,1.306563]};
export function rxAudioShape(rate,settings){
  if(!settings?.enabled)return null;
  const filters=[];
  function addCutoff(hz,highPass,slope){
    if(hz<=0||hz>=rate*.45)return;
    const w=2*Math.PI*hz/rate,c=Math.cos(w);
    if(slope===6||slope===18){
      const k=Math.tan(w/2),scale=1/(1+k);
      const b0=(highPass?1:k)*scale,b1=highPass?-b0:b0,a1=(k-1)*scale;
      let state=0;
      filters.push(input=>{
        const output=input*b0+state;
        state=input*b1-output*a1;
        return output;
      });
    }
    for(const q of Object.hasOwn(rxCutSections,slope)?rxCutSections[slope]:rxCutSections[12]){
      const alpha=Math.sin(w)/(2*q),scale=1/(1+alpha);
      const b0=(highPass?1+c:1-c)*scale/2,b1=(highPass?-2:2)*b0,a1=-2*c*scale,a2=(1-alpha)*scale;
      let s1=0,s2=0;
      filters.push(input=>{
        const output=input*b0+s1;
        s1=input*b1-output*a1+s2;s2=input*b0-output*a2;
        return output;
      });
    }
  }
  addCutoff(settings.low,true,settings.lowSlope??settings.slope);
  addCutoff(settings.high,false,settings.highSlope??settings.slope);
  for(const [db,center] of [[settings.bass,250],[settings.mid,1500],[settings.treble,3200]]){
    const filter=audioContour(rate,{db,center,q:.8});
    if(filter)filters.push(filter);
  }
  return filters.length?input=>{for(const filter of filters)input=filter(input);return input;}:null;
}
// Apply the same real AF response to the two components in the selected audio
// reference frame, then return to the original RF coordinates for decoding.
export function equalizeIqAudio(capture,gains,offsetHz,audioHz){
  if(!gains||!(gains.bass||gains.mid||gains.treble||gains.low||gains.high))return {capture};
  const {rate,iq}=capture;
  if(rate<8000||iq.length>16_000_000)
    throw new Error('Para usar ganhos de áudio no I/Q, use 8 kS/s ou mais e até 8 milhões de pares. Recorte no Inspetor ou reduza a taxa no Estúdio DSP.');
  if(Math.max(gains.low??0,gains.high??0)>=rate*.45)
    throw new Error('A taxa de I/Q é insuficiente para o corte AF escolhido.');
  const settings={low:0,high:0,...gains,enabled:true};
  const real=rxAudioShape(rate,settings),imag=rxAudioShape(rate,settings);
  const result=new Float32Array(iq.length);
  const phase=2*Math.PI*(audioHz-offsetHz)/rate;
  const stepI=Math.cos(phase),stepQ=Math.sin(phase);
  let i=1,q=0,inputPower=0,outputPower=0;
  for(let k=0;k<iq.length;k+=2){
    const x=iq[k],y=iq[k+1];
    const a=real(x*i-y*q),b=imag(x*q+y*i);
    result[k]=a*i+b*q;
    result[k+1]=b*i-a*q;
    inputPower+=x*x+y*y;
    outputPower+=a*a+b*b;
    const next=i*stepI-q*stepQ;
    q=i*stepQ+q*stepI;i=next;
    if((k&8191)===8190){
      const norm=Math.hypot(i,q);i/=norm;q/=norm;
    }
  }
  return {capture:{...capture,iq:result},audioHz,
    rmsDelta:inputPower>0?10*Math.log10(outputPower/inputPower):null};
}

export function createDemodulator(rate, mode, {
  bandwidth = 5000, channelWidth = 0, squelch = 0, gain = 1, notch = false, offsetHz = 0, deemphasis = 0,
  clockStride,stereo=false,stereoSeparation=100,multiplexSink,pbtLow=0,pbtHigh=0,ctcssHz=0,dcsCode='',dcsInverted=false,
  cwPitch=650,cwApfHz=0,cwApfCenter=0,cwApfSharp=false,cwApfGainDb=0,squelchHysteresis=0,squelchHoldMs=0,audioAgc='off',agcTiming,audioNotchHz=0,audioNotchWidth=120,
  traceRf=false,noiseBlanker=0,noiseBlankerWidthMs=0,noiseBlankerRejectionDb=0,noiseReduction=0,contour,autoNotch=false,rxShape,roofingWidth=0,ifGainDb=0
} = {}) {
  const ifGain=10**(ifGainDb/20);
  const wideFm = mode === 'WFM';
  const {stride,intermediateRate,shift,b:channelB,a1:channelA1,a2:channelA2}=
    receiverChannelFilter(rate,mode,{channelWidth,pbtLow,pbtHigh,clockStride});
  const roofing=roofingWidth>0&&mode!=='WFM'?receiverChannelFilter(rate,mode,{channelWidth:roofingWidth,clockStride}):null;
  let roofI1=0,roofI2=0,roofQ1=0,roofQ2=0;
  const rfInterval=Math.max(1,Math.round(intermediateRate*.064));
  const down = clockStride ? (wideFm?8:1) : Math.max(1, Math.floor(intermediateRate / 48000));
  const sampleRate = clockStride ? intermediateRate/down : Math.round(intermediateRate/down);
  const agc=createAudioAgc(sampleRate,audioAgc,agcTiming);
  const blanker=wideFm?null:createNoiseBlanker(intermediateRate,noiseBlanker,noiseBlankerWidthMs,noiseBlankerRejectionDb);
  const denoiser=wideFm?null:createAudioDenoiser(sampleRate,noiseReduction);
  const manualNotch=audioNotchHz>=40&&audioNotchHz<sampleRate*.49&&audioNotchWidth>=20&&audioNotchWidth<=600?
    audioRejectFilter(sampleRate,audioNotchHz,audioNotchWidth):null;
  const squelchClose=Math.min(squelch,Math.max(.5,squelch-squelchHysteresis))/100;
  const squelchOpen=squelch/100;
  const holdSamples=Math.max(0,Math.round(squelchHoldMs*intermediateRate/1000));
  let rfOpen=squelch<=0,belowThreshold=0,audioGate=false;
  const syncAm=mode==='SAM'?synchronousAm(intermediateRate):null;
  const ctcss=mode==='FM'&&ctcssHz?createCtcssDetector(intermediateRate,ctcssHz):null;
  const dcs=mode==='FM'&&!ctcss&&dcsCode?createDcsDetector(intermediateRate,dcsCode,dcsInverted):null;
  const apfCenter=Number.isInteger(cwApfCenter)&&cwApfCenter>=250&&cwApfCenter<=1200?cwApfCenter:cwPitch;
  const cwFilter=(mode==='CW'||mode==='CW-R')&&cwApfHz>0?audioPeakFilter(intermediateRate,apfCenter,cwApfHz):null;
  const apfSecond=cwFilter&&cwApfSharp===true?audioPeakFilter(intermediateRate,apfCenter,cwApfHz):null;
  const apfGain=cwFilter&&Number.isFinite(cwApfGainDb)?10**(clamp(cwApfGainDb,-12,12)/20):1;
  const cutoff = Math.min(wideFm ? bandwidth : bandwidth / 2, sampleRate * .42);
  const multiplex=wideFm&&stereo&&intermediateRate>=128000
    ?stereoMultiplex(intermediateRate,Math.min(15000,cutoff),deemphasis,notch,
      Number.isFinite(stereoSeparation)?clamp(stereoSeparation/100,0,1):1):null;
  const dnf=autoNotch&&!['CW','CW-R','WFM'].includes(mode)?automaticNotch(sampleRate):null;
  const contourLeft=audioContour(sampleRate,contour),contourRight=multiplex?audioContour(sampleRate,contour):null;
  const shapeLeft=rxAudioShape(sampleRate,rxShape),shapeRight=multiplex?rxAudioShape(sampleRate,rxShape):null;
  const rightNotch=manualNotch&&multiplex?audioRejectFilter(sampleRate,audioNotchHz,audioNotchWidth):null;
  const alpha = 1 - Math.exp(-2 * Math.PI * cutoff / intermediateRate);
  const removeDc = 1 - Math.exp(-2 * Math.PI * (dcs?260:18) / intermediateRate);
  let lastI=0, lastQ=0, baseline=0, filtered=0, highPass=0, lastFiltered=0;
  let signal = 0, accumulator = 0, accumulatorRight = 0;
  let filteredI = 0, filteredQ = 0, secondI = 0, secondQ = 0;
  const sideband = mode === 'LSB' ? -1 : mode === 'USB' ? 1 : 0;
  const clock = 2 * Math.PI / intermediateRate;
  let oscillatorI=1, oscillatorQ=0, oscillatorCount=0;
  const deemphasisAlpha = wideFm && deemphasis > 0 ? 1 - Math.exp(-1e6 / (deemphasis * intermediateRate)) : 1;
  let pendingI = 0, pendingQ = 0, pending = 0, decimated = 0;
  let sample = 0, emphasisValue = 0;
  const shiftCos=Math.cos(clock*shift),shiftSin=Math.sin(clock*shift);
  let shiftI=1,shiftQ=0,shiftCount=0;
  let channelI1=0, channelI2=0, channelQ1=0, channelQ2=0;

  function process(iq,trackingHz=0) {
    const offsetStep=2*Math.PI*(offsetHz+trackingHz)/rate;
    const offsetCos=Math.cos(offsetStep),offsetSin=Math.sin(offsetStep);
    const mix=offsetStep!==0||oscillatorI!==1||oscillatorQ!==0;
    const initialBlanked=blanker?.blanked??0;
    const count = Math.floor((pending + Math.floor(iq.length / 2)) / stride);
    const audio = new Float32Array(Math.floor((decimated + count) / down));
    const right=multiplex?new Float32Array(audio.length):null;
    const rfTrace=traceRf?new Float32Array(Math.ceil(count/rfInterval)):null;
    let index = 0, blockPeak = 0, power = 0;
    let rfPower=0,rfIndex=0,rfPartial=0,rfCount=0;
    for (let raw = 0; raw + 1 < iq.length; raw += 2) {
      const inputI = iq[raw], inputQ = iq[raw+1];
      if (mix) {
        pendingI += inputI*oscillatorI + inputQ*oscillatorQ;
        pendingQ += inputQ*oscillatorI - inputI*oscillatorQ;
        const nextI=oscillatorI*offsetCos-oscillatorQ*offsetSin;
        oscillatorQ=oscillatorI*offsetSin+oscillatorQ*offsetCos;
        oscillatorI=nextI;
        if(++oscillatorCount===2048){
          const magnitude=Math.hypot(oscillatorI,oscillatorQ);
          oscillatorI/=magnitude; oscillatorQ/=magnitude; oscillatorCount=0;
        }
      } else {
        pendingI += inputI;
        pendingQ += inputQ;
      }
      if (++pending < stride) continue;
      let x = pendingI / (128*stride), y = pendingQ / (128*stride);
      pending = pendingI = pendingQ = 0;
      if(blanker){
        blanker.update(x,y);x=blanker.i;y=blanker.q;
      }
      if(roofing){
        const {b,a1,a2}=roofing,filteredI=b*x+roofI1,filteredQ=b*y+roofQ1;
        roofI1=2*b*x-a1*filteredI+roofI2;roofI2=b*x-a2*filteredI;
        roofQ1=2*b*y-a1*filteredQ+roofQ2;roofQ2=b*y-a2*filteredQ;
        x=filteredI;y=filteredQ;
      }
      if(channelWidth>0){
        if(shift){
          const translated=x*shiftI+y*shiftQ;
          y=y*shiftI-x*shiftQ;
          x=translated;
        }
        const iOut=channelB*x+channelI1, qOut=channelB*y+channelQ1;
        channelI1=2*channelB*x-channelA1*iOut+channelI2;
        channelQ1=2*channelB*y-channelA1*qOut+channelQ2;
        channelI2=channelB*x-channelA2*iOut;
        channelQ2=channelB*y-channelA2*qOut;
        if(shift){
          x=iOut*shiftI-qOut*shiftQ;
          y=iOut*shiftQ+qOut*shiftI;
          const next=shiftI*shiftCos-shiftQ*shiftSin;
          shiftQ=shiftI*shiftSin+shiftQ*shiftCos;shiftI=next;
          if(++shiftCount===4096){
            const length=Math.hypot(shiftI,shiftQ);
            shiftI/=length;shiftQ/=length;shiftCount=0;
          }
        }else{x=iOut;y=qOut;}
      }
      const powerAtSample=x*x+y*y;
      const amplitude=Math.sqrt(powerAtSample)*ifGain;
      rfPower+=powerAtSample;
      if(rfTrace){
        rfPartial+=powerAtSample;
        if(++rfCount===rfInterval){
          rfTrace[rfIndex++]=rfPartial/rfCount;
          rfCount=0;rfPartial=0;
        }
      }
      x*=ifGain;y*=ifGain;
      signal += .01 * (amplitude-signal);
      let value;
      if (mode === 'FM' || mode === 'WFM') {
        value = Math.atan2(y*lastI-x*lastQ, x*lastI+y*lastQ) * (mode === 'FM' ? 2 : .6);
        if(multiplexSink)multiplexSink(value);
      } else if (mode === 'AM') value = amplitude;
      else if(syncAm)value=syncAm.process(x,y,amplitude);
      else if(mode==='DSB')value=x;
      else if (sideband) {
        const angle = sample * clock * sideband * cutoff * .52;
        const cosine = Math.cos(angle), sine = Math.sin(angle);
        filteredI += alpha * (x*cosine + y*sine - filteredI);
        filteredQ += alpha * (y*cosine - x*sine - filteredQ);
        secondI += alpha * (filteredI - secondI);
        secondQ += alpha * (filteredQ - secondQ);
        value = secondI*cosine - secondQ*sine;
      } else {
        const phase = sample * cwPitch * clock;
        value = x*Math.cos(phase)+(mode==='CW-R'?1:-1)*y*Math.sin(phase);
      }
      lastI=x; lastQ=y;
      const signallingOpen=ctcss?.push(value)??dcs?.push(value)??true;
      if(squelch>0){
        if(signal>=squelchOpen)rfOpen=true;
        if(rfOpen&&signal<squelchClose){
          if(++belowThreshold>holdSamples)rfOpen=false;
        }else belowThreshold=0;
      }
      const open=rfOpen&&signallingOpen;
      if((agc||manualNotch||denoiser||contourLeft||dnf||shapeLeft)&&open)audioGate=true;
      if(multiplex){
        multiplex.process(value);
        if(open){
          accumulator+=multiplex.left*gain;
          accumulatorRight+=multiplex.right*gain;
        }
      }else{
        baseline += removeDc * (value-baseline);
        filtered += alpha * (value-baseline-filtered);
        highPass = .97*(highPass + filtered-lastFiltered);
        lastFiltered = filtered;
        emphasisValue += deemphasisAlpha * ((notch ? highPass : filtered) - emphasisValue);
        const output=cwFilter?cwFilter(emphasisValue):emphasisValue;
        const apfOutput=apfSecond?apfSecond(output):output;
        accumulator += open ? apfOutput*gain : 0;
      }
      sample++;
      if (++decimated === down) {
        let mono=accumulator/down,stereo=right?accumulatorRight/down:null;
        if(manualNotch){
          const filtered=manualNotch(mono);
          mono=audioGate?filtered:0;
          if(rightNotch){
            const other=rightNotch(stereo);
            stereo=audioGate?other:0;
          }
        }
        if(denoiser){
          const filtered=denoiser.push(mono);
          mono=audioGate?filtered:0;
        }
        if(dnf){const reduced=dnf.push(mono);mono=audioGate?reduced:0;}
        if(contourLeft){
          const shaped=contourLeft(mono);mono=audioGate?shaped:0;
          if(contourRight){const shapedRight=contourRight(stereo);stereo=audioGate?shapedRight:0;}
        }
        if(shapeLeft){
          const shaped=shapeLeft(mono);mono=audioGate?shaped:0;
          if(shapeRight){const shapedRight=shapeRight(stereo);stereo=audioGate?shapedRight:0;}
        }
        const factor=agc?.update(mono,stereo,audioGate)??1;
        audioGate=false;
        const output = clamp(mono*factor*apfGain, -.98, .98);
        audio[index] = output;
        if(right){
          const other=clamp(stereo*factor,-.98,.98);
          right[index]=other;
          blockPeak=Math.max(blockPeak,Math.abs(other));
          power+=(other*other-output*output)/2;
          accumulatorRight=0;
        }
        index++;
        accumulator = decimated = 0;
        blockPeak = Math.max(blockPeak, Math.abs(output));
        power += output*output;
      }
    }
    if(rfTrace&&rfCount)rfTrace[rfIndex]=rfPartial/rfCount;
    return {audio, sampleRate, peak:blockPeak, rms:Math.sqrt(power/Math.max(1,index)),signal,rfPower:count?rfPower/count:null,
      ...(rfTrace?{rfTrace,rfIntervalSeconds:rfInterval/intermediateRate}:{}),
      squelched:!rfOpen||Boolean(ctcss&&!ctcss.locked)||Boolean(dcs&&!dcs.locked),
      ...(dnf?{dnfHz:dnf.center||null}:{}),
      ...(agc?{audioAgc,agcDb:agc.decibels}:{}),
      ...(blanker?{blanked:blanker.blanked-initialBlanked}:{}),
      ...(denoiser?{noiseReductionDelayMs:denoiser.latencyMs,noiseReductionAttenuation:denoiser.attenuation}:{}),
      ...(ctcss?{ctcssHz,ctcssLocked:ctcss.locked}:{}),
      ...(dcs?{dcsCode,dcsInverted,dcsLocked:dcs.locked}:{}),
      ...(multiplex?{right,pilot:multiplex.pilot,stereoLocked:multiplex.locked,stereoSeparation:multiplex.separation}:{}),
      ...(syncAm?{carrierLocked:syncAm.locked,carrierHz:syncAm.locked?syncAm.hz:null}:{})};
  }
  return {process};
}

export function demodulatePair(capture,mode,options,secondary) {
  const left=demodulate(capture,mode,{...options,stereo:false,traceRf:true});
  const right=new Float32Array(left.audio.length);
  if(!secondary)return {...left,right,channels:channelReadings(left,null)};
  const other=demodulate(secondary.capture??capture,secondary.mode,{...secondary.options,traceRf:true});
  const ratio=other.sampleRate/left.sampleRate;
  for(let i=0;i<right.length;i++){
    const position=i*ratio, index=Math.floor(position);
    const a=other.audio[index]??0, b=other.audio[index+1]??a;
    right[i]=a+(position-index)*(b-a);
  }
  return {...left,right,channels:channelReadings(left,other),
    ...(secondary.capture?{independentSubSeconds:other.audio.length/other.sampleRate}:{}),
    peak:Math.max(left.peak,other.peak),rms:Math.hypot(left.rms,other.rms)/Math.SQRT2,
    squelched:left.squelched&&other.squelched};
}

export function channelReadings(left,right){
  return [left,right].map(channel=>channel?{signal:channel.signal,squelched:channel.squelched,rfPower:channel.rfPower,
    rfTrace:channel.rfTrace,rfIntervalSeconds:channel.rfIntervalSeconds}:null);
}

export const pcm16=value=>Math.round(value*32767);

// Rows represent MAIN/SUB input, columns represent the left/right ears.
export const headphoneMixMatrix={
  separate:[[1,0],[0,1]],
  combine1:[[2/3,1/3],[1/3,2/3]],
  combine2:[[.5,.5],[.5,.5]]
};
export function mixDualAudio(result,gains,previous=gains,mode='separate',previousMode=mode){
  if(!result.right||mode==='separate'&&previousMode==='separate'&&[...gains,...previous].every(value=>value===1))return result;
  const channels=[result.audio,result.right];
  const fade=Math.max(1,Math.round(result.sampleRate*.005));
  const start=headphoneMixMatrix[previousMode],target=headphoneMixMatrix[mode];
  let peak=0,power=0;
  const [audio,right]=channels.map((samples,ear)=>{
    const mainStart=start[0][ear]*previous[0],subStart=start[1][ear]*previous[1];
    const mainDelta=target[0][ear]*gains[0]-mainStart,subDelta=target[1][ear]*gains[1]-subStart;
    return Float32Array.from(samples,(_,index)=>{
      const blend=Math.min(1,(index+1)/fade);
      const output=(channels[0][index]??0)*(mainStart+mainDelta*blend)+
        (channels[1][index]??0)*(subStart+subDelta*blend);
      peak=Math.max(peak,Math.abs(output));
      power+=output*output;
      return output;
    });
  });
  return {...result,audio,right,peak,rms:Math.sqrt(power/Math.max(1,audio.length+right.length))};
}

export function wavHeader(sampleRate,channels,frames){
  const stride=channels*2;
  const bytes=new ArrayBuffer(44),view=new DataView(bytes);
  const stamp = (offset, value) => [...value].forEach((letter,index) => view.setUint8(offset+index,letter.charCodeAt(0)));
  stamp(0,'RIFF'); view.setUint32(4,36+frames*stride,true); stamp(8,'WAVE'); stamp(12,'fmt ');
  view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,channels,true);
  view.setUint32(24,sampleRate,true); view.setUint32(28,sampleRate*stride,true);
  view.setUint16(32,stride,true); view.setUint16(34,16,true); stamp(36,'data');
  view.setUint32(40,frames*stride,true);
  return bytes;
}

export function wav({audio, sampleRate, right}) {
  const channels=right?2:1,stride=channels*2;
  const bytes=new ArrayBuffer(44+audio.length*stride),view=new DataView(bytes);
  new Uint8Array(bytes).set(new Uint8Array(wavHeader(sampleRate,channels,audio.length)));
  audio.forEach((value,index)=>{
    view.setInt16(44+index*stride,pcm16(value),true);
    if(right)view.setInt16(46+index*stride,pcm16(right[index]??0),true);
  });
  return bytes;
}

export function sigmf(capture) {
  const first=Number.isSafeInteger(capture.firstSample)&&capture.firstSample>0?capture.firstSample:0;
  return {
    global:{'core:datatype':'ci8','core:sample_rate':capture.rate,'core:version':'1.2.6',
      'core:description':[capture.note||capture.source,capture.antenna?'Antena: '+capture.antenna:null,capture.setup].filter(Boolean).join(' · '),
      'core:recorder':'Estação RF 95',...(first?{'core:offset':first}:{})},
    captures:[{'core:sample_start':first,'core:frequency':Math.round(capture.frequency*1e6),
      ...(capture.time?{'core:datetime':capture.time}:{})}],
    annotations:Number.isInteger(capture.triggerSample)?[
      {'core:sample_start':first+capture.triggerSample,'core:sample_count':1,'core:label':'Disparo RF'}
    ]:[]
  };
}

const iqReaders=new Map([
  ['ci8',[1,(view,offset)=>view.getInt8(offset)]],
  ['cu8',[1,(view,offset)=>view.getUint8(offset)-128]],
  ['ci24_le',[3,(view,offset)=>view.getInt8(offset+2)]]
]);
const quantizeIqFloat=value=>Number.isFinite(value)?Math.round(clamp(value*127,-128,127)):0;
for(const [endian,little] of [['le',true],['be',false]]){
  iqReaders.set('ci16_'+endian,[2,(view,offset)=>view.getInt16(offset,little)>>8]);
  iqReaders.set('cu16_'+endian,[2,(view,offset)=>(view.getUint16(offset,little)>>>8)-128]);
  iqReaders.set('ci32_'+endian,[4,(view,offset)=>view.getInt32(offset,little)>>24]);
  iqReaders.set('cu32_'+endian,[4,(view,offset)=>(view.getUint32(offset,little)>>>24)-128]);
  iqReaders.set('cf32_'+endian,[4,(view,offset)=>quantizeIqFloat(view.getFloat32(offset,little))]);
  iqReaders.set('cf64_'+endian,[8,(view,offset)=>quantizeIqFloat(view.getFloat64(offset,little))]);
}

export const iqPairBytes=format=>2*(iqReaders.get(format)?.[0]??0);

export function importIQ(buffer, format, limit=format==='ci8'?72_000_000:16_000_000) {
  const [size,read]=iqReaders.get(format)??[];
  if(!size||buffer.byteLength<2*size||buffer.byteLength%(2*size)!==0)
    throw new Error('Formato I/Q incompatível ou amostra sem par I/Q completo.');
  const count=buffer.byteLength/size;
  if(count>limit)
    throw new Error('O I/Q excede '+limit/1e6+' MB'+(format==='ci8'?'.':' depois da conversão.'));
  if(format==='ci8')return new Int8Array(buffer);
  const view=new DataView(buffer), out=new Int8Array(count);
  for(let i=0;i<count;i++)out[i]=read(view,i*size);
  return out;
}

export function inspectWavIQ(bytes) {
  const v=new DataView(bytes);
  const ascii=(offset,length)=>String.fromCharCode(...new Uint8Array(bytes,offset,length));
  if(bytes.byteLength<44||ascii(0,4)!=='RIFF'||ascii(8,4)!=='WAVE')throw new Error('Arquivo WAV inválido.');
  let rate,format,dataOffset,dataBytes,auxi;
  for(let i=12;i+8<=bytes.byteLength;){
    const kind=ascii(i,4),length=v.getUint32(i+4,true),start=i+8;
    if(start+length>bytes.byteLength)throw new Error('WAV truncado.');
    if(kind==='fmt '&&length>=16){
      let code=v.getUint16(start,true);
      const channels=v.getUint16(start+2,true),bits=v.getUint16(start+14,true);
      if(code===0xfffe&&length>=40&&v.getUint16(start+16,true)>=22&&v.getUint16(start+18,true)===bits&&
        v.getUint32(start+28,true)===0x00100000&&v.getUint32(start+32,false)===0x800000aa&&
        v.getUint32(start+36,false)===0x00389b71)code=v.getUint32(start+24,true);
      if(channels!==2)throw new Error('O WAV precisa ter dois canais intercalados, I e Q.');
      if(v.getUint16(start+12,true)!==bits/4)throw new Error('O alinhamento dos pares no WAV I/Q é inválido.');
      format=code===3?{32:'cf32_le',64:'cf64_le'}[bits]:
        code===1?{8:'cu8',16:'ci16_le',24:'ci24_le',32:'ci32_le'}[bits]:null;
      rate=v.getUint32(start+4,true);
    }
    if(kind==='data'){dataOffset=start;dataBytes=length;}
    if(kind==='auxi'&&length===164){
      if(auxi!==undefined)throw new Error('Há mais de um cabeçalho auxi no WAV I/Q.');
      auxi=start;
    }
    i=start+length+(length%2);
  }
  if(!format||dataOffset===undefined||rate<24000||rate>20e6)
    throw new Error('Use WAV I/Q estéreo PCM 8/16/24/32 ou float 32/64 bits de 24 kS/s a 20 MS/s.');
  const window={rate,format,dataOffset,dataBytes};
  if(auxi===undefined)return window;
  const centerHz=v.getUint32(auxi+32,true);
  // SYSTEMTIME has no timezone. Keep the original wall-clock reading
  // separate from the optional UTC capture time.
  const fields=[0,2,6,8,10,12,14].map(offset=>v.getUint16(auxi+offset,true));
  const [year,month,day,hour,minute,second,ms]=fields.map((value,i)=>String(value).padStart(i===0?4:i===6?3:2,'0'));
  const stamp=year+'-'+month+'-'+day+'T'+hour+':'+minute+':'+second+'.'+ms;
  const date=new Date(stamp+'Z');
  const localTime=fields[0]>0&&Number.isFinite(date.valueOf())&&date.toISOString()===stamp+'Z'?stamp:null;
  return {...window,frequency:centerHz>=1e6?centerHz/1e6:null,localTime,source:'WAV I/Q · auxi'};
}

export function wavIQ(bytes,{normalizePcm16=false}={}) {
  const {format,dataOffset,dataBytes,...metadata}=inspectWavIQ(bytes);
  if(normalizePcm16){
    if(format!=='ci16_le'||dataBytes<4||dataBytes%4!==0)
      throw new Error('Escolha um WAV I/Q PCM estéreo de 16 bits com pares completos.');
    const samples=new DataView(bytes,dataOffset,dataBytes),iq=new Int8Array(dataBytes/2);
    let inputPeak=0;
    for(let i=0;i<dataBytes;i+=2)inputPeak=Math.max(inputPeak,Math.abs(samples.getInt16(i,true)));
    const scale=inputPeak?112/inputPeak:1/256;
    for(let i=0;i<iq.length;i++)iq[i]=Math.round(samples.getInt16(i*2,true)*scale);
    return {...metadata,iq,quantization:{format,inputPeak:inputPeak/32768,unitsPerFullScale:scale*32768}};
  }
  return {...metadata,iq:importIQ(bytes.slice(dataOffset,dataOffset+dataBytes),format,48_000_000)};
}

function sdriqHeaderCrc(v){
  let checksum=0xffffffff;
  for(let i=0;i<28;i++){
    checksum^=v.getUint8(i);
    for(let bit=0;bit<8;bit++)checksum=(checksum>>>1)^(checksum&1?0xedb88320:0);
  }
  return (~checksum)>>>0;
}
export function writeSdriq(capture){
  const {rate,frequency,iq,time}=capture;
  const hz=Math.round(frequency*1e6),utc=Date.parse(time);
  if(utc>0 && utc<100_000_000_000)throw Error('UTC ambíguo para leitores SDRangel antigos. Exporte esta captura em SigMF.');
  if(!(iq instanceof Int8Array)||iq.length<2||iq.length%2||iq.length>16e6||
      !Number.isInteger(rate)||rate<24000||rate>20e6||!Number.isSafeInteger(hz)||hz<1e6||hz>6e9||
      !Number.isSafeInteger(utc)||utc<=0)
    throw Error('Use uma captura CI8 de até 16 MB com sintonia, taxa e UTC válidos para SDRangel.');
  const output=new ArrayBuffer(32+2*iq.length),v=new DataView(output);
  v.setUint32(0,rate,true);v.setBigUint64(4,BigInt(hz),true);
  v.setBigUint64(12,BigInt(utc),true);v.setUint32(20,16,true);
  v.setUint32(28,sdriqHeaderCrc(v),true);
  for(let i=0;i<iq.length;i++)v.setInt16(32+i*2,iq[i]*256,true);
  return output;
}
export function sdriqIQ(bytes) {
  if(bytes.byteLength<36)throw new Error('Captura SDRangel truncada.');
  const v=new DataView(bytes);
  if(sdriqHeaderCrc(v)!==v.getUint32(28,true))throw new Error('CRC de metadados SDRangel inválido.');
  const rate=v.getUint32(0,true),frequency=Number(v.getBigUint64(4,true))/1e6;
  const stamp=Number(v.getBigUint64(12,true)),bits=v.getUint32(20,true);
  if(rate<24000||rate>20e6||frequency<1||frequency>6000||![16,24].includes(bits))
    throw new Error('Use SDRangel I/Q de 16 ou 24 bits dentro da faixa de amostragem do aplicativo.');
  const unit=bits===16?2:4, count=(v.byteLength-32)/unit;
  if(count%2||count>16e6)throw new Error('O arquivo está incompleto ou excede 16 MB depois da conversão.');
  const iq=new Int8Array(count);
  for(let i=0;i<count;i++){
    const offset=32+i*unit, value=bits===16?v.getInt16(offset,true)>>8:v.getInt32(offset,true)>>16;
    iq[i]=clamp(value,-128,127);
  }
  const milliseconds=stamp>0&&stamp<100_000_000_000?stamp*1000:stamp;
  const time=Number.isFinite(milliseconds)&&milliseconds>0&&milliseconds<8640000000000000?new Date(milliseconds).toISOString():null;
  return {rate,frequency,iq,time};
}

export function modeSParity(bytes) {
  let remainder = 0;
  const parity=bytes.length-3;
  for (let index=0;index<parity;index++) {
    remainder ^= bytes[index] << 16;
    for (let bit = 0; bit < 8; bit++) remainder = ((remainder << 1) ^ (remainder & 0x800000 ? 0xfff409 : 0)) & 0xffffff;
  }
  return remainder^((bytes[parity]<<16)|(bytes[parity+1]<<8)|bytes[parity+2]);
}
export function crcModeS(hex, milliseconds=0) {
  if (!/^[0-9A-F]{28}$/i.test(hex)) return null;
  const bytes = Uint8Array.from(hex.match(/../g), b => parseInt(b,16));
  if (modeSParity(bytes) !== 0 || bytes[0] >> 3 !== 17) return null;
  const bits = [...bytes].map(b => b.toString(2).padStart(8,'0')).join('');
  const value = (from,to) => parseInt(bits.slice(from,to),2);
  const kind = value(32,37);
  let callsign = null;
  if (kind >= 1 && kind <= 4) {
    const alphabet='#ABCDEFGHIJKLMNOPQRSTUVWXYZ#####_###############0123456789######';
    callsign=Array.from({length:8},(_,i)=>alphabet[value(40+i*6,46+i*6)] || ' ').join('').replace(/[#_]/g,' ').trim();
  }
  const altitude = value(40,52);
  const feet = kind >= 9 && kind <= 18 && altitude & 16 ? (((altitude >> 1) & 0x7f8) | (altitude & 15)) * 25 - 1000 : null;
  const cpr=kind>=9&&kind<=18?{odd:value(53,54)===1,lat:value(54,71)/131072,lon:value(71,88)/131072,milliseconds}:null;
  let velocity=null;
  const subtype=value(37,40);
  if(kind===19&&subtype>=1&&subtype<=4){
    const verticalCode=value(69,78);
    const vertical=verticalCode?(verticalCode-1)*64*(value(68,69)?-1:1):null;
    const scale=subtype%2?1:4;
    if(subtype<=2){
      const ew=value(46,56),ns=value(57,67);
      const east=ew?(ew-1)*scale*(value(45,46)?-1:1):null;
      const north=ns?(ns-1)*scale*(value(56,57)?-1:1):null;
      const knots=east!==null&&north!==null?Math.hypot(east,north):null;
      const course=knots>0?(Math.atan2(east,north)*180/Math.PI+360)%360:null;
      velocity={vertical,knots,course};
    }else{
      const speed=value(57,67);
      velocity={vertical,airSpeed:speed?(speed-1)*scale:null,
        airSpeedType:value(56,57)?'TAS':'IAS',magneticHeading:value(45,46)?value(46,56)*360/1024:null};
    }
  }
  return {icao:hex.slice(2,8).toUpperCase(), type:kind, callsign, feet, hex, cpr,velocity};
}

const positiveMod=(value,modulus)=>(value%modulus+modulus)%modulus;
function longitudeZones(latitude) {
  if(Math.abs(latitude)>87)return 1;
  if(Math.abs(latitude)===87)return 2;
  const cos=Math.cos(latitude*Math.PI/180);
  return Math.floor(2*Math.PI/Math.acos(1-(1-Math.cos(Math.PI/30))/(cos*cos)));
}
function cprPosition(even,odd) {
  if(Math.abs(even.milliseconds-odd.milliseconds)>10000)return null;
  const j=Math.floor(59*even.lat-60*odd.lat+.5);
  let latA=6*(positiveMod(j,60)+even.lat), latB=360/59*(positiveMod(j,59)+odd.lat);
  if(latA>=270)latA-=360;
  if(latB>=270)latB-=360;
  if(Math.abs(latA)>90||Math.abs(latB)>90||longitudeZones(latA)!==longitudeZones(latB))return null;
  const useOdd=odd.milliseconds>even.milliseconds;
  const latitude=useOdd?latB:latA, zone=longitudeZones(latitude);
  const ni=Math.max(zone-Number(useOdd),1);
  const m=Math.floor(even.lon*(zone-1)-odd.lon*zone+.5);
  const longitude=360/ni*(positiveMod(m,ni)+(useOdd?odd.lon:even.lon));
  return {latitude,longitude:longitude>180?longitude-360:longitude};
}
export function airTracks(frames) {
  const tracks=new Map();
  for(const frame of frames){
    let track=tracks.get(frame.icao);
    if(!track){track={icao:frame.icao,count:0,trail:[]};tracks.set(frame.icao,track)}
    track.count++;track.type=frame.type;
    if(frame.callsign)track.callsign=frame.callsign;
    if(frame.feet!=null)track.feet=frame.feet;
    if(frame.velocity)Object.assign(track,frame.velocity);
    if(frame.cpr){
      track[frame.cpr.odd?'odd':'even']={...frame.cpr,sourceIq:frame.sourceIq};
      const position=track.odd&&track.even?cprPosition(track.even,track.odd):null;
      if(position){
        Object.assign(track,position);
        const left=track.even.sourceIq,right=track.odd.sourceIq;
        const origin=left&&right?{sourceIq:{firstSample:Math.min(left.firstSample,right.firstSample),
          endSampleExclusive:Math.max(left.endSampleExclusive,right.endSampleExclusive)}}:{};
        appendPosition(track.trail,{...position,...origin,feet:track.feet??null,knots:track.knots??null});
      }
    }
  }
  return [...tracks.values()].map(({even,odd,...track})=>track);
}
export function scanModeSIQ({iq,rate},decode,lengths={17:112}) {
  if(rate<2e6)return [];
  const continuous=rate/1e6, half=continuous/2;
  const samps=iq.length/2, minimumWindow=Math.ceil((8+Math.min(...Object.values(lengths)))*continuous);
  const magnitudes=new Uint16Array(samps);
  for(let i=0;i<samps;i++){const x=iq[i*2],y=iq[i*2+1];magnitudes[i]=x*x+y*y}
  const middle=Array.from({length:240},(_,i)=>Math.floor((i+.5)*half));
  const work=new Uint8Array(14), frames=[];
  for(let offset=0;offset+minimumWindow<=samps;offset++){
    const p0=magnitudes[offset+middle[0]];
    if(p0<256)continue;
    const minimum=Math.min(p0,magnitudes[offset+middle[2]],magnitudes[offset+middle[7]],magnitudes[offset+middle[9]]);
    const gap=Math.max(magnitudes[offset+middle[1]],magnitudes[offset+middle[3]],magnitudes[offset+middle[4]],
      magnitudes[offset+middle[6]],magnitudes[offset+middle[8]],magnitudes[offset+middle[10]],
      magnitudes[offset+middle[13]],magnitudes[offset+middle[15]]);
    if(minimum<256||minimum<gap*2.2)continue;
    work.fill(0);
    const read=(bit)=>{
      const first=magnitudes[offset+middle[16+bit*2]],second=magnitudes[offset+middle[17+bit*2]];
      if(first>second)work[bit>>3]|=128>>(bit%8);
    };
    for(let bit=0;bit<5;bit++)read(bit);
    const bits=lengths[work[0]>>3];
    if(!bits)continue;
    const window=Math.ceil((8+bits)*continuous);
    if(offset+window>samps)continue;
    for(let bit=5;bit<bits;bit++)read(bit);
    const result=decode(work.subarray(0,bits/8),offset);
    if(result){frames.push(result);offset+=window-1;if(frames.length>=1500)break}
  }
  return frames;
}
export function modeSIQ(input) {
  return scanModeSIQ(input,(bytes,offset)=>
    crcModeS(Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join(''),offset/input.rate*1000));
}
export function demoModeS() {
  const rate=8_000_000, iq=new Int8Array(rate*.024*2), pulse=4;
  const records=['8D40621D58C386435CC412692AD6','8D40621D58C382D690C8AC2863A7'];
  records.forEach((hex,index)=>{
    const position=(index+1)*3000;
    const on=step=>{for(let i=0;i<pulse;i++)iq[(position+step*pulse+i)*2]=108};
    for(const p of [0,2,7,9])on(p);
    const bits=[...hex].flatMap(char=>parseInt(char,16).toString(2).padStart(4,'0').split(''));
    bits.forEach((bit,i)=>on(16+i*2+(bit==='1'?0:1)));
  });
  return {iq,rate,frequency:1090,time:new Date().toISOString(),source:'I/Q Mode-S demonstrativo'};
}

export function decodeAIS(line) {
  const body = line.trim();
  const star = body.indexOf('*');
  if (!/^![A-Z]{2}VD[MO],1,1,/.test(body) || star < 0) return null;
  const checksum = [...body.slice(1,star)].reduce((sum,c)=>sum^c.charCodeAt(0),0);
  if (checksum !== parseInt(body.slice(star+1),16)) return null;
  const fields=body.slice(0,star).split(',');
  const chars=[...fields[5]].map(char=>char.charCodeAt(0)-48);
  if (chars.some(value=>value<0||value>71||(value>39&&value<48))) return null;
  const bits=chars.map(value=>(value>40?value-8:value).toString(2).padStart(6,'0')).join('');
  const value=(start,count)=>parseInt(bits.slice(start,start+count),2);
  const signed=(start,count)=>{const n=value(start,count);return n >= 2**(count-1)?n-2**count:n};
  const type=value(0,6);
  if (bits.length<149 || ![1,2,3,18].includes(type)) return null;
  const [lonAt,latAt,speedAt]=type===18?[57,85,46]:[61,89,50];
  const longitude=signed(lonAt,28)/600000, latitude=signed(latAt,27)/600000, speed=value(speedAt,10);
  if (Math.abs(latitude)>90 || Math.abs(longitude)>180) return null;
  const course=value(type===18?112:116,12),heading=value(type===18?124:128,9);
  return {mmsi:String(value(8,30)).padStart(9,'0'),type,longitude,latitude,knots:speed===1023?null:speed/10,
    speedAtLeast:speed===1022,course:course<3600?course/10:null,heading:heading<360?heading:null,channel:fields[4]};
}
