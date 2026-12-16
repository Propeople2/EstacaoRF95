const schema='estacao-rf95-evidencia';
const maximumBytes=72_000_000;
const viewOptions=[2,5,10,18,30,50,100];

export async function describeEvidenceCapture(capture){
  if(capture.iq.length>maximumBytes)throw new Error('Escolha uma captura de até 72 MB para guardar a evidência.');
  const digest=await crypto.subtle.digest('SHA-256',capture.iq);
  return {frequencyMHz:Math.round(capture.frequency*1e6)/1e6,rate:capture.rate,source:capture.source,time:capture.time,
    archiveId:capture.archiveId??null,rootSample:capture.firstSample??0,bytes:capture.iq.length,
    sha256:Array.from(new Uint8Array(digest),value=>value.toString(16).padStart(2,'0')).join('')};
}

export async function createMeasurementEvidence(item,appVersion){
  const {capture,position,viewMs,question,answers,measured,firstSample,sampleCount,reference,referencePosition,spectrum}=item;
  const [selection,comparison]=await Promise.all([describeEvidenceCapture(capture),
    reference?describeEvidenceCapture(reference.capture):null]);
  return {format:schema,formatVersion:1,version:appVersion,question,answers,measured,viewMs,
    selection:{...selection,position,firstSample,sampleCount,spectrum},
    reference:comparison?{...comparison,position:referencePosition}:null};
}

export function validEvidenceAnchor(value){
  return value&&Number.isFinite(value.frequencyMHz)&&value.frequencyMHz>=1&&value.frequencyMHz<=6000&&
    Number.isInteger(value.rate)&&value.rate>=8000&&value.rate<=20e6&&
    Number.isInteger(value.bytes)&&value.bytes>=2&&value.bytes<=maximumBytes&&value.bytes%2===0&&
    Number.isSafeInteger(value.rootSample)&&value.rootSample>=0&&value.rootSample<=Number.MAX_SAFE_INTEGER-value.bytes/2&&
    typeof value.sha256==='string'&&/^[a-f\d]{64}$/.test(value.sha256)&&
    (value.archiveId===null||(typeof value.archiveId==='string'&&/^[a-f\d]{32}$/i.test(value.archiveId)))&&
    Number.isFinite(value.position)&&value.position>=0&&value.position<=1;
}

export function readMeasurementEvidence(data){
  if(data?.format!==schema||data.formatVersion!==1||typeof data.question!=='string'||data.question.length>256||
    !viewOptions.includes(data.viewMs)||!validEvidenceAnchor(data.selection)||(data.reference!==null&&!validEvidenceAnchor(data.reference)))
    throw new Error('Abra uma evidência com identificação SHA-256 da captura e uma janela válida.');
  const {selection,reference,viewMs,question}=data;
  const count=Math.min(selection.bytes/2,Math.max(32,Math.round(selection.rate*viewMs/1000)));
  const start=Math.round((selection.bytes/2-count)*selection.position);
  if(start!==selection.firstSample||count!==selection.sampleCount)
    throw new Error('A posição declarada na evidência diverge da janela I/Q.');
  return {selection,reference,viewMs,question};
}

export async function matchesEvidenceCapture(anchor,capture){
  if(!capture||anchor.bytes!==capture.iq.length||anchor.rate!==capture.rate||
    Math.round(anchor.frequencyMHz*1e6)!==Math.round(capture.frequency*1e6)||
    anchor.rootSample!==(capture.firstSample??0))return false;
  return (await describeEvidenceCapture(capture)).sha256===anchor.sha256;
}
