import {symbolCodes} from './domino-alphabet.js';
import {openAudioPcm,audioPcmRange} from './sstv.js';

export const dominoProfiles={
  Micro:[8000,4000,1],4:[8000,2048,2],5:[11025,2048,2],8:[8000,1024,2],
  11:[11025,1024,1],16:[8000,512,1],22:[11025,512,1],44:[11025,256,2],88:[11025,128,1]
};
const characters=new Map(symbolCodes.flatMap((key,code)=>key<0?[]:[[key,code]]));

export function receiveIfk(buffer,{centerHz,reverse=false},[rate,period,multiplier]){
  const spacing=rate*multiplier/period;
  const pcm=openAudioPcm(buffer,120,2,{allowUnsigned8:true});
  if(!Number.isFinite(centerHz)||centerHz-spacing*9<50||centerHz+spacing*9>=Math.min(pcm.rate,rate)/2)
    throw Error('Os 18 tons precisam caber na faixa de áudio.');
  const {samples}=audioPcmRange(pcm,rate,0,pcm.frames),hop=period/16,blocks=Math.floor(samples.length/hop);
  if(blocks<48)throw Error('O trecho precisa conter ao menos três símbolos.');
  const energy=new Float64Array(blocks+1);
  const integrals=Array.from({length:18},(_,tone)=>{
    const re=new Float64Array(blocks+1),im=new Float64Array(blocks+1);
    const step=2*Math.PI*(centerHz+(tone-8.5)*spacing)/rate,c=Math.cos(step),s=Math.sin(step);
    let x=1,y=0;
    for(let b=0;b<blocks;b++){
      let u=re[b],v=im[b],e=0;
      for(let t=b*hop;t<(b+1)*hop;t++){
        const sample=samples[t],next=x*c-y*s;
        u+=x*sample;v+=y*sample;e+=sample*sample;y=x*s+y*c;x=next;
      }
      re[b+1]=u;im[b+1]=v;if(!tone)energy[b+1]=energy[b]+e;
    }
    return {re,im};
  });
  let best=null;
  for(let phase=0;phase<16;phase++){
    let previous=null,score=0;
    const symbols=[];
    for(let b=phase;b+16<=blocks;b+=16){
      const power=energy[b+16]-energy[b];
      let peak=0,runner=0,tone=0;
      for(let j=0;j<18;j++){
        const {re,im}=integrals[j],p=(re[b+16]-re[b])**2+(im[b+16]-im[b])**2;
        if(p>peak){runner=peak;peak=p;tone=j;}else if(p>runner)runner=p;
      }
      const concentration=power>period*.00002?2*peak/(period*power):0;
      if(concentration<.52||peak<runner*2){previous=null;symbols.push(null);continue;}
      if(reverse)tone=17-tone;
      const nibble=previous===null?18:(tone-previous+16)%18;
      previous=tone;
      if(nibble<0||nibble>15){symbols.push(null);continue;}
      score+=concentration**2;
      symbols.push(nibble);
    }
    if(!best||score>best.score)best={score,symbols,phase};
  }
  return {symbols:best.symbols,spacing,baud:rate/period,firstAudioSecond:best.phase*hop/rate};
}

export function readDomino(buffer,options){
  const {profile,centerHz,reverse=false}=options;
  if(!Object.hasOwn(dominoProfiles,profile))throw Error('Perfil DominoEX desconhecido.');
  const {symbols,...timing}=receiveIfk(buffer,options,dominoProfiles[profile]);
  let word=null,length=0,confirmed=0,primary='',secondary='';
  for(const nibble of symbols){
    if(nibble===null){word=null;continue;}
    if(nibble<8){
      const code=word===null?undefined:characters.get(word);
      if(code!==undefined){
        confirmed++;const byte=code&255;
        if(byte>=32||[9,10,13].includes(byte)){
          const char=String.fromCharCode(byte);if(code<256)primary+=char;else secondary+=char;
        }else if(byte===8){if(code<256)primary=primary.slice(0,-1);else secondary=secondary.slice(0,-1);}
      }
      word=nibble;length=1;
    }else if(word!==null){word=++length<=3?word*16+nibble:null;}
  }
  return {profile,centerHz,reverse,...timing,primary,secondary,characters:confirmed};
}
