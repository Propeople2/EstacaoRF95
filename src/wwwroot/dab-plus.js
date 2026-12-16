import {repairColumn} from './rs-column.js';
// ETSI TS 102 563. A superframe is five consecutive 24 ms logical frames.
function crc16(data,poly,seed){
  let value=seed;
  for(const octet of data){
    value^=octet<<8;
    for(let i=0;i<8;i++)value=((value<<1)^((value&32768)?poly:0))&65535;
  }
  return value;
}
const word=(a,i)=>a[i]*256+a[i+1];
function checkedSuperframe(bytes,offset,size,cols){
  const sf=new Uint8Array(bytes.subarray(offset,offset+size));
  let corrected=0;
  for(let col=0;col<cols;col++)corrected+=repairColumn(sf,cols,col,10,'Paridade Reed–Solomon irrecuperável no superquadro DAB+.');
  if(crc16(sf.subarray(2,11),0x782f,0)!==word(sf,0))throw Error('Firecode inválido ou início DAB+ desalinhado.');
  return {sf,corrected};
}
export function unpackPlus(bytes,frameSize,searchStart=false){
  const size=frameSize*5;
  if(!frameSize||frameSize%24||bytes.length<size||bytes.length%frameSize||(!searchStart&&bytes.length%size))
    throw Error('Superquadro DAB+ truncado ou desalinhado.');
  const cols=frameSize/24,units=[];
  let start=0,first=null;
  if(searchStart){
    // Only the five possible ETI phases. After lock every superframe must validate.
    for(;start<size && start+size<=bytes.length;start+=frameSize){
      try{first=checkedSuperframe(bytes,start,size,cols);break;}catch{}
    }
    if(!first)throw Error('Sincronismo DAB+ ausente nas fases iniciais disponíveis.');
  }
  const complete=Math.floor((bytes.length-start)/size),end=start+complete*size;
  let config=null,corrected=0;
  for(let p=start;p<end;p+=size){
    const result=p===start&&first?first:checkedSuperframe(bytes,p,size,cols);
    const sf=result.sf;
    corrected+=result.corrected;
    const flags=sf[2];
    if(flags&0x87)throw Error('Perfil AAC com surround ou bit reservado sem suporte.');
    if((flags&8)&&(!(flags&32)||(flags&16)))throw Error('Estéreo paramétrico requer SBR e núcleo mono.');
    if(config!==null && flags!==config)throw Error('Configuração AAC mudou entre superquadros.');
    config=flags;
    const count=(flags&64?6:4)/(flags&32?2:1),offsets=[Math.ceil((24+12*(count-1))/8)];
    for(let i=0;i<count-1;i++){const k=3+Math.floor(1.5*i);offsets.push((i%2?word(sf,k):word(sf,k)>>4)&4095);}
    offsets.push(cols*110);
    for(let i=0;i<count;i++){
      const a=offsets[i],b=offsets[i+1];
      if(b<=a+2||b>cols*110)throw Error('Limites da unidade AAC inválidos.');
      const au=sf.subarray(a,b-2);
      if((crc16(au,0x1021,65535)^65535)!==word(sf,b-2))throw Error('CRC inválido na unidade AAC.');
      units.push(au);
    }
  }
  return {units,...plusProfile(config),corrected,leading:start/frameSize,trailing:(bytes.length-end)/frameSize};
}
function plusProfile(config){
  const rate=config&64?48000:32000,coreChannels=config&16?2:1,ps=Boolean(config&8);
  const channels=ps?2:coreChannels;
  const sbr=!!(config&32),samplesPerUnit=sbr?1920:960;
  let asc;
  if(sbr){
    const coreIndex=rate===48000?6:8,outputIndex=rate===48000?3:5;
    const fields=[[ps?29:5,5],[coreIndex,4],[coreChannels,4],[outputIndex,4],[2,5],[4,3]];
    let bits='';
    for(const [value,width] of fields)bits+=value.toString(2).padStart(width,'0');
    bits=bits.padEnd(32,'0');
    asc=Uint8Array.from(bits.match(/.{8}/g),byte=>parseInt(byte,2));
  }else asc=Uint8Array.of(0x10|((rate===48000?3:5)>>1),0x80|(channels<<3)|4);
  return {rate,channels,asc,sbr,ps,samplesPerUnit};
}
function decoderConfig(file){
  return {codec:file.ps?'mp4a.40.29':file.sbr?'mp4a.40.5':'mp4a.40.2',sampleRate:file.rate,numberOfChannels:file.channels,description:file.asc};
}
export async function dabBrowserCapabilities(){
  const rows=[];
  for(const clock of [0,64])for(const flags of [0,16,32,48,40]){
    const config=decoderConfig(plusProfile(clock|flags));
    let status='API indisponível';
    if(typeof globalThis.AudioDecoder?.isConfigSupported==='function'){
      try{status=(await AudioDecoder.isConfigSupported(config)).supported?'Configuração aceita':'Configuração recusada';}
      catch{status='Falha na consulta';}
    }
    rows.push({codec:config.codec,rate:config.sampleRate,channels:config.numberOfChannels,status});
  }
  return rows;
}
export async function decodePlus(file){
  if(typeof AudioDecoder==='undefined')throw Error('Decodificador AAC do navegador indisponível.');
  const config=decoderConfig(file);
  if(!(await AudioDecoder.isConfigSupported(config)).supported)throw Error('Perfil AAC sinalizado indisponível neste navegador.');
  const length=file.units.length*file.samplesPerUnit;
  if(length>6000000)throw Error('Trecho DAB+ grande demais. Escolha até 6 milhões de amostras.');
  const left=new Float32Array(length),right=file.channels===2?new Float32Array(length):null;
  let position=0,problem=null;
  const decoder=new AudioDecoder({output(frame){
    try{
      if(frame.sampleRate!==file.rate||frame.numberOfChannels!==file.channels||frame.numberOfFrames!==file.samplesPerUnit||position+frame.numberOfFrames>length)
        throw Error('O codec retornou áudio incompatível com as janelas de áudio sinalizadas.');
      for(const [i,plane] of [left,right].entries())if(plane)
        frame.copyTo(plane.subarray(position,position+frame.numberOfFrames),{planeIndex:i,format:'f32-planar'});
      position+=frame.numberOfFrames;
    }catch(e){problem=e;}finally{frame.close();}
  },error:e=>{problem=e;}});
  try{
    decoder.configure(config);
    for(const [n,unit] of file.units.entries()){
      decoder.decode(new EncodedAudioChunk({type:'key',timestamp:Math.round(n*file.samplesPerUnit*1e6/file.rate),data:unit}));
      if(decoder.decodeQueueSize>24)await new Promise(resolve=>setTimeout(resolve,0));
      if(problem)throw problem;
    }
    await decoder.flush();
    if(problem)throw problem;
    if(position!==length)throw Error('O codec não produziu a duração DAB+ esperada.');
    return {audio:left,right,sampleRate:file.rate};
  }finally{if(decoder.state!=='closed')decoder.close();}
}
