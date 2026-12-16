import {repairTmcc136} from './tv-tmcc-repair136.js';
const generator=[82,77,76,71,67,66,56,52,48,40,36,34,24,22,18,10,4,0]
  .reduce((g,n)=>g|(1n<<BigInt(n)),0n);
const modulation=['DQPSK','QPSK','16QAM','64QAM'];
const rates=['1/2','2/3','3/4','5/6','7/8'];
function currentLayers(bits,mode){
  const val=(offset,n)=>parseInt(bits.slice(offset,offset+n),2);
  if(val(20,2)!==0)return null;
  const layers=[];
  for(let i=0;i<3;i++){
    const p=28+13*i;if(val(p,13)===8191)continue;
    const m=val(p,3),r=val(p+3,3),t=val(p+6,3),segments=val(p+9,4);
    if(!modulation[m]||!rates[r]||t>3||segments<1||segments>13)return null;
    layers.push({name:'ABC'[i],modulation:modulation[m],rate:rates[r],interleave:[0,4,8,16][t]/(2**(mode-1)),segments});
  }
  if(layers.reduce((sum,l)=>sum+l.segments,0)!==13)return null;
  if(bits[27]==='1'&&(layers[0]?.name!=='A'||layers[0].segments!==1))return null;
  return layers;
}
function parityOK(bits){
  let remainder=0n;
  for(const bit of bits.slice(20)){
    remainder=(remainder<<1n)|BigInt(bit);
    if(remainder&(1n<<82n))remainder^=generator;
  }
  return remainder===0n;
}
function readTmccBits(iq,{first,size,prefix,rate,mode,residualHz},n,consensus=false,votes=null){
  const period=size+prefix;
  const scale=2**(mode-1),bins=[];
  for(let j=0;j<scale;j++)for(const k of [70,133,233,410,476,587,697,787,947,1033,1165,1289,1319])
    bins.push(k+1404*j-702*scale);
  const refs=bins.sort((a,b)=>Math.abs(a)-Math.abs(b)).slice(0,consensus?bins.length:5).map(k=>{
    const re=new Float64Array(size),im=new Float64Array(size);
    for(let i=0;i<size;i++){
      const angle=-2*Math.PI*i*(k/size+residualHz/rate);re[i]=Math.cos(angle);im[i]=Math.sin(angle);
    }
    return {re,im,x:0,y:0};
  });
  const rotation=2*Math.PI*residualHz*period/rate,c=Math.cos(rotation),s=Math.sin(rotation);
  let bits='?';
  for(let symbol=0;symbol<n;symbol++){
    const offset=2*(first+symbol*period+prefix);let dot=0,norm=0;
    for(const ref of refs){
      let x=0,y=0;
      for(let j=0;j<size;j++){
        const a=iq[offset+2*j],b=iq[offset+2*j+1];x+=a*ref.re[j]-b*ref.im[j];y+=a*ref.im[j]+b*ref.re[j];
      }
      const projection=(x*ref.x+y*ref.y)*c+(y*ref.x-x*ref.y)*s;
      const amplitude=Math.hypot(x,y)*Math.hypot(ref.x,ref.y);
      // In the full-band pass a strong interferer must not outweigh the other carriers.
      if(consensus)dot+=projection/(amplitude+1e-6);
      else{dot+=projection;norm+=amplitude;}
      ref.x=x;ref.y=y;
    }
    if(votes)votes[symbol]=dot;
    if(symbol)bits+=Math.abs(dot)>(consensus?0:.25*norm)?(dot<0?'1':'0'):'?';
  }
  return bits;
}

function validatedFrame(bits,mode){
  for(let i=0;i+204<=bits.length;i++){
    const frame=bits.slice(i,i+204),sync=frame.slice(1,17);
    if(!['0011010111101110','1100101000010001'].includes(sync)||frame.slice(20).includes('?')||!parityOK(frame))continue;
    const layers=currentLayers(frame,mode);if(layers)return {symbol:i,sync,partial:frame[27]==='1',layers};
  }
  return null;
}

export function recoverTmcc(iq,settings){
  const {first,size,prefix,mode}=settings;
  const n=Math.min(408,Math.floor((iq.length/2-first)/(size+prefix)));
  if(n<204)throw Error('TMCC requer pelo menos 204 símbolos completos após a fronteira.');
  // Use all 13/26/52 differential votes only for a complete frame. Require identical
  // sync, parity and layer checks on both paths. Never infer a partial frame this way.
  const fast=validatedFrame(readTmccBits(iq,settings,n),mode);
  if(fast)return fast;
  const reference=settings.tmcc;
  const votes=n===204&&reference?.combinedFrames===3?new Float64Array(n):null;
  const bits=readTmccBits(iq,settings,n,true,votes);
  const plain=validatedFrame(bits,mode);
  if(plain||!votes)return plain;
  // Never use a repair for initial discovery. Require the profile independently
  // obtained from a parity-checked combination, and exact raw sync on this frame.
  const corrected=repairTmcc136(votes);
  if(!corrected)return null;
  const candidate=validatedFrame(corrected,mode);
  if(!candidate||candidate.partial!==reference.partial||candidate.layers.length!==reference.layers.length)return null;
  if(!candidate.layers.every((layer,i)=>['name','segments','modulation','rate','interleave'].every(key=>layer[key]===reference.layers[i][key])))return null;
  const repairedBits=Array.from(corrected).filter((bit,i)=>i>=20&&bit!==bits[i]).length;
  return {...candidate,repairedBits};
}

// The current layer description ends at bit 66. A partial frame has
// no validated TMCC parity, so require agreement with the last complete frame.
export const tmccCurrentSymbols=67;
export function matchesCurrentTmcc(iq,settings,previous){
  const bits=readTmccBits(iq,settings,tmccCurrentSymbols);
  const sync=previous.sync==='0011010111101110'?'1100101000010001':'0011010111101110';
  if(bits.slice(1,17)!==sync||bits.slice(20).includes('?')||
    (bits[27]==='1')!==previous.partial)return false;
  const layers=currentLayers(bits,settings.mode);
  return layers?.length===previous.layers.length&&layers.every((layer,index)=>{
    const reference=previous.layers[index];
    return layer.name===reference.name&&layer.segments===reference.segments&&
      layer.modulation===reference.modulation&&layer.rate===reference.rate&&
      layer.interleave===reference.interleave;
  });
}

// Initial acquisition only. A combined estimate must never replace per-frame
// validation in the transport decoder. The sync word alternates every frame.
export function acquireTmcc(iq,settings){
  const {first,size,prefix,mode}=settings;
  const available=Math.floor((iq.length/2-first)/(size+prefix));
  if(available<=408)return recoverTmcc(iq,settings);
  const fast=validatedFrame(readTmccBits(iq,settings,408),mode);
  if(fast)return fast;
  const n=Math.min(816,available),votes=new Float64Array(n);
  const plain=validatedFrame(readTmccBits(iq,settings,n,true,votes),mode);
  if(plain)return plain;
  for(let i=0;i<204&&i+612<=n;i++){
    let frame='?';
    for(let j=1;j<204;j++){
      const a=votes[i+j],b=votes[i+j+204],c=votes[i+j+408];
      const value=a+(j<=16?-b:b)+c;
      frame+=value===0?'?':value<0?'1':'0';
    }
    const result=validatedFrame(frame,mode);
    if(!result)continue;
    // Require agreement with the recovered polarity in each constituent sync.
    let supported=true;
    for(let k=0;k<3;k++){
      let matches=0;
      for(let j=1;j<=16;j++){
        const expected=(frame[j]==='1'?-1:1)*(k===1?-1:1);
        if(votes[i+j+204*k]*expected>0)matches++;
      }
      if(matches<12)supported=false;
    }
    if(supported)return {...result,symbol:i,combinedFrames:3};
  }
  return null;
}

