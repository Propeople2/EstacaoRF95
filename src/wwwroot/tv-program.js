import {mpegTableCrc} from './transport-stream.js';
import {captionTracks} from './tv-captions.js';

const packetSize=188;
const set16=(bytes,index,value)=>{bytes[index]=value>>>8;bytes[index+1]=value&255;};
const usablePid=value=>Number.isInteger(value)&&value>=32&&value<8191;

function clearProgram(result,program){
  return result?.patComplete&&!result.patChanged&&!result.resync&&program&&!program.conditional&&
    program.version!==null&&!result.pmtChanged?.includes(program.id);
}

export function tvAudioTracks(result,program){
  if(!clearProgram(result,program))return [];
  return program.streams.filter(stream=>(stream.type===15||stream.type===17)&&
    result.pids.some(row=>row.pid===stream.pid&&row.payload>0&&!row.scrambled));
}

export function tvProgramFormat(result,program=result?.programs[0],audioPid=null,captionPid=null){
  if(!clearProgram(result,program))return null;
  const hasPayload=stream=>result.pids.some(row=>row.pid===stream.pid&&row.payload>0);
  const video=program.streams.find(stream=>stream.type===27&&hasPayload(stream));
  if(!video)return null;
  const audioStreams=program.streams.filter(stream=>stream.type===15||stream.type===17);
  const available=tvAudioTracks(result,program);
  const audio=audioPid===null?available[0]:available.find(track=>track.pid===audioPid);
  if(audioPid!==null&&!audio)return null;
  const caption=captionPid===null?null:captionTracks(result,program).find(track=>track.pid===captionPid&&track.type===6);
  if(captionPid!==null&&!caption)return null;
  if(!caption&&result.programs.length===1&&result.layout===188&&
    (audioStreams.length===0||audioStreams.length===1&&audio)){
    return result.scrambled?null:{hasAudio:Boolean(audio)};
  }
  const streams=[video,...(audio?[audio]:[]),...(caption?[caption]:[])];
  if(![192,204,188].includes(result.layout)||
    ![program.pmtPid,program.pcrPid,...streams.map(stream=>stream.pid)].every(usablePid)||
    result.pids.some(row=>row.scrambled&&[program.pmtPid,program.pcrPid,...streams.map(stream=>stream.pid)].includes(row.pid)))
    return null;
  return {hasAudio:Boolean(audio),isolate:{program:program.id,pmtPid:program.pmtPid,pcrPid:program.pcrPid,
    streams:streams.map(({pid,type})=>({pid,type}))}};
}

function serviceTables(result,selection){
  const pat=new Uint8Array(16),pmt=new Uint8Array(16+selection.streams.length*5);
  pat.set([0,0xb0,13]);set16(pat,3,result.transportId);pat[5]=0xc1;
  set16(pat,8,selection.program);set16(pat,10,0xe000|selection.pmtPid);
  pmt.set([2,0xb0,pmt.length-3]);set16(pmt,3,selection.program);pmt[5]=0xc1;
  set16(pmt,8,0xe000|selection.pcrPid);set16(pmt,10,0xf000);
  selection.streams.forEach(({pid,type},index)=>{
    const start=12+5*index;
    pmt[start]=type;set16(pmt,start+1,0xe000|pid);set16(pmt,start+3,0xf000);
  });
  for(const table of [pat,pmt]){
    const crc=mpegTableCrc(table.subarray(0,-4));
    new DataView(table.buffer).setUint32(table.length-4,crc);
  }
  return [pat,pmt];
}

export function isolateTvProgram(bytes,result,selection){
  const [pat,pmt]=serviceTables(result,selection),parts=[];
  const streamPids=new Set(selection.streams.map(stream=>stream.pid));
  const programPids=new Set([selection.pmtPid,selection.pcrPid,...streamPids]);
  let current=new Uint8Array(packetSize*2048),used=0,continuity=0,seen=0,withVideo=0;
  const videoPid=selection.streams.find(stream=>stream.type===27).pid;
  function space(){
    if(used<current.length)return;
    parts.push(current);
    current=new Uint8Array(current.length);used=0;
  }
  function writeTable(pid,section){
    space();
    const packet=current.subarray(used,used+packetSize);used+=packetSize;
    packet.fill(255);
    packet.set([0x47,0x40|(pid>>>8),pid&255,0x10|continuity,0]);
    packet.set(section,5);
  }
  const tables=()=>{
    writeTable(0,pat);writeTable(selection.pmtPid,pmt);
    continuity=(continuity+1)&15;
  };
  tables();
  for(let offset=result.firstSync;offset+packetSize<=bytes.length;offset+=result.layout){
    if(bytes[offset]!==0x47)throw new Error('A estrutura do multiplex mudou antes da seleção do programa.');
    const pid=((bytes[offset+1]&31)<<8)|bytes[offset+2],control=bytes[offset+3];
    if(programPids.has(pid)&&(control&0xc0))throw new Error('Programa com indicação de acesso condicional.');
    if((bytes[offset+1]&0x80)||pid===selection.pmtPid)continue;
    const elementary=streamPids.has(pid),af=(control>>4)&3,length=af&2?bytes[offset+4]:0;
    if(!elementary&&(pid!==selection.pcrPid||!(af&2)||length<7||length>183||!(bytes[offset+5]&0x10)))continue;
    if(seen&&seen%1024===0)tables();
    space();
    const packet=current.subarray(used,used+packetSize);
    if(elementary){
      packet.set(bytes.subarray(offset,offset+packetSize));
      if(pid===videoPid)withVideo++;
    }else{
      packet.fill(255);
      packet.set(bytes.subarray(offset,offset+5+length));
      packet[3]=0x20;packet[4]=183;
    }
    used+=packetSize;
    seen++;
  }
  if(!withVideo)throw new Error('A gravação não contém pacotes de vídeo do programa escolhido.');
  if(used)parts.push(current.subarray(0,used));
  return new Blob(parts,{type:'video/mp2t'});
}
