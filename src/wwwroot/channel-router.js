import {pskVaricodeExample} from './psk31.js';
import {packSigmfArchive} from './sigmf-archive.js';
import {example as aprsExample} from './aprs.js';
import {createDemodulator} from './signal.js';
import {channelFrameModes} from './channel-frame-reader.js';
import {sensorChannelModes} from './channel-sensors.js';
import {weakSlotSeconds} from './channel-weak.js';
import {navigationModes,checkNavigationChannel} from './channel-navigation.js';

export const monitorModes=['Tom 900 Hz','AM','FM','USB','LSB','CW','WFM'];

export function routerAprsExample(){
  const rate=48000,c=aprsExample(144.8,{rate});
  const iq=new Int8Array(5*rate*2);
  iq.set(c.iq,Math.round(1.72*rate)*2);
  iq.set(c.iq,Math.round(3.72*rate)*2);
  return {...c,iq,firstSample:1200,source:'Sessão sintética RF95 · APRS 1200'};
}

export function routerExample(){
  const example=pskVaricodeExample(14.07,{mode:'PSK63',message:'rf95 rf95'});
  const slot=example.rate*4,iq=new Int8Array(slot*4);
  for(let n=0;n<4;n++)iq.set(example.iq,n*slot);
  return {...example,iq,firstSample:1200,source:'Sessão sintética RF95 · BPSK63'};
}
function addRange(ranges,first,end){
  const prev=ranges.at(-1);
  if(prev?.end===first)prev.end=end;
  else ranges.push({first,end});
}
export class ChannelRouter{
  constructor(capture,update,live=false){
    const {iq,rate,frequency}=capture;
    if(live&&(!Number.isInteger(rate)||rate<8000||rate>2400000))
      throw Error('A distribuição direta aceita entrada entre 8 kS/s e 2,4 MS/s. Confira a taxa configurada no rádio.');
    if(!Number.isInteger(rate)||rate<8000||rate>2400000||!Number.isFinite(frequency)||
      (!live&&(!(iq instanceof Int8Array)||!iq.length||iq.length%2||iq.length>16_000_000||iq.length/2/rate>240)))
      throw Error('Use um canal CI8 de 8 kS/s a 2,4 MS/s, até 16 MB e até 240 segundos. Recorte ou decime no Estúdio DSP.');
    this.live=live;this.running=false;this.ended=false;this.liveParts=[];this.queuedSamples=0;
    this.received=0;this.recordedSamples=0;this.gapSamples=0;this.lastInputEnd=null;
    this.c={...capture,iq:live?null:iq.slice()};this.update=update;this.pos=0;this.total=live?null:iq.length/2;
    this.first=capture.firstSample??0;this.id=crypto.randomUUID();this.active=new Set();
    this.ranges={audio:[],record:[],decode:[]};this.results=[];this.dropped=0;this.audioGaps=0;this.errors=[];
    this.pending=0;this.timer=null;this.nodes=new Set();this.recorded=[];this.decoder='BPSK63';this.segment=0;
    this.monitorMode=rate>96000?'WFM':monitorModes[0];
    this.monitorRanges=[];
  }
  async enable(kind){
    if(this.live&&kind==='record'&&this.recordedSamples>=8000000)throw Error('Exporte a gravação e inicie outra sessão para gravar mais.');
    if(this.pos===this.total||this.closed||this.ended)throw Error('Carregue outra sessão para recomeçar.');
    if(kind==='audio'){
      this.ctx??=new AudioContext();
      await this.ctx.resume();
      if(this.closed||this.pos===this.total)return;
      this.nextAudio=this.ctx.currentTime+.08;
      this.startMonitor(this.monitorMode);
    }
    if(kind==='decode'){
      if(Object.hasOwn(weakSlotSeconds,this.decoder)&&(!Number.isFinite(Date.parse(this.c.time))||
        this.c.rate<16000||!Number.isInteger(this.c.rate*weakSlotSeconds[this.decoder])||this.c.rate*weakSlotSeconds[this.decoder]>4_000_000))
        throw Error('Escolha um canal USB com UTC, taxa de pelo menos 16 kS/s e janela inteira de até quatro milhões de pares.');
      if(sensorChannelModes.includes(this.decoder)&&this.c.rate<24000)throw Error('rtl_433 requer um canal de pelo menos 24 kS/s.');
      if(this.decoder==='RS41'&&this.c.rate<32000)throw Error('RS41 requer um canal FM centrado de pelo menos 32 kS/s.');
      if(this.decoder==='TETRA BSCH'&&this.c.rate<72000)throw Error('O leitor TETRA BSCH requer pelo menos 72 kS/s.');
      if(this.decoder==='SELCAL'&&this.c.rate<16000)throw Error('SELCAL requer um canal AM centrado de pelo menos 16 kS/s.');
      if(this.decoder==='SAME'&&(this.c.rate<32000||this.c.rate>192000))throw Error('SAME requer um canal FM centrado de 32 a 192 kS/s.');
      if(this.decoder==='FUNcube-1'&&(this.c.rate<9600||this.c.rate>384000))
        throw Error('FUNcube-1 requer um canal DBPSK centrado de 9,6 a 384 kS/s.');
      if(this.decoder==='WWV / WWVH'&&this.c.rate>96000)throw Error('WWV requer um canal AM entre 8 e 96 kS/s.');
      if(navigationModes.includes(this.decoder))checkNavigationChannel(this.decoder,this.c.rate,Math.round(this.c.frequency*1e6));
      if(this.decoder==='ADS-B DF17'&&(this.c.rate<2000000||Math.round(this.c.frequency*1e6)!==1090000000))
        throw Error('ADS-B requer I/Q centrado em 1090 MHz e pelo menos 2 MS/s.');
      if(channelFrameModes.includes(this.decoder)&&this.c.rate<32000)
        throw Error('O leitor de quadros requer um canal centrado com pelo menos 32 kS/s.');
      if(this.decoder==='RDS'&&this.c.rate<128000)throw Error('RDS requer um canal WFM de pelo menos 128 kS/s.');
      if(!this.worker){
        this.worker=new Worker(new URL('./channel-router-worker.js',import.meta.url),{type:'module'});
        this.worker.onmessage=({data})=>{
          this.pending--;
          const last=this.results.at(-1);
          if(data.cumulative&&last?.cumulative&&last.segment===data.segment&&last.first===data.first)this.results.pop();
          this.results.push(data);this.update();
        };
        this.worker.onerror=e=>{
          this.errors.push(e.message||'O decodificador foi interrompido.');
          this.active.delete('decode');this.worker.terminate();this.worker=null;this.pending=0;this.update();
        };
      }
      this.decodeStart=this.pos;
      this.segment++;
    }
    this.active.add(kind);this.update();
  }
  startMonitor(mode){
    if(!monitorModes.includes(mode))throw Error('Modo de escuta do canal inválido.');
    if(mode===monitorModes[0]&&this.c.rate>96000)throw Error('Para um canal largo, escolha um modo de demodulação.');
    this.monitorMode=mode;
    this.monitor=mode===monitorModes[0]?null:createDemodulator(this.c.rate,mode,{bandwidth:mode==='CW'?1200:mode==='WFM'?15000:6000});
  }
  decode(end){
    const start=this.decodeStart;
    if(end<=start)return;
    this.enqueueDecode(start,end,()=>this.c.iq.slice(start*2,end*2));
    this.decodeStart=end;
  }
  enqueueDecode(start,end,copy){
    if(this.pending>=4){this.dropped+=end-start;}
    else{
      const iq=copy();
      const origin=this.live?0:this.first;
      const weak=Object.hasOwn(weakSlotSeconds,this.decoder);
      this.worker.postMessage({iq,rate:this.c.rate,first:origin+start,end:origin+end,
        mode:this.decoder,frequencyHz:Math.round(this.c.frequency*1e6),segment:this.segment,options:this.options,
        ...(weak?{originUtc:this.c.time,originFirst:this.first}:{}),
        token:weak||sensorChannelModes.includes(this.decoder)?location.hash.slice(1):undefined},[iq.buffer]);
      this.pending++;addRange(this.ranges.decode,origin+start,origin+end);
    }
  }
  flushLiveDecoder(){
    if(!this.queuedSamples)return;
    this.enqueueDecode(this.liveDecodeFirst,this.liveDecodeFirst+this.queuedSamples,()=>{
      const joined=new Int8Array(2*this.queuedSamples);let index=0;
      for(const part of this.liveParts){joined.set(part,index);index+=part.length;}
      return joined;
    });
    this.liveParts=[];this.queuedSamples=0;
  }
  receive(iq,first){
    if(!this.live||!this.running||this.closed||this.ended)return;
    if(this.lastInputEnd!==null&&first!==this.lastInputEnd){
      this.flushLiveDecoder();this.segment++;
      if(first<this.lastInputEnd){this.errors.push('O índice da entrada retrocedeu.');this.endLive();return;}
      this.gapSamples+=first-this.lastInputEnd;
      if(this.active.has('audio'))this.startMonitor(this.monitorMode);
    }
    const count=iq.length/2,end=first+count;
    if(this.active.has('audio')){
      try{this.audio(first,end,iq);}catch(e){this.errors.push(e.message);this.active.delete('audio');}
    }
    if(this.active.has('record')){
      const keep=Math.min(count,8000000-this.recordedSamples);
      if(keep){this.recorded.push(iq.slice(0,keep*2));addRange(this.ranges.record,first,first+keep);this.recordedSamples+=keep;}
      if(this.recordedSamples===8000000){this.active.delete('record');this.errors.push('Gravador cheio (16 MB). A gravação está disponível para exportar.');}
    }
    if(this.active.has('decode')){
      for(let n=0;n<count;){
        if(!this.queuedSamples)this.liveDecodeFirst=first+n;
        const size=Math.min(count-n,2*this.c.rate-this.queuedSamples);
        this.liveParts.push(iq.slice(n*2,(n+size)*2));this.queuedSamples+=size;n+=size;
        if(this.queuedSamples===2*this.c.rate)this.flushLiveDecoder();
      }
    }
    this.pos=end;this.received+=count;this.lastInputEnd=end;
    if(!this.lastPaint||performance.now()-this.lastPaint>150){this.lastPaint=performance.now();this.update();}
  }
  endLive(){
    if(!this.live||this.ended)return;
    this.flushLiveDecoder();this.running=false;this.ended=true;this.active.clear();this.update();
  }
  disable(kind){
    if(!this.active.delete(kind))return;
    if(kind==='decode'){if(this.live)this.flushLiveDecoder();else this.decode(this.pos);}
    if(kind==='audio')for(const node of this.nodes)node.stop();
    this.update();
  }
  audio(start,end,input=this.c.iq.subarray(2*start,2*end)){
    const {rate}=this.c;
    const decoded=this.monitor?.process(input);
    const sampleRate=decoded?.sampleRate??rate,length=decoded?.audio.length??end-start;
    if(!length)return;
    const buffer=this.ctx.createBuffer(1,length,sampleRate),out=buffer.getChannelData(0);
    if(decoded)out.set(decoded.audio);
    else for(let t=start;t<end;t++){
      const a=2*Math.PI*900*t/rate;
      const index=2*(t-start);out[t-start]=(input[index]*Math.cos(a)-input[index+1]*Math.sin(a))/256;
    }
    if(this.nextAudio<this.ctx.currentTime){this.audioGaps++;this.nextAudio=this.ctx.currentTime+.04;}
    const node=this.ctx.createBufferSource();node.buffer=buffer;node.connect(this.ctx.destination);
    this.nodes.add(node);node.onended=()=>{this.nodes.delete(node);node.disconnect();};
    node.start(this.nextAudio);this.nextAudio+=out.length/sampleRate;
    const origin=this.live?0:this.first;
    const first=start+origin,last=end+origin,previous=this.monitorRanges.at(-1);
    if(previous?.end===first && previous.mode===this.monitorMode)previous.end=last;
    else this.monitorRanges.push({mode:this.monitorMode,first,end:last});
    addRange(this.ranges.audio,first,last);
  }
  start(){
    if(this.live){
      if(this.ended||this.closed||!this.active.size)throw Error('Ative uma saída em uma sessão aberta.');
      this.running=true;this.update();return;
    }
    if(this.timer!==null||this.pos===this.total||!this.active.size)throw Error('Ative uma saída e carregue uma sessão disponível.');
    let deadline=performance.now();
    const tick=()=>{
      const start=this.pos,end=Math.min(this.total,start+Math.round(this.c.rate*.08));
      if(this.active.has('audio')){
        try{this.audio(start,end);}catch(error){this.errors.push('Áudio: '+error.message);this.active.delete('audio');}
      }
      if(this.active.has('record')){
        this.recorded.push(this.c.iq.slice(start*2,end*2));
        addRange(this.ranges.record,this.first+start,this.first+end);
      }
      this.pos=end;
      if(this.active.has('decode')){
        while(end-this.decodeStart>=2*this.c.rate)this.decode(this.decodeStart+2*this.c.rate);
        if(end===this.total)this.decode(end);
      }
      deadline=Math.max(deadline+1000*(end-start)/this.c.rate,performance.now());
      if(end<this.total)this.timer=setTimeout(tick,Math.max(0,deadline-performance.now()));
      else{this.timer=null;this.active.clear();}
      this.update();
    };
    tick();
  }
  report(){
    return {session:this.id,source:this.c.source,sourceTime:this.c.time,firstSample:this.first,rate:this.c.rate,
      ...(this.live?{live:true,running:this.running,ended:this.ended,received:this.received,missingSamples:this.gapSamples}:{}),
      ...(this.c.routeOrigin?{routeOrigin:this.c.routeOrigin}:{}),
      decoder:this.decoder,monitorMode:this.monitorMode,monitorRanges:this.monitorRanges,options:this.options??{},
      frequencyHz:Math.round(this.c.frequency*1e6),processed:this.pos,total:this.total,ranges:this.ranges,
      decodeResults:this.results,decodePending:this.pending,decodeDroppedSamples:this.dropped,audioUnderruns:this.audioGaps,errors:this.errors};
  }
  async recording(){
    const ranges=this.ranges.record.map(r=>({...r}));
    if(!ranges.length)throw Error('Nenhuma amostra registrada.');
    const bytes=new Int8Array(ranges.reduce((sum,r)=>sum+r.end-r.first,0)*2),captures=[];
    let next=0;
    for(const {first,end} of ranges){
      const start=first-this.first,stamp=Date.parse(this.c.time);
      captures.push({'core:sample_start':next/2,'core:global_index':first,'core:frequency':Math.round(this.c.frequency*1e6),
        ...(Number.isFinite(stamp)?{'core:datetime':new Date(stamp+start/this.c.rate*1000).toISOString()}:{})});
      next+=(end-first)*2;
    }
    next=0;
    for(const part of this.recorded){bytes.set(part,next);next+=part.length;}
    return packSigmfArchive('canal', {global:{'core:version':'1.2.0','core:datatype':'ci8','core:sample_rate':this.c.rate,
      'core:description':this.id+' · '+this.c.source+(this.c.routeOrigin?' · '+JSON.stringify(this.c.routeOrigin):'')},captures,annotations:[]},bytes);
  }
  close(){
    this.closed=true;clearTimeout(this.timer);this.worker?.terminate();if(this.ctx)void this.ctx.close();
    this.active.clear();
  }
}
