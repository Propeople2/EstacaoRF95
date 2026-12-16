import {toneDifferences} from './tone-discriminator.js';

const symbolBits=10,maxWords=96;
export const dscAudioModes={vhf:{baud:1200,offset:400},mf:{baud:100,offset:85}};
const formats={102:'Área geográfica',112:'Alerta',114:'Grupo',116:'Todas as estações',120:'Individual',123:'Serviço automático'};
const categories={100:'Rotina',108:'Segurança',110:'Urgência',112:'Socorro'};
const endings={117:'Pedido de confirmação',122:'Confirmação',127:'Fim da sequência'};

const decodedWords=new Int16Array(1024).fill(-1);
for(let raw=0;raw<decodedWords.length;raw++){
  let value=0,zeros=0;
  for(let bit=0;bit<7;bit++){
    const next=raw>>>(9-bit)&1;
    value|=next<<bit;zeros+=1-next;
  }
  if((raw&7)===zeros)decodedWords[raw]=value;
}

function readSymbol(bits,position,inverted){
  if(position+symbolBits>bits.length)return null;
  let code=0;
  for(let bit=0;bit<symbolBits;bit++){
    const value=bits[position+bit];
    if(value>1)return null;
    code=(code<<1)|value;
  }
  const value=decodedWords[inverted?code^1023:code];
  return value===-1?null:value;
}
function identity(words){
  if(words.length!==5||words.some(word=>word>99))return null;
  const digits=words.map(word=>String(word).padStart(2,'0')).join('');
  return digits.endsWith('0')?digits.slice(0,9):null;
}
function decodeDscMessage(bits,start,inverted){
  let recovery=0;
  function pair(position){
    const direct=readSymbol(bits,position,inverted),repeat=readSymbol(bits,position+5*symbolBits,inverted);
    if(direct!==null&&repeat!==null&&direct!==repeat)return null;
    if((direct===null)!==(repeat===null))recovery++;
    return direct??repeat;
  }
  const format=pair(start+12*symbolBits),repeatFormat=pair(start+14*symbolBits);
  if(format===null||repeatFormat!==format||!Object.hasOwn(formats,format))return {rejected:'Formato'};
  const body=[];
  let parity=format;
  for(let word=0;word<maxWords;word++){
    const position=start+(16+2*word)*symbolBits;
    if(position+symbolBits>bits.length)return {rejected:'Truncado'};
    const value=pair(position);
    if(value===null)return {rejected:'Divergência de caracteres'};
    parity^=value;
    if(Object.hasOwn(endings,value)){
      const duplicateA=readSymbol(bits,position+2*symbolBits,inverted);
      const duplicateB=readSymbol(bits,position+4*symbolBits,inverted);
      if(duplicateA!==value&&duplicateB!==value)return {rejected:'Fim de sequência'};
      const checksum=pair(position+6*symbolBits);
      if(checksum!==parity)return {rejected:'ECC divergente'};
      const individual=format===120||format===114||format===123;
      const from=individual?identity(body.slice(6,11)):null;
      const to=individual?identity(body.slice(0,5)):null;
      return {frame:{start,inverted,format,formatName:formats[format],from,to,
        category:individual?(categories[body[5]]??body[5]??null):null,
        telecommands:individual?body.slice(11,13):[],body,end:value,endName:endings[value],checksum,recovered:recovery},
        next:position+7*symbolBits};
    }
    body.push(value);
  }
  return {rejected:'Sequência longa'};
}

export function inspectDscBits(bits){
  const frames=[],rejected={};
  let phased=0;
  for(let start=0;start+200<=bits.length&&frames.length<100;start++){
    const first=readSymbol(bits,start,false);
    const inverted=first!==125&&readSymbol(bits,start,true)===125;
    if(first!==125&&!inverted)continue;
    if(readSymbol(bits,start+symbolBits,inverted)!==111)continue;
    let hits=2;
    for(let i=1;i<6;i++){
      hits+=Number(readSymbol(bits,start+i*2*symbolBits,inverted)===125);
      hits+=Number(readSymbol(bits,start+(i*2+1)*symbolBits,inverted)===111-i);
    }
    if(hits<11)continue;
    phased++;
    const result=decodeDscMessage(bits,start,inverted);
    if(!result.frame){rejected[result.rejected]=(rejected[result.rejected]??0)+1;continue;}
    frames.push(result.frame);
    start=result.next-1;
  }
  return {bits:bits.length,phased,frames,rejected,limited:frames.length>=100};
}

export function readDscBitText(text){
  if(/[^01\s]/u.test(text))throw new Error('Use um arquivo com bits 0 e 1, separados por espaços ou quebras de linha.');
  return Uint8Array.from(text.replace(/\s/g,''),bit=>Number(bit));
}

export function readDscPacked(bytes){
  const bits=new Uint8Array(bytes.length*8);
  for(let index=0;index<bits.length;index++)bits[index]=bytes[index>>>3]>>>(7-(index&7))&1;
  return bits;
}

export function inspectDscAudio({samples,rate},{mode='vhf',center=1700}={}){
  const profile=dscAudioModes[mode];
  if(rate!==24000||!profile||!Number.isFinite(center)||center<1400||center>2000)
    throw new Error('Use áudio a 24 kHz e centro DSC de 1.400 a 2.000 Hz.');
  const samplesPerBit=rate/profile.baud;
  const stride=Math.max(1,samplesPerBit/20),phases=samplesPerBit/stride;
  const evidence=toneDifferences(samples,rate,[center-profile.offset,center+profile.offset],samplesPerBit,stride);
  const frames=[];
  let best={bits:0,phased:0,frames:[],rejected:{}};
  for(let phase=0;phase<phases;phase++){
    const bits=Uint8Array.from({length:Math.max(0,1+Math.floor((evidence.length-1-phase)/phases))},(_,index)=>{
      const score=evidence[phase+index*phases];
      return Math.abs(score)>=.08?Number(score>0):2;
    });
    const result=inspectDscBits(bits);
    if(result.frames.length>best.frames.length||(result.frames.length===best.frames.length&&result.phased>best.phased))
      best=result;
    for(const row of result.frames){
      const audioSample=phase*stride+row.start*samplesPerBit;
      let score=0;
      for(let i=0;i<120;i++)score+=Math.abs(evidence[phase+(row.start+i)*phases]);
      const frame={...row,audioSample,seconds:audioSample/rate,toneScore:score/120};
      const duplicate=frames.findIndex(old=>Math.abs(old.audioSample-audioSample)<samplesPerBit*2);
      if(duplicate<0)frames.push(frame);
      else if(frame.recovered<frames[duplicate].recovered||
        (frame.recovered===frames[duplicate].recovered&&frame.toneScore>frames[duplicate].toneScore))frames[duplicate]=frame;
    }
  }
  frames.sort((a,b)=>a.audioSample-b.audioSample);
  return {...best,frames:frames.slice(0,100),limited:frames.length>=100,audio:{
    mode,center,baud:profile.baud,seconds:samples.length/rate
  }};
}
