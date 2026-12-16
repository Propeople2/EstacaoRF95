import {readWwv} from './wwv-clock.js';
import {openAo40} from './ao40.js';
import {decodeOlivia} from './olivia.js';
import {contestiaReferences} from './contestia-references.js';
import {radioChecks} from './radio-references.js';
import {ifkChecks} from './ifk-references.js';
import {weatherChecks} from './weather-compatibility.js';
import {navigationEnvelope,analyzeVor} from './vor.js';
import {analyzeIls} from './ils.js';
import {readNxdnFrames} from './nxdn-sacch.js';
import {readAudioPcm} from './sstv.js';
import * as RF from './signal.js';
import {decodeCW,decodeRTTY,demoTelegraph,decodeCwAudio,decodeRttyAudio} from './digital.js';
import * as APRS from './aprs.js';
import {decodePSK31,psk31Example,pskVaricodeExample,decodePskVaricode,decodePskAudio,pskModes,qpskModes} from './psk31.js';
import {readPagingIq,exampleWords} from './pocsag.js';
import {decodeRds,rdsDemonstration} from './rds.js';
import {runDsp} from './dsp-studio.js';
import {integrateSpectrum,spectraDelta} from './observatory.js';
import {iqWindow} from './iq-window.js';
import {runReceivePlan,dspTextOutputs,parseDspTextOptions} from './dsp-output.js';
import {envelopeTemplate,scanEnvelope} from './inspection.js';

const printText='ESTACAO RF 95';
const pskText='RF 95 psk31';
const pskOffset=1005;
const cleanRds=()=>({iq:rdsDemonstration({seconds:2.5,pilotOffset:2}),rate:384000,frequency:98.5,
  source:'Simulação · RDS',time:new Date().toISOString()});
function warpedAprs(badFcs=false){
  const capture=APRS.example(144.39,{badFcs}),length=capture.iq.length/2,samples=[];
  for(let i=0;i<length;i+=1+.038*Math.sin(6*Math.PI*i/length)){
    const index=2*Math.floor(i);
    samples.push(capture.iq[index],capture.iq[index+1]);
  }
  return {...capture,iq:Int8Array.from(samples),source:'Simulação · APRS com relógio variável'};
}
const pagerRates=[512,1200,2400];
const otherPsk=['PSK63','PSK125'];
function pagerFixture(baud,damaged=false){
  const words=exampleWords.slice();
  if(damaged)words[5]^=1;
  const bits='10'.repeat(288)+words.map(w=>(w>>>0).toString(2).padStart(32,'0')).join('')+'0'.repeat(32);
  const rate=48000,iq=new Int8Array(2*Math.ceil(bits.length*rate/baud));
  let phase=0;
  for(let n=0;n<iq.length/2;n++){
    const positive=bits[Math.floor(n*baud/rate)]==='1';
    phase+=2*Math.PI*(positive!==(baud===1200)?3200:-3200)/rate;
    iq[2*n]=Math.round(70*Math.cos(phase));iq[2*n+1]=Math.round(70*Math.sin(phase));
  }
  return {iq,rate,frequency:145,source:'POCSAG sintético · '+baud+' Bd',time:new Date().toISOString()};
}
const examples={
  ...Object.fromEntries(otherPsk.map(mode=>[mode,()=>pskVaricodeExample(14.07,{mode,message:'teste '+mode,offset:800,lead:197})])),
  ...Object.fromEntries(pagerRates.map(baud=>['pager'+baud,()=>pagerFixture(baud)])),
  cw:()=>demoTelegraph('CW',14.07),
  rtty:()=>demoTelegraph('RTTY',14.07),
  psk:()=>psk31Example(14.07,{offset:pskOffset,message:pskText,lead:417}),
  aprs:()=>APRS.example(144.39),
  ads:()=>RF.demoModeS(),
  rds:cleanRds,
  dsp:()=>RF.syntheticPair(98.5),
  adaptive:()=>warpedAprs(),
  dual:()=>RF.syntheticPair(98.5)
};
const fldigiReferences=[
  [31,'ESTACAO RF 95 TESTE LOCAL','3f080463ea0cef4d841540688c1985eceb4e0f885e1065fc3f5e8d41d770a5e6'],
  [63,'RF95 BPSK63 TESTE DE ARQUIVO','4869382ff2f56400e084f0259196ef80f5e75308d75019925417d9d5cc133a6b'],
  [125,'RF95 BPSK125 TESTE DE ARQUIVO','f1523e2a282dc5a9227c07f2493bc17b43e2d4c8496fe2d4365aa2b7b4ebe874']
].map(([speed,output,sha256])=>({id:'fldigi-bpsk'+speed,mode:'PSK'+speed,output,sha256}));
const navigationReferences=[
  ['vor','VOR convencional',67.582335,'ff50c6fd36e3e18cf410b0f29602ce40061c46097f5939e49f628273584c4858'],
  ['loc','ILS localizador',-.0499893,'f32e05879f4d5aeb22fb9aa1649615d8bfff09dd84bec51404f576972402baa0'],
  ['gs','ILS glide slope',.1399622,'e01a521afa3622473b4600ce956cdce3b9c743530adb7bd47c2fcc01665b92f6']
];
export const compatibilityCases=[
  ...weatherChecks,...radioChecks,...ifkChecks,
  ...contestiaReferences.map(({profile,reverse,sha256})=>{
    const id='contestia-'+profile.replace('/','-');
    return {id,title:'Contestia '+profile,file:id+'.bin',fixture:'PCM mono a 8 kHz · '+(reverse?'tons invertidos':'tons diretos'),
      expected:'TESTE RF95! três vezes · zero no silêncio',reference:{engine:'Codificador Fldigi',version:'4.2.13',
        platform:'Windows',mode:'Contestia '+profile,carrierHz:1500,output:'TESTE RF95! '.repeat(3),sha256}};
  }),
  {id:'ao73-fec',title:'FUNcube-1 · AO-40 FEC',file:'ao73-reference.bin',fixture:'5.200 símbolos do codificador AMSAT/JRM',
    expected:'256 bytes idênticos à origem, controle sem sincronismo recusado',
    reference:{engine:'Codificador JRM AO-40',version:'1.0',platform:'Windows',mode:'FUNcube-1 FM',output:'256 bytes · slot 12',
      sha256:'bea548d76a9ed1cfcd407cfe294edec6e492529718446e276ab0dbdc2478f583'}},
  ...navigationReferences.map(([id,mode,value,sha256])=>({id:'nav-'+id,title:mode,file:'nav-'+id+'.cs8',
    fixture:'I/Q sintético CI8 · 96 kS/s · canal a +7.300 Hz',expected:(id==='vor'?'Radial em graus ':'DDM ')+value+' · sem medida no silêncio',
    reference:{engine:'NumPy',version:'2.3.5',platform:'Windows',mode,carrierHz:7300,output:String(value),sha256}})),
  ...[['cw','E TESTE RF','a677805917152eefc730953f47dca7a2a0441d4d113d725a201b0895d4187149'],
    ['rtty','TESTE RF','b4d5d89207c7854fc369af9cfd937855b7364b069f84e700e62e987e1f641e2b']].map(([mode,output,sha256])=>({
      id:'fldigi-'+mode,title:mode.toUpperCase()+' · interoperabilidade Fldigi',file:'fldigi-'+mode+'.wav',
      fixture:mode==='cw'?'Morse a 20 WPM com preâmbulo EE':'ITA2 a 45,45 Bd, desvio de 170 Hz',
      expected:'Mensagem TESTE RF · silêncio sem caracteres',reference:{engine:'Fldigi',version:'4.2.13',platform:'Windows',
        mode:mode.toUpperCase(),carrierHz:1000,output,sha256}})),
  ...fldigiReferences.map(({id,mode,output,sha256})=>({id,title:'B'+mode+' · interoperabilidade Fldigi',file:id+'.wav',
    fixture:(mode==='PSK31'?'WAV exportado pela Estação':'WAV sintético de referência')+' · PCM16 mono, 8 kHz',
    expected:output+' · silêncio sem caracteres',reference:{engine:'Fldigi',version:'4.2.13',platform:'Windows',mode:'B'+mode,carrierHz:1000,output,sha256}})),
  {id:'wwv-clock',title:'WWVH · minuto UTC',file:'wwv-reference.wav',fixture:'WAV sintético · tabela de código horário NTP',expected:'2024-12-31T23:58:00.000Z · +0,3 s · 0 no silêncio'},
  {id:'nxdn-sacch',title:'NXDN · SACCH',file:'nxdn-reference.bin',fixture:'Dois quadros de teste MMDVM e controle com CRC inválido',expected:'RAN 7 e 41 · 2 CRC inválidos no controle'},
  ...otherPsk.map(mode=>({id:mode,title:'B'+mode,fixture:'CI8 a +800 Hz e controle silencioso',expected:'teste '+mode+' · 0 no silêncio'})),
  ...pagerRates.map(baud=>({id:'pager'+baud,title:'POCSAG '+baud+' Bd',fixture:'CI8 sintético e mensagem com erro de paridade',expected:'98761 · ESTACAO RF 95 · 0 no controle'})),
  {id:'cw',title:'Morse CW',fixture:'Texto sintético a 18 WPM',expected:printText},
  {id:'rtty',title:'RTTY ITA2',fixture:'Letras e números a 45,45 baud',expected:printText},
  {id:'psk',title:'BPSK31',fixture:'Portadora a +1.005 Hz e início desalinhado',expected:pskText},
  {id:'aprs',title:'APRS / AX.25',fixture:'Quadro válido e quadro com FCS alterado',expected:'1 válido · 0 no controle'},
  {id:'ads',title:'ADS-B / DF17',fixture:'Par de mensagens CPR em I/Q',expected:'1 alvo com posição'},
  {id:'rds',title:'RDS',fixture:'Subportadora de teste com piloto deslocado',expected:'RF95 FM · 0 grupos no controle'},
  {id:'dsp',title:'Decimação DSP',fixture:'Duas portadoras a ±24 kHz',expected:'48 kS/s · canal fora da banda atenuado'},
  {id:'trigger',title:'Gravador por disparo',fixture:'Blocos de I/Q com posições conhecidas',expected:'3.600 pares · disparo no par 1.200'},
  {id:'power',title:'Integração espectral',fixture:'Dois níveis de um mesmo tom',expected:'6,02 dB de diferença'},
  {id:'adaptive',title:'Relógio APRS adaptativo',fixture:'Deriva variável e FCS alterado no controle',expected:'1 adaptativo · 0 no controle'},
  {id:'dual',title:'Duas vias DSP',fixture:'Duas portadoras a ±24 kHz',expected:'96 e 48 kS/s · canais isolados'},
  {id:'envelope',title:'Envelope entre capturas',fixture:'Padrão deslocado e I/Q silencioso',expected:'Amostra 2.592 · 0 no silêncio'}
].map(item=>({...item,hasCapture:Boolean(examples[item.id])}));

export const compatibilityCapture=id=>examples[id]?.();
const verdict=(passed,actual)=>({passed,actual});
const tests={
  ...Object.fromEntries(contestiaReferences.map(({profile,reverse})=>['contestia-'+profile.replace('/','-'),buffer=>{
    const pcm=new DataView(buffer),audio=Float32Array.from({length:pcm.byteLength/2},(_,i)=>pcm.getInt16(2*i,true)/32768);
    const options={family:'Contestia',profile,centerHz:1500,reverse};
    const text=decodeOlivia(audio,options).text,quiet=decodeOlivia(new Float32Array(audio.length),options).text;
    return verdict(text==='TESTE RF95! '.repeat(3)&&quiet==='',text.trim()+' · '+quiet.length+' caracteres no silêncio');
  }])),
  'ao73-fec':buffer=>{
    const input=new Uint8Array(buffer),decoded=openAo40(input);
    const matches=decoded.payload.reduce((n,v,i)=>n+Number(v===(i===0?140:(19*i+13)%256)),0);
    let rejected=false;
    try{openAo40(new Uint8Array(5200));}catch(error){rejected=error.message.includes('Sincronismo');}
    return verdict(matches===256&&decoded.frames[0].slot===12&&rejected,matches+' bytes idênticos · slot '+decoded.frames[0].slot+
      ' · controle '+(rejected?'recusado':'aceito'));
  },
  ...Object.fromEntries(navigationReferences.map(([id,,expected])=>['nav-'+id,buffer=>{
    const iq=new Int8Array(buffer),frequency=id==='vor'?113.3:id==='loc'?110.3:332.1;
    const read=data=>{
      const envelope=navigationEnvelope({iq:data,rate:96000,frequency},Math.round(frequency*1e6)+7300);
      return id==='vor'?analyzeVor(envelope):analyzeIls(envelope);
    };
    const value=read(iq),negative=read(new Int8Array(iq.length)),metric=id==='vor'?'radial':'ddm';
    return verdict(value.valid&&Math.abs(value[metric]-expected)<(id==='vor'?1:.005)&&!negative.valid&&negative[metric]===null,
      metric+' '+(value[metric]?.toFixed(5)??'indisponível')+' · silêncio '+(negative.valid?'com medida':'sem medida'));
  }])),
  ...Object.fromEntries(['cw','rtty'].map(mode=>['fldigi-'+mode,buffer=>{
    const audio=readAudioPcm(buffer,15),silence={rate:audio.rate,samples:new Float32Array(audio.samples.length)};
    const decode=mode==='cw'?a=>decodeCwAudio(a,{tone:1000,speed:20}):a=>decodeRttyAudio(a,{center:1000});
    const text=decode(audio).text.trim(),quiet=decode(silence).text.trim();
    return verdict(audio.rate===8000&&text===(mode==='cw'?'EE TESTE RF':'TESTE RF')&&!quiet,
      text+' · '+quiet.length+' caracteres no silêncio');
  }])),
  ...Object.fromEntries(fldigiReferences.map(({id,mode,output})=>[id,buffer=>{
    const audio=readAudioPcm(buffer,15),options={tone:1000,mode};
    const decoded=decodePskAudio(audio,options);
    const silence=decodePskAudio({samples:new Float32Array(audio.rate),rate:audio.rate},options);
    return verdict(audio.rate===8000&&decoded.text===output&&!silence.text,
      decoded.text+' · '+silence.text.length+' caracteres no silêncio');
  }])),
  'wwv-clock':buffer=>{
    const good=readWwv(buffer).rows;
    const silence=buffer.slice(0);
    // The reference is canonical PCM WAV with a 44-byte header.
    new Uint8Array(silence,44).fill(0);
    const count=readWwv(silence).rows.length;
    const row=good[0];
    return verdict(good.length===1&&row.utc==='2024-12-31T23:58:00.000Z'&&row.dut1Seconds===.3&&row.stationHint==='WWVH'&&count===0,
      (row?row.utc+' · '+row.stationHint+' · DUT1 '+row.dut1Seconds+' s':'Sem minuto válido')+' · '+count+' no silêncio');
  },
  'nxdn-sacch':buffer=>{
    const bytes=new Uint8Array(buffer),good=readNxdnFrames(bytes);
    const corrupt=bytes.slice();
    for(let i=0;i<corrupt.length;i+=48)corrupt.fill(0,i+5,i+12);
    const bad=readNxdnFrames(corrupt);
    const fragments=good.rows.map(r=>r.fragment).join(',');
    const ran=good.rows.map(r=>r.ran).join(',');
    return verdict(fragments==='67686,150833'&&ran==='7,41'&&bad.rejected.crc===2&&!bad.rows.length,
      'RAN '+ran+' · fragmentos '+fragments+' · '+bad.rejected.crc+' CRC inválidos no controle');
  },
  ...Object.fromEntries(otherPsk.map(mode=>[mode,()=>{
    const sample=examples[mode](),options={mode,offset:800};
    const good=decodePskVaricode(sample,options),silent=decodePskVaricode({...sample,iq:new Int8Array(sample.iq.length)},options);
    return verdict(good.text==='teste '+mode&&silent.accepted===0,good.text+' · '+silent.accepted+' no silêncio');
  }])),
  ...Object.fromEntries(pagerRates.map(baud=>['pager'+baud,()=>{
    const good=readPagingIq(pagerFixture(baud),baud),bad=readPagingIq(pagerFixture(baud,true),baud);
    const m=good.messages[0];
    return verdict(good.messages.length===1&&m.address===98761&&m.text==='ESTACAO RF 95'&&
      good.inverted===(baud===1200)&&bad.invalid>0&&!bad.messages.length,
      (m?m.address+' · '+m.text:'Sem mensagem')+' · '+bad.messages.length+' no controle');
  }])),
  cw:()=>{const text=decodeCW(examples.cw()).text.trim();return verdict(text===printText,text);},
  rtty:()=>{const text=decodeRTTY(examples.rtty()).text.trim();return verdict(text===printText,text);},
  psk:()=>{
    const capture=examples.psk();
    const result=decodePSK31(capture,{offset:1000});
    const silent=decodePSK31({...capture,iq:new Int8Array(capture.iq.length)}).accepted;
    return verdict(result.text===pskText&&silent===0,result.text+' · '+silent+' no silêncio');
  },
  aprs:()=>{
    const pass=APRS.decode(examples.aprs()).packets.length;
    const fail=APRS.decode(APRS.example(144.39,{badFcs:true})).packets.length;
    return verdict(pass===1&&fail===0,pass+' válido · '+fail+' no controle');
  },
  ads:()=>{
    const positions=RF.airTracks(RF.modeSIQ(examples.ads())).filter(item=>Number.isFinite(item.latitude));
    return verdict(positions.length===1&&positions[0].icao==='40621D',positions.map(item=>item.icao).join(', ')||'Sem posição');
  },
  rds:()=>{
    const accepted=decodeRds(examples.rds()).station?.service;
    const absent=decodeRds(RF.syntheticFmStereo(98.5,{seconds:2.5})).station;
    return verdict(accepted==='RF95 FM'&&!absent,(accepted??'Sem identificação')+' · '+(absent?.groupCount??0)+' grupos no controle');
  },
  dsp:()=>{
    const c=examples.dsp();
    const output=runDsp({iq:c.iq,rate:c.rate,center:98_500_000},{format:'estacao-rf95-dsp',version:1,
      blocks:[{type:'center',value:24000},{type:'decimate',value:4}]});
    const levels=RF.fftSpectrum(output.iq,4096,32);
    const read=hz=>levels[2048+Math.round(hz/output.rate*4096)];
    const gap=read(1230)-read(650);
    return verdict(output.rate===48000&&output.offset===24&&gap>30,output.rate+' S/s · diferença '+RF.fmt(gap,1)+' dB');
  },
  trigger:()=>{
    const recorder=iqWindow(24000,()=>1000);
    recorder.push(new Int8Array(2400).fill(9));
    recorder.push(new Int8Array(2400).fill(26),{preMs:50,postMs:50});
    const event=recorder.push(new Int8Array(2400).fill(61));
    return verdict(event?.complete&&event.iq.length===7200&&event.triggerSample===1200&&event.iq[2400]===26,
      event?event.iq.length/2+' pares · posição '+event.triggerSample:'Sem evento');
  },
  power:()=>{
    const spectrum=amplitude=>{
      const iq=new Int8Array(4096);
      for(let i=0;i<iq.length/2;i++){iq[i*2]=amplitude*Math.cos(i*Math.PI/2);iq[i*2+1]=amplitude*Math.sin(i*Math.PI/2);}
      return integrateSpectrum({iq,rate:24000,frequency:1420.406},0,1);
    };
    const delta=spectraDelta(spectrum(20),spectrum(40))[1536];
    return verdict(Math.abs(delta-6.0206)<.01,RF.fmt(delta,2)+' dB');
  },
  adaptive:()=>{
    const plan={format:'estacao-rf95-dsp',version:1,blocks:[{type:'decimate',value:2}],output:'APRS'};
    const read=input=>runReceivePlan({...input,center:144390000},plan).terminal.frames;
    const valid=read(warpedAprs()),bad=read(warpedAprs(true));
    const label=valid.clockMode==='adaptive'?' adaptativo':'';
    return verdict(valid.accepted===1&&label!==''&&bad.accepted===0,
      valid.accepted+label+' · '+bad.accepted+' no controle');
  },
  dual:()=>{
    const output=runReceivePlan({...examples.dual(),center:98500000},{
      format:'estacao-rf95-dsp',version:1,blocks:[{type:'center',value:24000},{type:'decimate',value:2}],
      branch:{blocks:[{type:'center',value:-24000},{type:'decimate',value:4}]}});
    function levelDifference(route,channel,other){
      const levels=RF.fftSpectrum(route.iq,4096,32);
      const read=hz=>levels[2048+Math.round(hz/route.rate*4096)];
      return read(channel)-read(other);
    }
    const both=output.rate===96000&&output.branch.rate===48000;
    const min=Math.min(levelDifference(output,1230,650),levelDifference(output.branch,650,1230));
    return verdict(both&&min>30,output.rate/1000+' e '+output.branch.rate/1000+' kS/s · mínimo '+RF.fmt(min,1)+' dB');
  },
  envelope:()=>{
    const first=2592,length=864,anchor=new Int8Array(length*2),other=new Int8Array(8640);
    for(let i=0;i<length;i++){
      const block=Math.floor(i/9),level=(block*block*19+block*5)%53+30;
      anchor[2*i]=level;
      other[2*(first+i)+1]=level-12;
    }
    const pattern=envelopeTemplate(anchor,0,length),hit=scanEnvelope(other,pattern).hits[0];
    const blank=scanEnvelope(new Int8Array(other.length),pattern).hits.length;
    return verdict(hit?.firstSample===first&&hit.score>.999&&blank===0,
      'Amostra '+(hit?.firstSample??'—')+' · '+blank+' no silêncio');
  }
};

export function runCompatibility(id,buffer){
  const spec=compatibilityCases.find(item=>item.id===id);
  if(!spec)throw new Error('Ensaio desconhecido.');
  const start=performance.now();
  let result;
  try{result=tests[id](buffer);}
  catch(error){result=verdict(false,error.message);}
  return {...spec,...result,elapsedMs:Math.round(performance.now()-start)};
}

export const captureDecoders={
  CW_TEXT:'Morse CW',RTTY:'RTTY ITA2',
  ...Object.fromEntries(Object.keys(qpskModes).map(mode=>[mode,mode+' · Varicode'])),
  ...Object.fromEntries(Object.keys(pskModes).map(mode=>[mode,'B'+mode])),
  APRS:'APRS / AX.25',ADS:'ADS-B / DF17',RDS:'RDS'
};
export function readCompatibilityCapture({capture,decoder,options,expected}){
  const started=performance.now();
  if(!Object.hasOwn(captureDecoders,decoder))throw new Error('Decodificador de ensaio desconhecido.');
  let detected,observed,parameters={},protocol={synchronized:null,crcPassed:null,crcRejected:null,fecCorrected:null};
  if(Object.hasOwn(dspTextOutputs,decoder)){
    parameters=parseDspTextOptions(decoder,options);
    const result=dspTextOutputs[decoder].decode(capture,parameters);
    const {text}=result;
    if(Object.hasOwn(qpskModes,decoder)&&result.decisions?.length)
      protocol={...protocol,synchronized:true,fec:{method:'Viterbi',coherence:result.coherence,symbols:result.decisions.length}};
    detected=Boolean(text);
    observed=text;
  }else if(decoder==='APRS'){
    parameters={clockSearch:true,offset:0};
    const result=APRS.decode(capture,0,parameters);
    detected=result.accepted>0;
    observed=result.text;
    protocol={...protocol,synchronized:result.integrity.fcsPassed+result.integrity.fcsRejected>0,
      crcPassed:result.integrity.fcsPassed,crcRejected:result.integrity.fcsRejected,integrityUnit:'quadro candidato HDLC'};
  }else if(decoder==='ADS'){
    const tracks=RF.airTracks(RF.modeSIQ(capture));
    detected=tracks.length>0;
    observed=tracks.map(track=>track.icao).join('\n');
  }else{
    const offsetHz=options?.offsetHz??0;
    const decoded=decodeRds(capture,{offsetHz});
    const {station}=decoded;
    const valid=decoded.evidence?.validGroups??null;
    protocol={...protocol,synchronized:valid>0?true:null,crcPassed:valid,integrityUnit:'grupo RDS',
      signalState:decoded.evidence?.state??null,inputProblem:decoded.problem??null,
      processedPairs:Number.isFinite(decoded.duration)?Math.round(decoded.duration*capture.rate):null};
    parameters={offsetHz,tunedHz:Math.round(capture.frequency*1e6)+offsetHz,groups:station?.groupCount??0,
      radioTextPlus:station?.radioTextPlus??null,enhancedRadioText:station?.enhancedRadioText??null};
    detected=Boolean(station?.groupCount);
    observed=[station?.pi,station?.service,station?.radiotext,station?.enhancedRadioText?.value,station?.radioTextPlus?.title,
      station?.radioTextPlus?.artist,station?.radioTextPlus?.album].filter(Boolean).join('\n');
  }
  return {decoder,capture:{...capture,iq:undefined,pairs:capture.iq.length/2},parameters,protocol,expected,
    observed:observed??'',detected,passed:expected?Boolean(detected&&observed?.includes(expected)):null,
    elapsedMs:Math.round(performance.now()-started)};
}

