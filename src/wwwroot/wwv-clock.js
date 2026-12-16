import {openAudioPcm} from './sstv.js';

function toneLevel(pcm,first,end,hz,channel){
  const phase=2*Math.PI*hz/pcm.rate,dc=Math.cos(phase),ds=Math.sin(phase);
  let c=1,s=0,re=0,im=0;
  for(let i=first;i<end;i++){
    const x=pcm.sample(i,channel);
    re+=c*x;im+=s*x;
    const next=c*dc-s*ds;s=s*dc+c*ds;c=next;
  }
  return 2*Math.hypot(re,im)/(end-first);
}
const markers=new Set([9,19,29,39,49,59]);
const fixedZero=[1,8,14,18,24,27,28,34,42,43,44,45,46,47,48];

function calendar(bits,century){
  const digit=(at,width)=>bits.slice(at,at+width).reduceRight((v,b)=>v*2+b,0);
  const y1=digit(4,4),y10=digit(51,4),d1=digit(30,4),d10=digit(35,4),d100=digit(40,2);
  const m1=digit(10,4),m10=digit(15,3),h1=digit(20,4),h10=digit(25,2);
  const year=century+y10*10+y1,day=d100*100+d10*10+d1,minute=10*m10+m1,hour=10*h10+h1;
  if([y1,y10,d1,d10,m1,h1].some(n=>n>9)||minute>59||hour>23||day<1||fixedZero.some(i=>bits[i]!==0))return null;
  const stamp=new Date(Date.UTC(year,0,day,hour,minute));
  if(stamp.getUTCFullYear()!==year)return null;
  const magnitude=digit(56,3);
  return {yearOfCentury:y10*10+y1,day,hour,minute,utc:stamp.toISOString(),dut1Seconds:magnitude?(bits[50]?1:-1)*magnitude/10:0,
    leapWarning:Boolean(bits[3]),dst1:bits[55],dst2:bits[2]};
}

export function readWwv(buffer,{century=2000,channel=0}={}){
  if(![1900,2000].includes(century))throw Error('Escolha o século da gravação.');
  return readMinuteCode(openAudioPcm(buffer,240,2),century,channel);
}
export function readWwvIq(buffer,rate,century){
  const iq=new Int8Array(buffer);
  if(!Number.isInteger(rate)||rate<8000||rate>96000||iq.length%2||iq.length>480*rate)
    throw Error('Use um canal AM CI8 de até 240 segundos, entre 8 e 96 kS/s.');
  if(![1900,2000].includes(century))throw Error('Escolha o século da gravação.');
  const pcm={rate,frames:iq.length/2,channels:1,sample:i=>Math.hypot(iq[i*2],iq[i*2+1])/128};
  return readMinuteCode(pcm,century,0);
}

function readMinuteCode(pcm,century,channel){
  if(!Number.isInteger(channel)||channel<0||channel>=pcm.channels)throw Error('Canal de áudio indisponível no WAV.');
  const size=Math.floor(pcm.frames*100/pcm.rate);
  if(size<6000)throw Error('O código horário requer ao menos 60 s de áudio.');
  const env=new Float32Array(size);
  for(let j=0;j<size;j++)env[j]=toneLevel(pcm,Math.round(j*pcm.rate/100),Math.round((j+1)*pcm.rate/100),100,channel);
  return minuteRows(env,pcm.rate,pcm.frames,century,channel,first=>{
    const sample=Math.round(first*pcm.rate/100);
    return [1000,1200,1500].map(hz=>toneLevel(pcm,sample+Math.round(pcm.rate*.15),sample+Math.round(pcm.rate*.65),hz,channel));
  });
}

function minuteRows(env,rate,frames,century,channel,minuteTones){
  const size=env.length;
  const sorted=env.slice().sort(),low=sorted[Math.floor(size*.15)],high=sorted[Math.floor(size*.92)];
  const rows=[],result={rate,channel,century,frames,rows};
  if(high<.001||high<3*low)return result;
  const threshold=low+.38*(high-low),active=env.map(x=>Number(x>threshold));
  const pulse=(start)=>{
    let total=0;for(let i=start;i<start+100;i++)total+=active[i];
    const type=total<6?-1:Math.abs(total-17)<=5?0:Math.abs(total-47)<=5?1:Math.abs(total-77)<=5?2:null;
    if(type===null||type===-1)return type;
    let mismatch=0;
    const width=[17,47,77][type];
    for(let i=0;i<100;i++)if(Boolean(active[start+i])!==(i>=3&&i<3+width))mismatch++;
    return mismatch<=9?type:null;
  };
  for(let i=100;i<size-5800;i++){
    if(!active[i]||active[i-1])continue;
    const first=Math.max(0,i-103);
    if(first+6000>size||pulse(first)!==-1)continue;
    const bits=[-1];let ok=true;
    for(let sec=1;sec<60;sec++){
      const v=pulse(first+sec*100);
      if(v===null||v<0||(v===2)!==markers.has(sec)){ok=false;break;}
      bits.push(v);
    }
    if(!ok)continue;
    const decoded=calendar(bits,century);if(!decoded)continue;
    const sample=Math.round(first*rate/100);
    const levels=minuteTones(first);
    const peak=Math.max(...levels),index=levels.indexOf(peak);
    const unique=peak>.005&&levels.every((v,k)=>k===index||v<peak*.25);
    rows.push({...decoded,firstSample:sample,minuteToneHz:unique?[1000,1200,1500][index]:null,
      stationHint:unique&&index<2?['WWV','WWVH'][index]:null});
    i=first+5999;
  }
  return result;
}

// Keep only 10 ms measurements between deliveries. Accumulate each tone against
// the segment clock so a minute marker spanning two input blocks stays coherent.
export function createWwvChannel(rate,origin){
  if(!Number.isInteger(rate)||rate<8000||rate>96000)throw Error('WWV requer um canal AM entre 8 e 96 kS/s.');
  const hz=[100,1000,1200,1500],bins=[],sums=new Float64Array(8);
  const tables=hz.map(f=>Float64Array.from({length:rate*2},(_,i)=>
    (i%2?Math.sin:Math.cos)(2*Math.PI*f*Math.floor(i/2)/rate)));
  let cursor=0,bin=0,lastReported=-Infinity,edge=Math.round(rate/100);
  return iq=>{
    const rows=[];
    for(let n=0;n<iq.length;n+=2){
      const value=Math.hypot(iq[n],iq[n+1])/128,p=2*(cursor%rate);
      for(let k=0;k<4;k++){sums[2*k]+=value*tables[k][p];sums[2*k+1]+=value*tables[k][p+1];}
      if(++cursor!==edge)continue;
      const length=edge-Math.round(bin*rate/100);
      bins.push([2*Math.hypot(sums[0],sums[1])/length,...sums.subarray(2)]);
      sums.fill(0);bin++;edge=Math.round((bin+1)*rate/100);
    }
    if(bins.length>=6000){
      const base=bin-bins.length;
      const result=minuteRows(Float32Array.from(bins,b=>b[0]),rate,cursor,2000,0,first=>
        hz.slice(1).map((_,k)=>{
          let x=0,y=0;
          for(let i=first+15;i<first+65;i++){x+=bins[i][1+2*k];y+=bins[i][2+2*k];}
          return 4*Math.hypot(x,y)/rate;
        }));
      for(const row of result.rows){
        const firstSample=origin+Math.round(base*rate/100)+row.firstSample;
        if(firstSample<=lastReported+.05*rate)continue;
        lastReported=firstSample;rows.push({...row,firstSample,label:row.utc+' · '+(row.stationHint||'WWV/WWVH')});
      }
      bins.splice(0,Math.max(0,bins.length-6005));
    }
    return rows;
  };
}

