import {decodeRds} from './rds.js';
import {inspectModeSIq} from './mode-s.js';
import {decode as aprs,frameCheck,hdlcFrameBytes} from './aprs.js';
import {decodeCW} from './digital.js';
import {demodulate} from './signal.js';

// Position reports only. HDLC uses LSB first per octet, AIS fields use MSB first.
function positionReport(bits){
  const bytes=hdlcFrameBytes(bits);
  if(bytes?.length!==23||frameCheck(bytes.subarray(0,21))!==(bytes[21]|bytes[22]<<8))return;
  const type=bytes[0]>>2;
  if(![1,2,3,18].includes(type))return;
  const field=(start,length)=>{
    let n=0;
    for(let i=start;i<start+length;i++)n=n*2+((bytes[i>>3]>>(7-i%8))&1);
    return n;
  };
  const id=field(8,30),start=type===18?57:61;
  const lon=field(start,28)<<4>>4,lat=field(start+28,27)<<5>>5;
  if(id>0&&id<=999999999&&Math.abs(lon)<=180*600000&&Math.abs(lat)<=90*600000)return type;
}

// Short burst detector, not a replacement for continuous dual-channel AIS-catcher.
function aisBurst(c,offsetHz){
  const {audio,sampleRate}=demodulate(c,'FM',{channelWidth:22000,bandwidth:9500,offsetHz});
  const span=sampleRate/9600;
  for(let phase=0;phase<8;phase++){
    let prev=null,flag=0,bits=null;
    for(let t=phase*span/8;t+span<=audio.length;t+=span){
      let sum=0;
      for(let i=Math.round(t);i<Math.round(t+span);i++)sum+=audio[i];
      const level=sum>0,bit=Number(level===prev);
      prev=level;flag=((flag<<1)|bit)&255;
      if(bits)bits.push(bit);
      if(flag===126){
        if(bits?.length>=192){
          const type=positionReport(bits.slice(0,-8));
          if(type)return type;
        }
        bits=[];
      }else if(bits?.length>230)bits=null;
    }
  }
}

// Confirmation applies to the sample only. The caller supplies provenance and age.
export function protocolEvidence(capture){
  const {iq,rate,frequency:f}=capture??{};
  if(!(iq instanceof Int8Array)||!iq.length||iq.length%2||!Number.isFinite(f)||f<=0||
    !Number.isFinite(rate)||rate<8000||rate>64000000)return [];
  const out=[];
  const attempt=(name,seconds,read)=>{
    const end=Math.min(iq.length,2*Math.floor(rate*seconds),8000000);
    try{
      const [confirmed,detail]=read({frequency:f,rate,iq:iq.subarray(0,end)});
      out.push({name,confirmed,detail});
    }catch{
      out.push({name,confirmed:false,detail:'Falha ao analisar o trecho I/Q.'});
    }
  };
  if(f>=76&&f<=108&&rate>=190000)attempt('RDS',4,c=>{
    const {station}=decodeRds(c);
    return station?.groupCount>=2?[true,'PI '+station.pi+' · '+station.groupCount+' grupos válidos']:
      [false,station?'PI sem repetição no trecho.':'Sem PI consistente no trecho.'];
  });
  if(Math.abs(f-1090)<.001&&rate>=2e6)attempt('Mode S',1,c=>{
    const count=inspectModeSIq(c.iq,rate).frames.filter(x=>x.parity==='CRC completo').length;
    return [count>0,count?'CRC completo · '+count+' quadro(s)':'Sem quadro com CRC completo.'];
  });
  if(rate>=24000&&((f>=144&&f<=148)||(f>=430&&f<=450)))attempt('APRS',3,c=>{
    const {packets}=aprs(c);
    const count=packets.filter(p=>p.position).length;
    return [count>0,count?'AX.25 · FCS válido e posição APRS · '+count+' pacote(s)':
      packets.length?'AX.25 válido sem posição APRS reconhecida.':'Sem quadro AX.25 válido.'];
  });
  if(rate>=38400&&Math.abs(f-162)<=.04)attempt('AIS',1,c=>{
    for(const center of [161.975,162.025]){
      const offset=Math.round((center-f)*1e6);
      if(Math.abs(offset)+11000>rate*.45)continue;
      const type=aisBurst(c,offset);
      // The receiver decimates before its final filter. Do not attribute a
      // valid burst to A or B when both channels could fold into the passband.
      if(type)return [true,'Tipo '+type+' · posição e FCS válidos'];
    }
    return [false,'Sem posição AIS com FCS válido nos canais cobertos.'];
  });
  if(f<=54||f>=144&&f<=148||f>=430&&f<=450)attempt('CW',8,c=>{
    const {marks,text,envelope,rate}=decodeCW(c,{speed:18,bandwidth:100});
    // A regular gate also decodes as a string of T's. Require Morse timing and
    // a mix of short and long marks before suggesting a cadence.
    let peak=0,dots=0,dashes=0,start=-1;
    for(const value of envelope)peak=Math.max(peak,value);
    for(let i=0;i<=envelope.length;i++){
      if(envelope[i]>peak*.35){if(start<0)start=i;continue;}
      if(start<0)continue;
      const units=(i-start)*18/(rate*1.2);
      if(units>=.6&&units<=1.5)dots++;
      if(units>=2.35&&units<=3.6)dashes++;
      start=-1;
    }
    const plausible=marks>=6&&dots>0&&dashes>0&&dots+dashes>=marks*.8&&/^[A-Z0-9 ]{3,}$/.test(text);
    return [false,plausible?'Cadência possível a 18 ppm · '+marks+' marcas, sem verificação de integridade.':
      'Sem cadência consistente a 18 ppm no centro do canal.'];
  });
  return out;
}
