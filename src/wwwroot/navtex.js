import {toneDifferences} from './tone-discriminator.js';

// CCIR 476 traffic words, ITU-R M.625-4 Annex 1. The low bit arrives first.
const alphabet=[
  [0x47,'A','-'],[0x72,'B','?'],[0x1d,'C',':'],[0x53,'D',null],
  [0x56,'E','3'],[0x1b,'F',null],[0x35,'G',null],[0x69,'H',null],
  [0x4d,'I','8'],[0x17,'J',null],[0x1e,'K','('],[0x65,'L',')'],
  [0x39,'M','.'],[0x59,'N',','],[0x71,'O','9'],[0x2d,'P','0'],
  [0x2e,'Q','1'],[0x55,'R','4'],[0x4b,'S',"'"],[0x74,'T','5'],
  [0x4e,'U','7'],[0x3c,'V','='],[0x27,'W','2'],[0x3a,'X','/'],
  [0x2b,'Y','6'],[0x63,'Z','+'],[0x5c,' ',' '],[0x78,'\r','\r'],[0x6c,'\n','\n']
];
const characters=new Map(alphabet.map(([code,letter,figure])=>[code,[letter,figure]]));
const letters=0x5a,figures=0x36,alpha=0x0f,rep=0x66;
const ignored=new Set([alpha,rep,0x33,0x6a]);
const valid=Uint8Array.from({length:128},(_,value)=>characters.has(value)||ignored.has(value)||value===letters||value===figures);

function discriminate(audio,rate,center){
  const width=Math.round(rate/100),stride=Math.round(width/10);
  return {result:toneDifferences(audio,rate,[center+85,center-85],width,stride),steps:width/stride};
}

function formWords(bits,alignment,reversed){
  const words=new Int16Array(Math.max(0,Math.floor((bits.length-alignment)/7))).fill(-1);
  for(let slot=0;slot<words.length;slot++){
    let code=0,ambiguous=false;
    const start=alignment+slot*7;
    for(let bit=0;bit<7;bit++){
      const value=bits[start+bit];
      if(Math.abs(value)<.16){ambiguous=true;break;}
      if((value>0)!==reversed)code|=1<<bit;
    }
    if(!ambiguous&&valid[code])words[slot]=code;
  }
  return words;
}

function recoverLane(words,lane){
  const quality=[],positions=[];
  let shift=0,confirmed=0,text='',carriageReturn=false;
  for(let slot=lane;slot+5<words.length;slot+=2){
    const a=words[slot],b=words[slot+5];
    if(ignored.has(a)&&ignored.has(b))continue;
    let code=a,status='matched';
    if(a===b&&a>=0){
      if(!ignored.has(a))confirmed++;
    }else if(a<0&&b>=0){
      code=b;
      status='recovered';
    }else if(a>=0&&b<0){
      status='recovered';
    }else{
      code=-1;
      status='missing';
    }
    if(code===letters||code===figures){
      shift=Number(code===figures);
      continue;
    }
    if(ignored.has(code))continue;
    const character=characters.get(code)?.[shift]??'�';
    const skip=carriageReturn&&character==='\n';
    carriageReturn=character==='\r';
    if(skip)continue;
    text+=carriageReturn?'\n':character;
    quality.push(status);
    positions.push(slot);
  }
  if(confirmed<8)return null;
  const messages=[];
  for(const match of text.matchAll(/(?:^|[^A-Z])ZCZC[ \t]*([A-Z])([A-Z])(\d{2})[ \t]*\n([\s\S]{1,8192}?)(?:\n|^)NNNN(?=\s|$)/g)){
    const [,station,subject,number,body]=match;
    if(/ZCZC[ \t]*[A-Z]{2}\d{2}/.test(body))continue;
    const start=match.index+match[0].indexOf('ZCZC');
    const counts={matched:0,recovered:0,missing:0};
    for(let i=start;i<match.index+match[0].length;i++)counts[quality[i]]++;
    if(counts.matched<8||counts.missing>counts.matched*.35)continue;
    messages.push({station,subject,number,body:body.trim(),slot:positions[start],...counts});
  }
  return messages;
}

export function decodeNavtex(audio,rate,center=1700){
  if(rate!==12000||!Number.isFinite(center)||center<1000||center>2600)throw new Error('Use áudio a 12 kHz e centro de 1.000 a 2.600 Hz.');
  const {result,steps}=discriminate(audio,rate,center);
  const bulletins=[];
  for(const ppm of [0,-60,60,-120,120]){
    const stride=steps*(1+ppm/1e6);
    for(let phase=0;phase<steps;phase++){
      const size=Math.max(0,Math.floor((result.length-1-phase)/stride)+1);
      const bits=Float32Array.from({length:size},(_,index)=>result[Math.round(phase+index*stride)]??0);
      for(const reversed of [false,true]){
        for(let alignment=0;alignment<7;alignment++){
          const words=formWords(bits,alignment,reversed);
          for(const lane of [0,1]){
            for(const {slot,...message} of recoverLane(words,lane)??[]){
              const offsetSeconds=(phase+(alignment+slot*7)*stride+steps/2)/steps/100;
              const score=message.matched*4+message.recovered-message.missing*3;
              const existing=bulletins.findIndex(item=>item.station===message.station&&item.subject===message.subject&&
                item.number===message.number&&Math.abs(item.offsetSeconds-offsetSeconds)<1.5);
              const item={...message,offsetSeconds,score,reversed,ppm};
              if(existing<0)bulletins.push(item);
              else if(score>bulletins[existing].score)bulletins[existing]=item;
            }
          }
        }
      }
    }
  }
  if(!bulletins.length)throw new Error('Nenhum boletim NAVTEX completo com cabeçalho, fim e cópias FEC consistentes.');
  const messages=bulletins.sort((a,b)=>a.offsetSeconds-b.offsetSeconds).map(({score,...message})=>message);
  return {messages,center,confirmed:messages.reduce((sum,item)=>sum+item.matched,0),
    recovered:messages.reduce((sum,item)=>sum+item.recovered,0),missing:messages.reduce((sum,item)=>sum+item.missing,0)};
}
