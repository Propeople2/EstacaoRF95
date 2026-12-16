import {mapping} from './dab-eti.js';
import {packetDirectory} from './dab-packet-fic.js';
import {uepDescriptor,uepPlan} from './dab-uep.js';
import {fftTable,fftButterflies} from './fft-kernel.js';
import {readFib} from './dab-fib.js';
import {dabTiiFrame,summarizeDabTii} from './dab-tii.js';

const frame=196608,period=2552,useful=2048,guard=504,nullLength=2656;
const cifCycle=250*20;
export const dabMode1FrameSamples=frame;
export const dabMode1PayloadSamples=76*period;
export const maxDabIq=frame*2*32;
const bins=[];
for(let j=0,k=0;j<2048;j++){
  k=(13*k+511)%2048;
  if(k>=256&&k<=1792&&k!==1024)bins.push(k-1024);
}
const parity=n=>{let p=0;while(n){n&=n-1;p^=1;}return p;};
const words=Array.from({length:128},(_,v)=>[109,79,83,109].map(g=>parity(v&g)?-1:1));
const prbs=new Uint8Array(24*1152);
for(let n=0,reg=511;n<prbs.length;n++){
  prbs[n]=((reg>>8)^(reg>>4))&1;reg=((reg<<1)|prbs[n])&511;
}
// ETSI EN 300 401, equal error protection. Each row gives capacity units per
// rate increment, the first puncturing region in 128-bit blocks and the two
// 32-bit puncturing vectors, in transmission order.
const eepA=[
  [12,n=>6*n-3,0xffffffff,0xfffffffe],
  [8,n=>2*n-3,0xeeeceeec,0xeeececec],
  [6,n=>6*n-3,0xcccccccc,0xccccccc8],
  [4,n=>4*n-3,0xc8c8c888,0xc888c888]
];
const eepB=[
  [27,n=>24*n-3,0xeccceccc,0xeccccccc],
  [21,n=>24*n-3,0xccc8ccc8,0xccc8c8c8],
  [18,n=>24*n-3,0xc8c8c8c8,0xc8c8c888],
  [15,n=>24*n-3,0xc888c888,0xc8888888]
];
function protectionPlan(service){
  if(service.tableIndex!=null)return uepPlan(service.tableIndex);
  const table=service?.option===0?eepA:service?.option===1?eepB:null;
  const descriptor=table?.[service?.level-1];
  if(!descriptor||!service.sizeCU||service.sizeCU%descriptor[0])throw Error('Configuração de proteção EEP incompatível com o tamanho do subcanal.');
  const multiple=service.sizeCU/descriptor[0],bitrate=multiple*(service.option===0?8:32);
  const special=bitrate===8&&service.option===0&&service.level===2;
  const firstBits=(special?5:descriptor[1](multiple))*32;
  return {bitrate,firstBits,firstMask:special?0xeeececec:descriptor[2],lastMask:special?0xecececec:descriptor[3]};
}
function fec(bits,length=768,plan=null){
  let cost=new Float64Array(64),next=new Float64Array(64);
  cost.fill(-1e20);cost[0]=0;
  const path=new Uint8Array((length+6)*64),metrics=new Float64Array(16);
  for(let n=0,p=0;n<length+6;n++){
    const soft=[0,0,0,0];
    const mask=plan?.masksByBlock?plan.masksByBlock[n>>5]:
      plan?(n<plan.firstBits?plan.firstMask:plan.lastMask):0;
    for(let j=0;j<4;j++){
      const keep=n>=length?j<2:plan?((mask>>>(31-(n%8)*4-j))&1):
        n<672?j<3:j<3&&!(n%8===7&&j===2);
      if(keep)soft[j]=bits[p++];
    }
    for(let i=0;i<16;i++)metrics[i]=soft.reduce((a,b,j)=>a+((i>>j)&1?-b:b),0);
    for(let s=0;s<64;s++){
      const a=s>>1,b=a+32;
      const left=cost[a]+metrics[indices[s]],right=cost[b]+metrics[indices[s+64]];
      path[n*64+s]=left>=right?a:b;next[s]=Math.max(left,right);
    }
    [cost,next]=[next,cost];
  }
  const data=new Uint8Array(length/8);
  for(let s=0,n=length+5;n>=0;n--){if(n<length)data[n>>3]|=((s&1)^prbs[n])<<(7-(n&7));s=path[64*n+s];}
  return data;
}
const indices=words.map(w=>w.reduce((a,b,j)=>a|((b<0?1:0)<<j),0));
function nullPosition(bytes){
  // Fold successive frames to keep isolated payload fades out of the timing estimate.
  const folded=new Float64Array(frame),count=Math.min(6,Math.floor(bytes.length/(2*frame)));
  for(let i=0;i<count*frame;i++){
    const x=bytes[2*i]-127.5,y=bytes[2*i+1]-127.5;folded[i%frame]+=x*x+y*y;
  }
  const total=folded.reduce((a,b)=>a+b,0);
  let sum=folded.subarray(0,nullLength).reduce((a,b)=>a+b,0),low=sum,pos=0;
  for(let i=1;i<frame;i++){
    sum+=folded[(i+nullLength-1)%frame]-folded[i-1];
    if(sum<low){low=sum;pos=i;}
  }
  if(!total||low/nullLength>.5*total/frame)throw Error('Intervalo nulo DAB não encontrado.');
  return pos;
}
function fractionalOffset(bytes,start){
  let re=0,im=0;
  for(let j=0;j<4;j++)for(let i=64;i<guard-64;i++){
    const a=2*(start+j*period+i),b=a+2*useful;
    const x=bytes[a]-127.5,y=bytes[a+1]-127.5,u=bytes[b]-127.5,v=bytes[b+1]-127.5;
    re+=x*u+y*v;im+=x*v-y*u;
  }
  return Math.atan2(im,re)/useful;
}
function symbolSpectrum(bytes,start,omega,reference=start){
  const plan=fftTable(useful),x=new Float64Array(useful),y=new Float64Array(useful);
  for(let i=0;i<useful;i++){
    const p=2*(start+i),a=bytes[p]-127.5,b=bytes[p+1]-127.5;
    const phase=omega*(start-reference+i),c=Math.cos(phase),s=Math.sin(phase),k=plan.reverse[i];
    x[k]=a*c+b*s;y[k]=b*c-a*s;
  }
  fftButterflies(x,y,plan);
  return [x,y];
}
function spectra(bytes,start,count=4){
  const omega=fractionalOffset(bytes,start);
  return Array.from({length:count},(_,i)=>symbolSpectrum(bytes,start+i*period+guard-64,omega,start));
}
function readFrame(rows,shift){
  const bits=new Float64Array(9216);
  for(let j=1;j<=3;j++)for(let i=0;i<1536;i++){
    const k=(2048+bins[i]+shift)%2048;
    const [x,y]=rows[j],[u,v]=rows[j-1],at=(j-1)*3072+i;
    bits[at]=x[k]*u[k]+y[k]*v[k];
    bits[at+1536]=y[k]*u[k]-x[k]*v[k];
  }
  const bytes=new Uint8Array(384);
  for(let i=0;i<4;i++)bytes.set(fec(bits.subarray(i*2304,(i+1)*2304)),96*i);
  return bytes;
}
export function inspectDabIq(bytes,alignment=null){
  if(bytes.length%2||bytes.length<4*frame||bytes.length>maxDabIq)throw Error('Use I/Q U8 intercalado a 2,048 MS/s com pelo menos dois quadros completos.');
  let offset=0;
  while(!alignment&&offset+4*frame<=bytes.length){
    let centered=0;
    for(let p=offset;p<offset+2*frame;p+=128)centered+=bytes[p];
    if(Math.abs(centered/(frame/64)-127.5)<32)break;
    offset+=2*frame;
  }
  const timing=alignment?.first??(offset/2+nullPosition(bytes.subarray(offset))+nullLength),blocks=[];
  let first=timing,shift=alignment?.shift??null;
  for(let start=timing;start+4*period<=bytes.length/2;start+=frame){
    const rows=spectra(bytes,start);
    for(const candidate of shift===null?[0,-1,1,-2,2,-3,3,-4,4]:[shift]){
      const bytes=readFrame(rows,candidate),fib=readFib(bytes);
      if(shift===null&&fib.blocks-fib.invalidCrc<2)continue;
      if(!blocks.length)first=start;
      blocks.push(bytes);shift=candidate;break;
    }
    if(shift===null&&start>=timing+frame)break;
  }
  if(!blocks.length)throw Error('FIC sem sincronismo confirmado por CRC.');
  const data=new Uint8Array(blocks.length*384);blocks.forEach((b,i)=>data.set(b,i*384));
  const info=readFib(data),services=new Map(),channels=new Map(),directory=packetDirectory();
  let firstAnchor=null,lastAnchor=null,anchors=0;
  for(let p=0;p<data.length;p+=32){
    const fib=data.subarray(p,p+32);if(readFib(fib).invalidCrc)continue;
    mapping(fib,services);
    directory.add(fib);
    for(let j=0;j<30&&fib[j]!==255;){
      const h=fib[j++],end=j+(h&31);
      if(end>30||j===end)break;
      if(h>>>5===0&&fib[j]===0&&end-j>=5){
        // Mode I carries four CIFs, with three FIBs associated with each.
        const high=fib[j+3]&31,low=fib[j+4];
        if(high<20&&low<250){
          const fibIndex=p/32,frameIndex=Math.floor(fibIndex/12);
          const phase=Math.floor((fibIndex%12)/3);
          const anchor={ensemble:(fib[j+1]<<8)|fib[j+2],frameIndex,
            count:(250*high+low-phase+cifCycle)%cifCycle};
          if(lastAnchor){
            if(anchor.ensemble!==lastAnchor.ensemble)throw Error('A identificação do ensemble DAB mudou no trecho.');
            const expected=(lastAnchor.count+4*(frameIndex-lastAnchor.frameIndex))%cifCycle;
            if(anchor.count!==expected)throw Error('Descontinuidade no contador CIF do trecho DAB.');
          }
          firstAnchor??=anchor;lastAnchor=anchor;anchors++;
        }
      }
      if(h>>>5===0&&fib[j]===1){
        for(let k=j+1;k+2<end;){
          const id=fib[k]>>2,startCU=((fib[k]&3)<<8)|fib[k+1],v=fib[k+2];
          let desc;
          if(v&128){
            if(k+3>=end)break;
            desc={startCU,sizeCU:((v&3)<<8)|fib[k+3],option:(v>>4)&7,level:1+((v>>2)&3)};
            k+=4;
          }else{
            k+=3;
            if(v&64)continue;
            desc={startCU,...uepDescriptor(v&63)};
          }
          if(!desc.sizeCU||startCU+desc.sizeCU>864)continue;
          if(channels.has(id)&&JSON.stringify(channels.get(id))!==JSON.stringify(desc))
            throw Error('Configuração de subcanal mudou no trecho.');
          channels.set(id,desc);
        }
      }
      j=end;
    }
  }
  const audioServices=[...services].filter(([id,s])=>!s.protected&&channels.has(s.channel))
    .map(([id,s])=>({id,channel:s.channel,plus:s.plus,...channels.get(s.channel),
      slideshowType:directory.slideshowType(id,s.channel),spiPad:directory.spiPad(id,s.channel),
      label:info.labels.find(l=>l.kind==='Serviço'&&l.id===id)?.label??String(id)}));
  const packetServices=directory.list(info.labels).filter(s=>channels.has(s.channel)).map(s=>({...s,...channels.get(s.channel)}));
  const spiServices=directory.list(info.labels,7).filter(s=>channels.has(s.channel)).map(s=>({...s,...channels.get(s.channel)}));
  const cifContinuity={anchors,first:firstAnchor,last:lastAnchor};
  // FIG 0/0 establishes which nulls can contain TII. Do not use FIC data as
  // transmitter coordinates, or guess the parity when the counter is missing.
  const tiiFrames=[];
  if(firstAnchor)for(let index=0;index<blocks.length;index++){
    const count=(firstAnchor.count+4*(index-firstAnchor.frameIndex)+cifCycle)%cifCycle;
    const prs=first+index*frame,start=prs-useful-128;
    if(count%8!==0||start<0||readFib(blocks[index]).invalidCrc===12)continue;
    tiiFrames.push(dabTiiFrame(symbolSpectrum(bytes,start,fractionalOffset(bytes,prs)),shift));
  }
  return {...info,first,frames:blocks.length,shift,audioServices,packetServices,spiServices,cifContinuity,tii:summarizeDabTii(tiiFrames)};
}

export function findDabIqSegments(bytes){
  if(bytes.length%2||bytes.length>maxDabIq)throw Error('Intervalo I/Q DAB inválido.');
  const segments=[],minimumFrames=6;
  for(let offset=0;offset+4*frame<=bytes.length/2;){
    let sync;
    try{sync=inspectDabIq(bytes.subarray(2*offset,2*(offset+4*frame)));}
    catch{offset+=frame;continue;}
    const first=offset+sync.first;
    let end=first,frames=0;
    for(let start=first;start+76*period<=bytes.length/2;start+=frame){
      const fib=readFib(readFrame(spectra(bytes,start),sync.shift));
      if(fib.blocks-fib.invalidCrc<2)break;
      end=start+76*period;frames++;
    }
    if(frames>=minimumFrames){
      try{
        const info=inspectDabIq(bytes.subarray(2*first,2*end),{first:0,shift:sync.shift});
        if(info.audioServices.length||info.packetServices.length||info.spiServices.length)segments.push({first,end,info});
      }catch{/* The FIC configuration or CIF sequence changed inside the candidate. */}
    }
    offset=Math.max(offset+frame,end);
  }
  return segments;
}

export function dabMscServices(info,kind){
  if(kind==='spi')return info.spiServices;
  if(kind==='spi-pad')return info.audioServices.filter(service=>service.spiPad);
  return kind?info.packetServices:info.audioServices;
}
export function extractMsc(bytes,info,id,kind=false,minimum=5){
  const service=dabMscServices(info,kind).find(s=>s.id===id);
  if(!service)throw Error('Escolha um componente DAB aberto com subcanal identificado.');
  const plan=protectionPlan(service),bitrate=plan.bitrate,frameSize=3*bitrate;
  const pieces=[],history=[],order=[0,8,4,12,2,10,6,14,1,9,5,13,3,11,7,15];
  let count=0;
  for(let start=info.first;start+76*period<=bytes.length/2;start+=frame){
    const rows=spectra(bytes,start,76);
    const fib=readFib(readFrame(rows,info.shift));
    if(fib.blocks-fib.invalidCrc<2)throw Error('Perda de sincronismo FIC no trecho MSC.');
    for(let cif=0;cif<4;cif++){
      const soft=new Float32Array(service.sizeCU*64);
      for(let bit=0;bit<soft.length;bit++){
        const pos=service.startCU*64+bit,row=4+18*cif+Math.floor(pos/3072);
        const k=(2048+bins[pos%1536]+info.shift)%2048;
        const [x,y]=rows[row],[u,v]=rows[row-1];
        soft[bit]=pos%3072<1536?x[k]*u[k]+y[k]*v[k]:y[k]*u[k]-x[k]*v[k];
      }
      const slot=count%16;
      if(count>=16){
        const decoded=Float32Array.from(soft,(_,i)=>history[(slot+order[i%16])%16][i]);
        pieces.push(fec(decoded,frameSize*8,plan));
      }
      history[slot]=soft;count++;
    }
  }
  if(pieces.length<minimum)throw Error('Trecho MSC insuficiente após preenchimento do desentrelaçador.');
  const data=new Uint8Array(pieces.length*frameSize);pieces.forEach((p,i)=>data.set(p,frameSize*i));
  return {data,frameSize,bitrate,cifs:count};
}
