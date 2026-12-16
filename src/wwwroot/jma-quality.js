export function readJmaQuality(buffer,{firstLine,height}){
  const bytes=new Uint8Array(buffer),view=new DataView(buffer);
  if(bytes.length<16||bytes[0]!==0||view.getUint16(1)!==16||bytes[3]!==0||
    !Number.isSafeInteger(firstLine)||firstLine<1||!Number.isSafeInteger(height)||height<1)
    throw Error('Cabeçalho ou intervalo do segmento JMA inválido.');
  const end=view.getUint32(4);
  if(end<16||end>bytes.length)throw Error('Cabeçalho JMA truncado.');
  let record=null;
  for(let index=16;index<end;){
    if(index+3>end)throw Error('Registro JMA truncado.');
    const size=view.getUint16(index+1);
    if(size<3||index+size>end)throw Error('Registro JMA truncado.');
    if(bytes[index]===132){
      if(record!==null)throw Error('O segmento tem mais de um registro de qualidade JMA.');
      record=new TextDecoder('ascii').decode(bytes.subarray(index+3,index+size)).trim();
    }
    index+=size;
  }
  const lastLine=firstLine+height-1;
  if(record===null)return {state:'unavailable',firstLine,lastLine,lines:[]};
  if(record==='NO_ERROR')return {state:'no-error-reported',firstLine,lastLine,lines:[]};
  const fields=record.split(/\r\n|\r|\n/),lines=[],seen=new Set();
  if(fields.length%2!==0)throw Error('Registro de qualidade JMA incompleto.');
  for(let i=0;i<fields.length;i+=2){
    const line=/^LINE\s*:=\s*(\d+)$/i.exec(fields[i].trim());
    const fraction=/^ERROR\s*:=\s*(\d+(?:\.\d+)?)$/i.exec(fields[i+1].trim());
    const sceneLine=Number(line?.[1]),errorFraction=Number(fraction?.[1]);
    if(!line||!fraction||!Number.isSafeInteger(sceneLine)||sceneLine<firstLine||sceneLine>lastLine||
      seen.has(sceneLine)||!Number.isFinite(errorFraction)||errorFraction>1)
      throw Error('Linha ou fração de erro inválida no registro de qualidade JMA.');
    seen.add(sceneLine);
    lines.push({sceneLine,segmentLine:sceneLine-firstLine+1,errorFraction,errorPercent:errorFraction*100});
  }
  return {state:'line-errors-reported',firstLine,lastLine,lines:lines.sort((a,b)=>a.sceneLine-b.sceneLine)};
}
