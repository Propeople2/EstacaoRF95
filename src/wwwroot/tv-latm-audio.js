import {pcm16,wavHeader} from './signal.js';
import {tvAudioTracks} from './tv-program.js';

const rates=[96000,88200,64000,48000,44100,32000,24000,22050,16000,12000,11025,8000,7350];
const previewBytes=16*1024*1024;
const previewFrames=300;

export function tvLatmTrack(result,program,pid=null){
  return tvAudioTracks(result,program).find(stream=>stream.type===17&&(pid===null||stream.pid===pid))??null;
}

function elementaryAudio(bytes,{layout,firstSync},pid){
  const parts=[];
  // An offline capture can start inside a PES. LOAS can recover a complete
  // self-configuring frame independently of that missing PES header.
  let total=0,last=-1,remaining=Infinity,previous;
  for(let pos=firstSync;pos+188<=bytes.length;pos+=layout){
    if(bytes[pos]!==0x47)break;
    if((((bytes[pos+1]&31)<<8)|bytes[pos+2])!==pid)continue;
    const control=bytes[pos+3],startPacket=Boolean(bytes[pos+1]&64);
    if(control&0xc0)throw new Error('Áudio com indicação de acesso condicional.');
    if((bytes[pos+1]&128)||((control&32)&&bytes[pos+4]&&bytes[pos+5]&128))break;
    if(!(control&16))continue;
    const end=pos+188,sequence=control&15;
    let start=pos+4+(control&32?bytes[pos+4]+1:0);
    if(start>=end)break;
    if(sequence===last&&previous.every((byte,index)=>byte===bytes[pos+index]))continue;
    if(last!==-1&&sequence!==((last+1)&15))break;
    last=sequence;previous=bytes.subarray(pos,end);
    if(startPacket){
      if((remaining>0&&remaining!==Infinity)||end-start<9||bytes[start]||bytes[start+1]||bytes[start+2]!==1)break;
      const pesLength=(bytes[start+4]<<8)|bytes[start+5];
      const headerLength=bytes[start+8];
      remaining=pesLength-3-headerLength;
      if(pesLength&&remaining<0)break;
      if(!pesLength)remaining=Infinity;
      start+=9+headerLength;
      if(start>end)break;
    }
    const length=Math.min(remaining,end-start);
    if(length<=0)continue;
    const part=bytes.subarray(start,start+length);
    remaining-=length;
    parts.push(part);total+=length;
    if(parts.length>=4096)break;
  }
  const audio=new Uint8Array(total);
  let offset=0;
  for(const part of parts){audio.set(part,offset);offset+=part.length;}
  return audio;
}

function audioMuxElement(body,previous){
  let bit=0,config=previous,otherDataBits=0;
  function read(size){
    if(bit+size>body.length*8)throw new Error('Quadro LATM incompleto.');
    let value=0;
    while(size--){value=value*2+((body[bit>>3]>>(7-(bit&7)))&1);bit++;}
    return value;
  }
  if(!read(1)){
    if(read(1)||!read(1)||read(6)||read(4)||read(3))throw new Error('Multiplex LATM fora do perfil de prévia.');
    const start=bit,object=read(5),rate=rates[read(4)],channels=read(4);
    const he=object===5,sampleRate=he?rates[read(4)]:rate;
    if((he?read(5)!==2:object!==2)||!rate||!sampleRate||![1,2].includes(channels)||read(3))
      throw new Error('Configuração AAC LATM fora do perfil LC ou HE-AAC de 1–2 canais.');
    const ascSize=bit-start,description=new Uint8Array(Math.ceil(ascSize/8));
    for(let i=0;i<ascSize;i++){
      const position=start+i;
      description[i>>3]|=((body[position>>3]>>(7-(position&7)))&1)<<(7-(i&7));
    }
    if(read(3))throw new Error('Comprimento LATM fora do perfil de prévia.');
    read(8);
    if(read(1)){
      let more;
      do{
        more=read(1);otherDataBits=otherDataBits*256+read(8);
        if(otherDataBits>body.length*8)throw new Error('Dados auxiliares LATM incompletos.');
      }while(more);
    }
    if(read(1))read(8);
    config={codec:'mp4a.40.'+object,description,sampleRate,numberOfChannels:channels,
      durationUs:1024e6/rate,otherDataBits};
  }
  if(!config)return null;
  let size=0,byte;
  do{byte=read(8);size+=byte;}while(byte===255);
  if(!size||bit+8*size+config.otherDataBits>body.length*8)throw new Error('Unidade AAC LATM incompleta.');
  return {config,unit:Uint8Array.from({length:size},()=>read(8))};
}

export async function decodeTvLatm(file,result,track,signal){
  if(!globalThis.AudioDecoder||!globalThis.EncodedAudioChunk)
    throw new Error('O navegador deste pacote não oferece o decodificador AAC local.');
  signal.throwIfAborted();
  const bytes=new Uint8Array(await file.slice(0,previewBytes).arrayBuffer());
  const elementary=elementaryAudio(bytes,result,track.pid),units=[];
  let config,started=false;
  for(let i=0;i+3<=elementary.length&&units.length<previewFrames;){
    if(elementary[i]!==0x56||(elementary[i+1]&224)!==224){
      if(started)break;
      i++;continue;
    }
    const length=((elementary[i+1]&31)<<8)|elementary[i+2],end=i+3+length;
    if(!length||end>elementary.length){
      if(started)break;
      i++;continue;
    }
    let frame;
    try{frame=audioMuxElement(elementary.subarray(i+3,end),config);}
    catch(error){
      if(started)throw error;
      i++;continue;
    }
    if(!frame){i++;continue;}
    i=end;
    if(config&&String(config.description)!==String(frame.config.description))break;
    config=frame.config;started=true;
    units.push(frame.unit);
  }
  if(!units.length)throw new Error('Nenhuma unidade AAC LATM completa com configuração no trecho inicial.');
  const {durationUs,otherDataBits,...codec}=config;
  if(!(await AudioDecoder.isConfigSupported(codec)).supported)
    throw new Error('O decodificador local não oferece o perfil AAC LATM deste serviço.');
  signal.throwIfAborted();
  const parts=[];
  let rate=0,channels=0,frames=0,problem;
  const decoder=new AudioDecoder({error:error=>{problem=error;},output:data=>{
    try{
      rate||=data.sampleRate;channels||=data.numberOfChannels;
      if(channels!==data.numberOfChannels||rate!==data.sampleRate)throw new Error('Formato PCM mudou durante a prévia.');
      const pcm=new DataView(new ArrayBuffer(data.numberOfFrames*channels*2));
      const plane=new Float32Array(data.numberOfFrames);
      for(let channel=0;channel<channels;channel++){
        data.copyTo(plane,{planeIndex:channel,format:'f32-planar'});
        for(let frame=0;frame<plane.length;frame++)pcm.setInt16(2*(frame*channels+channel),pcm16(plane[frame]),true);
      }
      parts.push(pcm.buffer);frames+=data.numberOfFrames;
    }catch(error){problem=error;}finally{data.close();}
  }});
  const cancel=()=>{if(decoder.state!=='closed')decoder.close();};
  signal.addEventListener('abort',cancel,{once:true});
  try{
    decoder.configure(codec);
    units.forEach((data,index)=>decoder.decode(new EncodedAudioChunk({
      type:'key',timestamp:Math.round(index*durationUs),data
    })));
    await decoder.flush();
    if(problem||!frames)throw problem??new Error('Nenhuma amostra de áudio foi decodificada.');
    return {wav:new Blob([wavHeader(rate,channels,frames),...parts],{type:'audio/wav'}),
      seconds:frames/rate,rate,channels,profile:codec.codec.endsWith('.5')?'HE-AAC':'AAC-LC'};
  }catch(error){
    signal.throwIfAborted();
    throw new Error('Falha ao decodificar AAC LATM · '+(problem??error).message);
  }finally{
    signal.removeEventListener('abort',cancel);
    cancel();
  }
}
