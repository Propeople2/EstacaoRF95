import {measureReference} from './frequency-reference.js';
import {binAt,fftReadout,frequencyAt} from './spectrum-analyzer.js';

function chainOf(capture){
  return {source:capture.source,antenna:capture.antenna??'',setup:capture.setup??'',
    rate:capture.rate,centerHz:Math.round(capture.frequency*1e6)};
}

function fixedGainChain(chain){
  const pluto=/^(?:ADALM[^\w]Pluto|Pluto)(?:\s|$)/i.test(chain.source)&&/^Manual \d+ dB$/.test(chain.setup);
  const hackrf=/^HackRF(?:\s|$)/i.test(chain.source)&&
    /^(?:(?:IF \d+ dB · BB \d+ dB|LNA \d+ dB · VGA \d+ dB)(?: · serial [a-f0-9]{32})?|Serial [a-f0-9]{32} · IF \d+ dB · BB \d+ dB)$/i.test(chain.setup);
  return Boolean(chain.antenna&&(pluto||hackrf));
}

function hasClipping(capture,spectrum){
  const first=spectrum.firstSample-(capture.firstSample??0);
  const end=first+spectrum.length+(spectrum.count-1)*spectrum.length/2;
  for(let i=first*2;i<end*2;i++){
    if(capture.iq[i]<=-128||capture.iq[i]>=127)return true;
  }
  return false;
}

function validityEnd(day){
  const time=typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)?Date.parse(day+'T23:59:59.999Z'):NaN;
  return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===day?time:NaN;
}

function validReferenceWindow(validThrough,utc){
  return Number.isFinite(Date.parse(utc))&&Date.parse(utc)<=validityEnd(validThrough);
}

export function levelAtReceiver(sourceDbm,sourceBoundDb,lossDb,lossBoundDb){
  if(![sourceDbm,sourceBoundDb,lossDb,lossBoundDb].every(Number.isFinite)||
    sourceDbm< -150||sourceDbm>0||sourceBoundDb<=0||lossDb<0||lossDb>150||
    lossBoundDb<0||(lossDb>0&&lossBoundDb===0)||sourceBoundDb+lossBoundDb>30||sourceDbm-lossDb< -150)
    throw Error('Confira o nível, as perdas e os limites de incerteza. Perda positiva exige incerteza do caminho.');
  return {refDbm:sourceDbm-lossDb,uncertaintyDb:sourceBoundDb+lossBoundDb,
    pathBudget:{sourceDbm,sourceBoundDb,lossDb,lossBoundDb,method:'sum-of-bounds'}};
}
function checkedBudget(b,refDbm,uncertaintyDb){
  if(b===undefined)return {};
  if(b?.method!=='sum-of-bounds')throw Error('Método de incerteza incompatível.');
  const result=levelAtReceiver(b.sourceDbm,b.sourceBoundDb,b.lossDb,b.lossBoundDb);
  if(result.refDbm!==refDbm||result.uncertaintyDb!==uncertaintyDb)
    throw Error('O nível ou a incerteza não corresponde ao caminho declarado.');
  return {pathBudget:result.pathBudget};
}
export function calibrateLevel(capture,{name,refDbm,uncertaintyDb,pathBudget,radiusHz,referenceHz,toleranceHz,position,
  referenceNote='',validThrough=''}){
  if(!name.trim()||name.length>60||!Number.isFinite(refDbm)||refDbm< -150||refDbm>0||
    !Number.isFinite(uncertaintyDb)||uncertaintyDb<=0||uncertaintyDb>30||
    !Number.isFinite(radiusHz)||radiusHz<500||radiusHz>20000)
    throw new Error('Informe a cadeia, o nível de entrada, a incerteza e o raio de validade em torno da referência.');
  if(typeof referenceNote!=='string'||referenceNote.length>120||
    (validThrough&&!validReferenceWindow(validThrough,capture.time)))
    throw new Error('Use uma data de validade UTC compatível com o horário da captura de referência.');
  const chain=chainOf(capture);
  const simulation=capture.source==='Simulação · referência de nível';
  if(!simulation&&!fixedGainChain(chain))
    throw new Error('Use I/Q do HackRF ou do Pluto com ganho fixo e cadeia identificada.');
  const {spectrum,observedHz,marginDb}=measureReference(capture,{referenceHz,toleranceHz,position});
  const peak=binAt(spectrum,observedHz);
  const first=peak-4,last=peak+4;
  const lower=referenceHz-radiusHz,upper=referenceHz+radiusHz;
  if(first<0||last>=spectrum.length||frequencyAt(spectrum,first)-spectrum.binHz/2<lower||
    frequencyAt(spectrum,last)+spectrum.binHz/2>upper||lower<=frequencyAt(spectrum,0)||
    upper>=frequencyAt(spectrum,spectrum.length-1)||Math.abs(referenceHz-chain.centerHz)<=radiusHz)
    throw new Error('A faixa de validade precisa incluir os bins da portadora e ficar afastada do centro e das bordas do I/Q.');
  if(hasClipping(capture,spectrum))throw new Error('A referência atingiu o limite digital. Reduza o ganho e repita a captura.');
  const powerDbfs=fftReadout(spectrum,first,last)?.channel?.powerDbfs;
  if(!Number.isFinite(powerDbfs))throw new Error('Não foi possível integrar a portadora de referência.');
  return {name:name.trim(),simulation,chain,refDbm,uncertaintyDb,...checkedBudget(pathBudget,refDbm,uncertaintyDb),lower,upper,referenceHz,observedHz,marginDb,powerDbfs,
    offsetDb:refDbm-powerDbfs,utc:capture.time??null,archiveId:capture.archiveId??null,
    ...(referenceNote.trim()?{referenceNote:referenceNote.trim()}:{}),...(validThrough?{validThrough}:{})};
}

export function readLevelProfile(data){
  if(!data||!(data.format==='estacao-rf95-nivel'&&data.formatVersion===1||
    data.format===undefined&&typeof data.version==='string'&&/^0\.\d+$/.test(data.version)))
    throw new Error('Abra um perfil de nível JSON exportado pela Estação RF 95.');
  const {name,simulation,chain,refDbm,uncertaintyDb,lower,upper,referenceHz,observedHz,marginDb,powerDbfs,offsetDb,
  utc,archiveId,referenceNote,validThrough,referenceSha256}=data;
  const {source,antenna,setup,rate,centerHz}=chain??{};
  const text=(value,length)=>typeof value==='string'&&value.length<=length;
  const radius=upper-referenceHz;
  if(!text(name,60)||!name.trim()||!text(source,512)||!text(antenna,512)||!text(setup,512)||
    typeof simulation!=='boolean'||simulation!==(source==='Simulação · referência de nível')||
    (!simulation&&!fixedGainChain(chain))||!Number.isInteger(rate)||rate<8000||rate>20e6||
    ![centerHz,referenceHz].every(value=>Number.isInteger(value)&&value>=1e6&&value<=6e9)||
    !Number.isInteger(lower)||!Number.isInteger(upper)||
    radius<500||radius>20000||referenceHz-lower!==radius||Math.abs(centerHz-referenceHz)<=radius||
    lower<=centerHz-rate/2||upper>=centerHz+rate/2||!Number.isFinite(observedHz)||
    observedHz<lower||observedHz>upper||!Number.isFinite(marginDb)||marginDb<0||
    !Number.isFinite(refDbm)||refDbm< -150||refDbm>0||!Number.isFinite(uncertaintyDb)||uncertaintyDb<=0||uncertaintyDb>30||
    !Number.isFinite(powerDbfs)||powerDbfs< -150||powerDbfs>4||!Number.isFinite(offsetDb)||
    Math.abs(offsetDb-(refDbm-powerDbfs))>1e-6||
    (referenceNote!==undefined&&!text(referenceNote,120))||
    (validThrough!==undefined&&!validReferenceWindow(validThrough,utc))||
    (utc!==null&&(!text(utc,40)||!/(?:Z|[+-]\d{2}:\d{2})$/i.test(utc)||!Number.isFinite(Date.parse(utc))))||
    (archiveId!==null&&(!text(archiveId,32)||!/^[a-f0-9]{32}$/i.test(archiveId)))||
    (referenceSha256!==undefined&&(typeof referenceSha256!=='string'||!/^[a-f0-9]{64}$/i.test(referenceSha256))))
    throw new Error('O perfil contém faixa, cadeia ou correção incompatível.');
  return {name,simulation,chain:{source,antenna,setup,rate,centerHz},refDbm,uncertaintyDb,...checkedBudget(data.pathBudget,refDbm,uncertaintyDb),lower,upper,referenceHz,observedHz,
    marginDb,powerDbfs,offsetDb,utc,archiveId,...(referenceNote?{referenceNote}:{}),...(validThrough?{validThrough}:{}),
    ...(referenceSha256?{referenceSha256:referenceSha256.toLowerCase()}:{})};
}

export function levelProfileTimeError(profile,capture){
  if(!profile.validThrough)return null;
  const measured=Date.parse(capture.time);
  if(!Number.isFinite(measured))return 'A captura não tem UTC para conferir a validade do perfil.';
  if(measured<Date.parse(profile.utc))return 'A captura é anterior à referência de calibração.';
  if(measured>validityEnd(profile.validThrough))return 'O perfil estava vencido no UTC da captura.';
  return null;
}

function incompatibleChain(profile,capture,spectrum){
  const timeError=levelProfileTimeError(profile,capture);
  if(timeError)return timeError;
  const chain=chainOf(capture);
  if(Object.keys(chain).some(key=>chain[key]!==profile.chain[key]))
    return 'A captura usa outra fonte, cadeia, frequência central, taxa ou ganho.';
  if(hasClipping(capture,spectrum))return 'O trecho foi medido com amostras saturadas.';
  return null;
}

function calibratedBand(profile,channel){
  if(channel.startHz<profile.lower||channel.endHz>profile.upper)
    return {error:'O canal A/B ultrapassa a faixa de validade do perfil.'};
  if(!Number.isFinite(channel.powerDbfs))return {error:'Canal sem potência mensurável.'};
  return {dbm:channel.powerDbfs+profile.offsetDb,unit:profile.simulation?'dBm simulado':'dBm estimado',
    uncertaintyDb:profile.uncertaintyDb};
}

export function calibratedChannel(profile,capture,spectrum,channel){
  if(!profile||!capture||!spectrum||!channel)return {error:'Selecione A e B e meça com Média de potência.'};
  const error=incompatibleChain(profile,capture,spectrum);
  return error?{error}:calibratedBand(profile,channel);
}

export function calibratedChannels(profile,capture,spectrum,{channel,adjacent}){
  if(!channel||!adjacent)return null;
  const error=incompatibleChain(profile,capture,spectrum);
  const {spacingHz,overlap,lower,upper}=adjacent;
  const sides=[['main',channel],['lower',lower],['upper',upper]];
  const bands=sides.map(([id,band])=>{
    const {startHz,endHz,powerDbfs}=band;
    const invalid=error||(band.covered===false?'Fora da janela I/Q.':
      id!=='main'&&overlap?'O canal adjacente se sobrepõe ao canal A/B.':null);
    const reading=invalid?{error:invalid}:calibratedBand(profile,band);
    return {id,startHz,endHz,powerDbfs,relativeDb:band.relativeDb??null,...reading};
  });
  return {spacingHz,bands};
}

export function calibratedDensity(profile,capture,spectrum){
  const error=incompatibleChain(profile,capture,spectrum);
  if(error)return {error};
  if(spectrum.options.detector!=='average')return {error:'Selecione Média de potência e meça novamente.'};
  const half=spectrum.binHz/2;
  const binFor=hz=>(hz-spectrum.centerHz)/spectrum.binHz+spectrum.length/2;
  const first=Math.max(0,Math.ceil(binFor(profile.lower+half))),last=Math.min(spectrum.length-1,Math.floor(binFor(profile.upper-half)));
  if(last<=first)return {error:'Aumente a resolução da FFT para obter pelo menos dois bins dentro do perfil.'};
  const offsetDb=profile.offsetDb-(spectrum.options.units==='density'?0:10*Math.log10(spectrum.enbw));
  const levels=spectrum.levels.slice(first,last+1).map(level=>Number.isFinite(level)?level+offsetDb:null);
  if(!levels.some(Number.isFinite))return {error:'Nenhuma densidade mensurável dentro da faixa calibrada.'};
  return {levels,first,last,binHz:spectrum.binHz,enbwHz:spectrum.enbw,
    startHz:frequencyAt(spectrum,first)-half,endHz:frequencyAt(spectrum,last)+half,
    unit:profile.simulation?'dBm/Hz simulado':'dBm/Hz estimado',uncertaintyDb:profile.uncertaintyDb};
}

export function verifyLevelReference(profile,capture,{label,expectedDbm,uncertaintyDb,maximumErrorDb,toleranceHz,position,sha256}){
  if(!profile?.referenceSha256)
    throw Error('A conferência precisa de um perfil com SHA-256 da captura de calibração.');
  if(!/^[a-f0-9]{64}$/.test(sha256)||sha256===profile.referenceSha256||
    (profile.archiveId&&profile.archiveId===capture.archiveId))
    throw Error('Escolha outra captura, com I/Q diferente da referência de calibração.');
  if(typeof label!=='string'||!label.trim()||label.length>120||!Number.isFinite(maximumErrorDb)||
    maximumErrorDb<=0||maximumErrorDb>30)
    throw Error('Informe a referência de conferência e o erro máximo aceitável.');
  const timeError=levelProfileTimeError(profile,capture);
  if(timeError)throw Error(timeError);
  const chain=chainOf(capture);
  if(Object.keys(chain).some(key=>chain[key]!==profile.chain[key]))
    throw Error('A captura usa outra fonte, cadeia, frequência central, taxa ou ganho.');
  const observed=calibrateLevel(capture,{name:profile.name,refDbm:expectedDbm,uncertaintyDb,
    radiusHz:profile.upper-profile.referenceHz,referenceHz:profile.referenceHz,toleranceHz,position});
  const measuredDbm=observed.powerDbfs+profile.offsetDb;
  const errorDb=measuredDbm-expectedDbm;
  const combinedUncertaintyDb=profile.uncertaintyDb+uncertaintyDb;
  const lowerErrorDb=errorDb-combinedUncertaintyDb,upperErrorDb=errorDb+combinedUncertaintyDb;
  const state=Math.abs(errorDb)+combinedUncertaintyDb<=maximumErrorDb?'within':
    Math.abs(errorDb)-combinedUncertaintyDb>maximumErrorDb?'outside':'inconclusive';
  return {label:label.trim(),expectedDbm,measuredDbm,errorDb,uncertaintyDb,combinedUncertaintyDb,
    maximumErrorDb,lowerErrorDb,upperErrorDb,state,sha256,archiveId:capture.archiveId??null,utc:capture.time??null,
    observedHz:observed.observedHz,powerDbfs:observed.powerDbfs};
}
