import {receiveIfk,dominoProfiles} from './dominoex.js';
import {undoInterleave,decodeFec} from './mfsk16.js';
import {mfskCharacters} from './mfsk-varicode.js';

export const thorProfiles=Object.fromEntries(['Micro','4','5','8','11','16','22'].map(p=>[p,dominoProfiles[p]]));
thorProfiles[32]=[8000,256,1];
thorProfiles[44]=[11025,256,1];
const k15Depth={'25':25,'25x4':50,'50x1':50,'50x2':50,'100':50};
Object.assign(thorProfiles,{25:[8000,320,1],'25x4':[8000,320,4],'50x1':[8000,160,1],'50x2':[8000,160,2],100:[8000,80,1]});
const depthFor=profile=>k15Depth[profile]??(profile==='Micro'?4:10);
export const thorMinimumSeconds=profile=>(3*depthFor(profile)+8)*thorProfiles[profile][1]/thorProfiles[profile][0];

// Each survivor decision needs only one bit. At 100 baud, 120 seconds uses <50 MB.
const stateCount=1<<14,polyA=0o44735,polyB=0o63057;
function parity(n){
  n^=n>>8;n^=n>>4;
  return (0x6996>>(n&15))&1;
}
const output=Uint8Array.from({length:stateCount},(_,r)=>(parity(r&polyA)<<1)|parity(r&polyB));
function decodeK15(soft,offset){
  const steps=Math.floor((soft.length-offset)/2),stride=stateCount/8;
  let previous=new Int32Array(stateCount),next=new Int32Array(stateCount);
  const survivors=new Uint8Array(steps*stride);
  let reliable=0;
  for(let t=0;t<steps;t++){
    const a=soft[offset+2*t],b=soft[offset+2*t+1],metric=[-a-b,-a+b,a-b,a+b];
    reliable+=Number(a!==0)+Number(b!==0);
    for(let base=0;base<stateCount;base+=8){
      let decisions=0;
      for(let j=0;j<8;j++){
        const state=base+j,p=state>>>1,m=metric[output[state]];
        const low=previous[p]+m,high=previous[p+stateCount/2]-m;
        if(high>low){next[state]=high;decisions|=1<<j;}
        else next[state]=low;
      }
      survivors[t*stride+(base>>>3)]=decisions;
    }
    [previous,next]=[next,previous];
  }
  let state=0;
  for(let i=1;i<stateCount;i++)if(previous[i]>previous[state])state=i;
  const best=previous[state],bits=new Uint8Array(steps);
  for(let t=steps-1;t>=0;t--){
    bits[t]=state&1;
    const upper=(survivors[t*stride+(state>>>3)]>>>(state&7))&1;
    state=(state>>>1)|(upper<<13);
  }
  return {bits,reliable,changes:(reliable-best)/2,score:best/Math.max(1,reliable)};
}
// Protocol assignments for the THOR secondary alphabet, as documented in fldigi.
const secondaryWords=[0xB80,0xBA0,0xBA8,0xBAC,0xBB0,0xBB4,0xBB8,0xBBC,0xBC0,0xBD0,0xBD4,0xBD8,
  0xBDC,0xBE0,0xBE8,0xBEC,0xBF0,0xBF4,0xBF8,0xBFC,0xC00,0xD00,0xD40,0xD54,
  0xD58,0xD5C,0xD60,0xD68,0xD6C,0xD70,0xD74,0xD78,0xD7C,0xD80,0xDA0,0xDA8,
  0xDAC,0xDB0,0xDB4,0xDB8,0xDBC,0xDC0,0xDD0,0xDD4,0xDD8,0xDDC,0xDE0,0xDE8,
  0xDEC,0xDF0,0xDF4,0xDF8,0xDFC,0xE00,0xE80,0xEA0,0xEAC,0xEB0,0xEB4,0xEB8,
  0xEBC,0xEC0,0xED0,0xED4,0xED8,0xEDC,0xEE0,0xEE8,0xEEC,0xEF0,0xEF4,0xEF8,
  0xEFC,0xF00,0xF40,0xF50,0xF54,0xF58,0xF5C,0xF60,0xF68,0xF6C,0xF70,0xF74,
  0xF78,0xF7C,0xF80,0xFA0,0xFA8,0xFAC,0xFB0];
const secondaryCodes=new Map(secondaryWords.map((word,i)=>[word,i+32]));
export function readThor(buffer,options){
  const {profile,centerHz,reverse=false}=options;
  if(!Object.hasOwn(thorProfiles,profile))throw Error('Perfil THOR desconhecido.');
  const {symbols,...timing}=receiveIfk(buffer,options,thorProfiles[profile]);
  const result={mode:'THOR',profile,centerHz,reverse,...timing,primary:'',secondary:'',characters:0};
  const depth=depthFor(profile);
  if(symbols.length<3*depth+8)return result;
  const lanes=symbols.map(n=>[8,4,2,1].map(mask=>n===null?0:n&mask?1:-1));
  const soft=undoInterleave(lanes,4,depth);
  if(!soft.some(Boolean))return result;
  const decode=k15Depth[profile]?decodeK15:decodeFec;
  const plausible=[0,1].map(offset=>decode(soft,offset)).filter(p=>p.reliable>=32&&p.reliable>=soft.length*.65&&p.changes<=p.reliable*.1);
  if(!plausible.length)return result;
  const path=plausible.sort((a,b)=>b.score-a.score)[0];
  let word=0;
  for(const bit of path.bits){
    if(bit&&word&&(word&3)===0){
      const secondary=word>=0xb80,code=(secondary?secondaryCodes:mfskCharacters).get(word);
      const field=secondary?'secondary':'primary';
      if(code===8)result[field]=result[field].slice(0,-1);
      else if(code>=32&&code!==127||[9,10,13].includes(code)){
        result[field]+=String.fromCharCode(code);result.characters++;
      }
      word=0;
    }
    word=Math.min(4096,word*2+bit);
  }
  return result;
}
