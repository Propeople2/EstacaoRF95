export const maxInmetBytes=3*1024*1024;

const normalize=value=>value.normalize('NFD').replace(/\p{M}/gu,'').trim().replace(/\s+/g,' ').toUpperCase();
const columns=[
  ['temperature',/^TEMPERATURA DO AR - BULBO SECO, HORARIA \(°?C\)$/,1],
  ['humidity',/^UMIDADE RELATIVA DO AR, HORARIA \(%\)$/,1,0,100],
  ['pressure',/^PRESSAO ATMOSFERICA AO NIVEL DA ESTACAO, HORARIA \((MB|HPA)\)$/,1,0],
  ['rain',/^PRECIPITACAO TOTAL, HORARIO \(MM\)$/,1,0],
  ['direction',/^VENTO, DIRECAO HORARIA \(GR\)(?: \(°\s*\(?GR\)?\))?$/,1,0,360],
  ['gust',/^VENTO, RAJADA MAXIMA \(M\/S\)$/,3.6,0],
  ['wind',/^VENTO, VELOCIDADE HORARIA \(M\/S\)$/,3.6,0]
];

function observationUtc(date,hour,line){
  const day=/^\d{4}([-\/])\d{2}\1\d{2}$/.test(date)?date.replaceAll('/','-'):'';
  const clock=/^(\d{2}):?(00)(?: UTC)?$/i.exec(hour);
  const utc=clock&&day?day+'T'+clock[1]+':00:00Z':'';
  const time=Date.parse(utc);
  if(!Number.isFinite(time)||new Date(time).toISOString().replace('.000Z','Z')!==utc)
    throw Error('Data ou hora UTC inválida na linha '+line+'.');
  return utc;
}

function reading(raw,field,min,max,line){
  if(!raw)return null;
  const value=/^-?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(raw)?Number(raw.replace(',','.')):NaN;
  if(value===-9999)return null;
  if(!Number.isFinite(value)||value<min||value>max)
    throw Error('Leitura inválida de '+field+' na linha '+line+'.');
  return value;
}

export function parseInmetStation(bytes){
  if(!bytes.byteLength||bytes.byteLength>maxInmetBytes)throw Error('Use um CSV INMET de até 3 MiB.');
  let content;
  try{content=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch{content=new TextDecoder('windows-1252').decode(bytes);}
  const lines=content.split(/\r\n|\n|\r/);
  const headerIndex=lines.slice(0,16).findIndex(line=>
    /^DATA(?: \(YYYY[-/]MM[-/]DD\))?\s*;\s*HORA (?:UTC|\(UTC\))\s*;/.test(normalize(line)));
  if(headerIndex<0)throw Error('Cabeçalho horário UTC do INMET ausente.');
  const metadata=new Map();
  for(const row of lines.slice(0,headerIndex)){
    const match=/^([^:;]+):\s*;?\s*([^;]*);?\s*$/.exec(row);
    if(!match)continue;
    const key=normalize(match[1]);
    if(metadata.has(key))throw Error('Metadado INMET duplicado.');
    metadata.set(key,match[2].trim());
  }
  const id=normalize(metadata.get('CODIGO (WMO)')??'');
  const name=metadata.get('ESTACAO'),region=metadata.get('REGIAO'),uf=metadata.get('UF');
  if(!/^[A-Z]\d{3}$/.test(id)||!name||!region||!/^[A-Z]{2}$/.test(uf??''))
    throw Error('Identificação da estação automática INMET incompleta.');
  const header=lines[headerIndex].split(';').map(normalize);
  if(header.at(-1)==='')header.pop();
  const mapped=[];
  for(const [field,pattern,factor,min=-Infinity,max=Infinity] of columns){
    const matches=header.map((label,index)=>pattern.test(label)?index:-1).filter(index=>index>=0);
    if(matches.length>1)throw Error('Coluna INMET duplicada: '+field+'.');
    if(matches.length)mapped.push({field,index:matches[0],factor,min,max});
  }
  if(!mapped.length)throw Error('Nenhuma variável horária INMET com unidade compatível.');
  const samples=[],seen=new Set();
  let missingHours=0;
  for(let index=headerIndex+1;index<lines.length;index++){
    if(!lines[index].trim())continue;
    const line=index+1,row=lines[index].split(';').map(cell=>cell.trim());
    if(row.length===header.length+1&&row.at(-1)==='')row.pop();
    if(row.length!==header.length)throw Error('Quantidade de colunas inválida na linha '+line+'.');
    const time=observationUtc(row[0],row[1],line);
    if(seen.has(time))throw Error('Hora UTC duplicada na linha '+line+'.');
    seen.add(time);
    if(seen.size>8784)throw Error('Importe até um ano de leituras por arquivo.');
    const sample={time};
    for(const {field,index,factor,min,max} of mapped){
      const value=reading(row[index],field,min,max,line);
      sample[field]=value===null?null:field==='direction'&&value===360?0:value*factor;
    }
    if(mapped.some(({field})=>Number.isFinite(sample[field])))samples.push(sample);
    else missingHours++;
  }
  if(!samples.length)throw Error('CSV INMET sem leituras válidas.');
  samples.sort((a,b)=>a.time.localeCompare(b.time));
  return {key:'inmet:'+id,model:'INMET · '+name+' / '+uf,id,channel:'',samples,missingHours};
}

// Read the directory and one bounded member only. Paths are labels, never disk destinations.
export async function openInmetZip(file){
  const bad=()=>{throw Error('ZIP INMET inválido ou incompatível. Use ZIP simples com CSV sem senha.');};
  async function view(at,length){
    if(at<0||at+length>file.size)bad();
    return new DataView(await file.slice(at,at+length).arrayBuffer());
  }
  const start=Math.max(0,file.size-65557),tail=await view(start,file.size-start);
  let end=tail.byteLength-22;
  while(end>=0&&(tail.getUint32(end,true)!==0x06054b50||end+22+tail.getUint16(end+20,true)!==tail.byteLength))end--;
  if(end<0||tail.getUint32(end+4,true))bad();
  const count=tail.getUint16(end+10,true),size=tail.getUint32(end+12,true),offset=tail.getUint32(end+16,true);
  if(!count||count>4096||count!==tail.getUint16(end+8,true)||size>4194304||offset+size!==start+end)bad();
  const dir=await view(offset,size),entries=[],seen=new Set();
  let at=0;
  for(let j=0;j<count;j++){
    if(at+46>size||dir.getUint32(at,true)!==0x02014b50||dir.getUint16(at+34,true))bad();
    const u=i=>dir.getUint16(at+i,true),v=i=>dir.getUint32(at+i,true);
    const flags=u(8),method=u(10),crc=v(16),packed=v(20),length=v(24),loc=v(42),n=u(28);
    const next=at+46+n+u(30)+u(32);
    if(next>size||n>512||!n)bad();
    const raw=new Uint8Array(dir.buffer,at+46,n);
    const name=new TextDecoder(flags&2048?'utf-8':'windows-1252',{fatal:true}).decode(raw);
    at=next;
    if(!/\.csv$/i.test(name))continue;
    if(/(^[\\/]|[\x00-\x1f:]|(^|[\\/])\.\.([\\/]|$))/.test(name)||seen.has(name.toUpperCase()))bad();
    seen.add(name.toUpperCase());
    entries.push({name,raw,flags,method,crc,packed,length,loc});
  }
  if(at!==size||!entries.length)bad();
  return {name:file.name,entries,async read(index){
    const item=entries[index];
    if(!item)bad();
    const {raw,flags,method,crc,packed,length,loc}=item;
    if(flags&~0x80e||![0,8].includes(method)||!length||length>maxInmetBytes||packed>maxInmetBytes+65536)bad();
    const local=await view(loc,30+raw.length);
    if(local.getUint32(0,true)!==0x04034b50||flags!==local.getUint16(6,true)||method!==local.getUint16(8,true)||
      raw.length!==local.getUint16(26,true)||raw.some((b,i)=>b!==local.getUint8(30+i)))bad();
    if(!(flags&8)&&(crc!==local.getUint32(14,true)||packed!==local.getUint32(18,true)||length!==local.getUint32(22,true)))bad();
    const pos=loc+30+raw.length+local.getUint16(28,true);
    if(pos+packed>offset)bad();
    const stream=file.slice(pos,pos+packed).stream();
    const reader=(method===8?stream.pipeThrough(new DecompressionStream('deflate-raw')):stream).getReader();
    const bytes=new Uint8Array(length);
    let used=0,sum=-1;
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      if(used+value.length>length){await reader.cancel();bad();}
      bytes.set(value,used);used+=value.length;
      for(const b of value){
        sum^=b;
        for(let bit=0;bit<8;bit++)sum=(sum>>>1)^((sum&1)?0xedb88320:0);
      }
    }
    if(used!==length||(~sum>>>0)!==crc)throw Error('CRC ou tamanho incorreto no CSV INMET.');
    return bytes.buffer;
  }};
}
