// Inspect unprotected H.264 in transport order. Keep NAL bytes unchanged.
function elementary(bytes,result,pid){
  const out=new Uint8Array(bytes.length);
  let pos=0,last=-1,active=false,remaining=0,skip=0;
  for(let p=result.firstSync;p+188<=bytes.length;p+=result.layout){
    if(bytes[p]!==71)return null;
    if((((bytes[p+1]&31)<<8)|bytes[p+2])!==pid)continue;
    const control=bytes[p+3];
    if((control&192)||(bytes[p+1]&128))return null;
    if(!(control&16))continue;
    const cc=control&15;
    if(cc===last)continue;
    if(last>=0&&cc!==((last+1)&15))return null;
    last=cc;
    const end=p+188;
    let start=p+4+((control&32)?1+bytes[p+4]:0);
    if(start>=end)return null;
    if(bytes[p+1]&64){
      if(skip>0||remaining>0&&remaining!==Infinity||start+9>end||bytes[start]||bytes[start+1]||bytes[start+2]!==1||
         (bytes[start+3]&240)!==224)return null;
      const size=bytes[start+4]*256+bytes[start+5];
      skip=9+bytes[start+8];remaining=size?size+6-skip:Infinity;
      if(remaining<0)return null;
      active=true;
    }
    if(!active)continue;
    const advance=Math.min(end-start,skip);
    start+=advance;skip-=advance;
    const count=Math.min(end-start,remaining);
    out.set(bytes.subarray(start,start+count),pos);
    pos+=count;remaining-=count;
  }
  return out.subarray(0,pos);
}
function* nalUnits(data){
  let start=-1,zeros=0;
  for(let i=0;i<data.length;i++){
    if(data[i]===0){zeros++;continue;}
    if(data[i]===1&&zeros>=2){
      if(start>=0&&start<i-zeros)yield data.subarray(start,i-zeros);
      start=i+1;
    }
    zeros=0;
  }
  if(start>=0&&start<data.length)yield data.subarray(start);
}
function sliceKind(nal){
  let at=8;
  const bit=()=>{if(at>=nal.length*8)throw Error();const x=at++;return (nal[x>>3]>>(7-(x&7)))&1;};
  const ue=()=>{let n=0,v=1;while(!bit())if(++n>22)throw Error();while(n-->0)v=2*v+bit();return v-1;};
  try{return [ue(),ue()];}catch{return [];}
}
export function inspectAvc137(bytes,result,service){
  if(!service||service.conditional||service.version===null||!result.patComplete||result.patChanged||
    result.pmtChanged?.includes(service.id)||result.resync||![188,192,204].includes(result.layout))return null;
  const stream=service.streams.find(s=>s.type===27&&result.pids.some(p=>p.pid===s.pid&&p.payload>0));
  if(!stream||stream.scrambledPackets||stream.conditional)return null;
  const data=elementary(bytes,result,stream.pid);
  if(!data)return null;
  let sps,pps,unit=[],started=false,intra=false,idr=false,hasSlice=false;
  for(const nal of nalUnits(data)){
    const type=nal[0]&31;
    if(type===9){
      if(started&&intra&&sps&&pps&&hasSlice)return {sps,pps,unit,idr,pid:stream.pid};
      unit=[];idr=false;started=true;intra=true;hasSlice=false;
    }
    if(type===7){sps=nal;pps=null;}
    if(type===8)pps=nal;
    if(type===1||type===5){
      const [first,kind]=sliceKind(nal);
      if((!hasSlice&&first!==0)||!(kind===2||kind===7))intra=false;
      hasSlice=true;idr||=type===5;
    }
    if(started&&type!==7&&type!==8)unit.push(nal);
  }
  return {pid:stream.pid,headers:!!(sps&&pps),idr};
}

export function findIntra137(bytes,result){
  const shots=[];
  if(result.corrupt||result.continuity)return shots;
  bytes=bytes.subarray(0,12*1024*1024);
  for(const service of result.programs.filter(s=>!s.conditional&&s.streams.some(t=>t.type===27)).slice(0,8)){
    const x=inspectAvc137(bytes,result,service);
    if(!x?.unit||x.sps.length<4)continue;
    const parts=[x.unit[0],x.sps,x.pps,...x.unit.slice(1)];
    const length=parts.reduce((n,p)=>n+4+p.length,0);
    if(length>2*1024*1024)continue;
    const data=new Uint8Array(length);
    let pos=0;
    for(const part of parts){
      data[pos+3]=1;data.set(part,pos+4);pos+=4+part.length;
    }
    const codec='avc1.'+Array.from(x.sps.subarray(1,4),v=>v.toString(16).padStart(2,'0')).join('');
    shots.push({id:service.id,pid:x.pid,data,codec});
  }
  return shots;
}

export async function drawIntra137(shot,canvas,signal){
  signal.throwIfAborted();
  let failure=null,drawn=false;
  const decoder=new VideoDecoder({
    output(frame){
      try{
        if(signal.aborted||drawn)return;
        if(!frame.displayWidth||!frame.displayHeight||frame.displayWidth*frame.displayHeight>16777216)throw Error('Size');
        canvas.width=frame.displayWidth;canvas.height=frame.displayHeight;
        canvas.getContext('2d').drawImage(frame,0,0,canvas.width,canvas.height);
        drawn=true;
      }catch(e){failure=e;}finally{frame.close();}
    },error(e){failure=e;}
  });
  const close=()=>{if(decoder.state!=='closed')decoder.close();};
  signal.addEventListener('abort',close,{once:true});
  try{
    decoder.configure({codec:shot.codec,hardwareAcceleration:'prefer-software'});
    decoder.decode(new EncodedVideoChunk({timestamp:0,type:'key',data:shot.data}));
    await decoder.flush();
    signal.throwIfAborted();
    if(failure||!drawn)throw failure??Error('No frame');
  }finally{signal.removeEventListener('abort',close);close();}
}
