const algorithm={name:'ECDSA',namedCurve:'P-256'},signatureAlgorithm={name:'ECDSA',hash:'SHA-256'};
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const magic=encoder.encode('RF95IQ01'),limit=4*1024*1024;
export const maxPackage=limit+4096+12+64;
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
export async function stationIdentity(recoverable=false){
  const pair=await crypto.subtle.generateKey(algorithm,recoverable,['sign','verify']);
  const raw=new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey));
  const id=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)));
  return {pair,raw,id};
}
export async function trustStation(raw){
  if(raw.length!==65||raw[0]!==4)throw Error('Chave pública P-256 incompatível.');
  const key=await crypto.subtle.importKey('raw',raw,algorithm,false,['verify']);
  return {key,id:hex(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)))};
}
function validate(m,bytes){
  if(!Number.isSafeInteger(m.rate)||m.rate<=0||m.rate>20000000||
    !Number.isSafeInteger(m.hz)||m.hz<1000000||m.hz>6000000000||
    !Number.isSafeInteger(m.firstSample)||m.firstSample<0||!Number.isSafeInteger(m.firstSample+bytes/2)||
    m.count!==bytes/2||bytes%2||bytes<2||bytes>limit||m.format!=='ci8'||
    typeof m.source!=='string'||!m.source.trim()||m.source.length>250||
    typeof m.utc!=='string'||!Number.isFinite(Date.parse(m.utc))||new Date(m.utc).toISOString()!==m.utc)
    throw Error('Metadados ou comprimento do I/Q incompatíveis.');
}
export async function sealCapture(identity,c){
  if(!(c.iq instanceof Int8Array))throw Error('Escolha uma captura CI8.');
  const m={signer:identity.id,format:'ci8',rate:c.rate,hz:Math.round(c.frequency*1e6),firstSample:c.firstSample??0,
    count:c.iq.length/2,source:c.source,utc:c.time};
  validate(m,c.iq.byteLength);
  const header=encoder.encode(JSON.stringify(m)),payload=new Uint8Array(12+header.length+c.iq.length);
  payload.set(magic);new DataView(payload.buffer).setUint32(8,header.length);
  payload.set(header,12);payload.set(new Uint8Array(c.iq.buffer,c.iq.byteOffset,c.iq.byteLength),12+header.length);
  const signature=await crypto.subtle.sign(signatureAlgorithm,identity.pair.privateKey,payload);
  return new Blob([payload,signature]);
}
export async function readCapture(trust,bytes){
  if(!trust)throw Error('Escolha antes a chave pública da estação de origem.');
  if(bytes.length<79||bytes.length>maxPackage||!magic.every((v,i)=>v===bytes[i]))throw Error('Pacote RF95 inválido ou truncado.');
  const payload=bytes.subarray(0,-64),signature=bytes.subarray(-64);
  if(!await crypto.subtle.verify(signatureAlgorithm,trust.key,signature,payload))throw Error('Assinatura inválida para a chave escolhida.');
  const n=new DataView(bytes.buffer,bytes.byteOffset).getUint32(8);
  if(n<2||n>4096||12+n>=payload.length)throw Error('Cabeçalho inválido.');
  const m=JSON.parse(decoder.decode(bytes.subarray(12,12+n)));
  if(m?.signer!==trust.id)throw Error('Identificador da estação incompatível.');
  const raw=payload.subarray(12+n);validate(m,raw.length);
  return {meta:m,iq:new Int8Array(raw.buffer,raw.byteOffset,raw.length)};
}

export async function collectStationCaptures(files,keys){
  if(!keys.size)throw Error('Cadastre as origens autorizadas antes de abrir o lote.');
  if(!files.length||files.length>64||files.reduce((n,f)=>n+f.size,0)>32*1024*1024)
    throw Error('Escolha até 64 pacotes com no máximo 32 MiB no total.');
  const items=[],seen=new Set();
  for(const file of files){
    if(file.size<79||file.size>maxPackage)throw Error('Tamanho de pacote inválido em '+file.name);
    const bytes=new Uint8Array(await file.arrayBuffer());
    const n=new DataView(bytes.buffer).getUint32(8);
    if(n<2||n>4096||12+n>=bytes.length-64)throw Error('Cabeçalho de pacote inválido em '+file.name);
    const signer=JSON.parse(decoder.decode(bytes.subarray(12,12+n))).signer;
    const trust=keys.get(signer);
    if(!trust)throw Error('Origem não cadastrada em '+file.name);
    const {meta,iq}=await readCapture(trust,bytes);
    const id=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes.subarray(0,-64))));
    if(seen.has(id))continue;
    seen.add(id);items.push({id,meta,iq});
  }
  return items.sort((a,b)=>a.meta.utc.localeCompare(b.meta.utc)||a.id.localeCompare(b.id));
}

const backupMagic=encoder.encode('RF95KEY1');
const channelMagic=encoder.encode('RF95CH01'), envelopeMagic=encoder.encode('RF95ENC1');
export const folderOverhead=envelopeMagic.length+12+16;
export function newFolderSecret(){
  return new Blob([channelMagic,crypto.getRandomValues(new Uint8Array(32))]);
}
export async function openFolderSecret(file){
  if(file.size!==40)throw Error('Chave de transporte RF95 inválida.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  try{
    if(!channelMagic.every((b,i)=>bytes[i]===b))throw Error('Chave de transporte RF95 inválida.');
    const id=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).slice(0,16);
    const key=await crypto.subtle.importKey('raw',bytes.subarray(8),'AES-GCM',false,['encrypt','decrypt']);
    return {key,id};
  }finally{bytes.fill(0);}
}
export async function protectFolderPacket(channel,packet){
  if(packet.size>maxPackage)throw Error('Pacote acima do limite do canal.');
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:envelopeMagic},channel.key,await packet.arrayBuffer());
  return new Blob([envelopeMagic,iv,cipher]);
}
export async function openFolderPacket(channel,file){
  if(file.size<=folderOverhead||file.size>maxPackage+folderOverhead)throw Error('Tamanho do envelope inválido.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(!envelopeMagic.every((b,i)=>bytes[i]===b))throw Error('Envelope RF95 inválido.');
  try{
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(8,20),additionalData:envelopeMagic},channel.key,bytes.subarray(20));
    return new File([plain],file.name);
  }catch{throw Error('Falha na autenticação do envelope. Confira a chave e a integridade do arquivo.');}
}
async function backupKey(password,salt){
  if(typeof password!=='string'||password.length<12)throw Error('Use uma senha de pelo menos 12 caracteres.');
  const secret=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},secret,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
export async function saveIdentity(identity,password){
  const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
  const key=await backupKey(password,salt);
  const pkcs=new Uint8Array(await crypto.subtle.exportKey('pkcs8',identity.pair.privateKey));
  try{
    const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:identity.raw},key,pkcs);
    return new Blob([backupMagic,salt,iv,identity.raw,cipher]);
  }finally{pkcs.fill(0);}
}
export async function restoreIdentity(bytes,password){
  if(bytes.length<150||bytes.length>2048||!backupMagic.every((b,i)=>bytes[i]===b))throw Error('Arquivo de identidade RF95 inválido.');
  const raw=bytes.slice(36,101),key=await backupKey(password,bytes.subarray(8,24));
  let plain;
  try{
    plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(24,36),additionalData:raw},key,bytes.subarray(101)));
    const privateKey=await crypto.subtle.importKey('pkcs8',plain,algorithm,true,['sign']);
    const {key:publicKey,id}=await trustStation(raw);
    const signature=await crypto.subtle.sign(signatureAlgorithm,privateKey,raw);
    if(!await crypto.subtle.verify(signatureAlgorithm,publicKey,signature,raw))throw Error();
    return {pair:{privateKey,publicKey},raw,id};
  }catch{throw Error('Senha incorreta ou arquivo de identidade danificado.');}
  finally{plain?.fill(0);}
}
