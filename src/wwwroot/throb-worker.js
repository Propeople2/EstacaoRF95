import {openAudioPcm,audioPcmRange} from './sstv.js';
import {demodulate,wav} from './signal.js';

// Published tone assignments for the original nine-tone THROB alphabet, indexed from 1.
const pairs={
  11:'Z',12:'B',13:'C',14:'D',15:'F',16:'G',17:'H',18:'J',19:'T',
  22:'Y',23:'K',24:'L',25:'N',26:'P',27:' ',28:'M',29:'Q',
  33:'X',34:'R',35:'S',36:'U',37:'I',38:'W',39:'1',
  44:'(',45:'A',46:'shift',47:'2',48:'3',49:'4',
  55:'idle',56:'O',57:'5',58:'6',59:'7',66:')',67:'8',68:'9',69:'0',
  77:'/',78:',',79:'.',88:"'",89:'V',99:'E'
};
const shifted={19:'?',28:'@',37:'=',55:'\n'};

function decode(buffer,speed,hz){
  const rate=8000,pcm=openAudioPcm(buffer,120,2);
  if(![1,2,4].includes(speed)||!Number.isFinite(hz)||hz<200||hz>3500||hz+100>=pcm.rate/2)
    throw Error('Confira a velocidade, o tom e a taxa do arquivo.');
  const {samples}=audioPcmRange(pcm,rate,0,pcm.frames);
  const period=8192/speed,hop=period/16,blocks=Math.floor(samples.length/hop);
  if(blocks<32)throw Error('O trecho deve conter pelo menos dois símbolos completos.');
  // Store complex integrals at hop boundaries so all 16 timing hypotheses reuse the same measurements.
  const re=[],im=[],energy=new Float64Array(blocks+1);
  for(let j=0;j<9;j++){
    const r=new Float64Array(blocks+1),q=new Float64Array(blocks+1);
    const step=2*Math.PI*(hz+(j-4)*(speed===4?16:8))/rate,c=Math.cos(step),s=Math.sin(step);
    let x=1,y=0;
    for(let b=0;b<blocks;b++){
      let u=r[b],v=q[b],e=0;
      for(let k=0;k<hop;k++){
        const sample=samples[b*hop+k],next=x*c-y*s;
        u+=x*sample;v+=y*sample;e+=sample*sample;y=y*c+x*s;x=next;
      }
      r[b+1]=u;q[b+1]=v;if(!j)energy[b+1]=energy[b]+e;
    }
    re.push(r);im.push(q);
  }
  let best=null;
  for(let phase=0;phase<16;phase++){
    let quality=0,text='',shift=false,accepted=0;
    for(let b=phase;b+16<=blocks;b+=16){
      const power=energy[b+16]-energy[b];
      const middle=energy[b+12]-energy[b+4];
      if(middle<1.15*(power-middle)){shift=false;continue;}
      const tones=re.map((r,j)=>({n:j+1,p:(r[b+16]-r[b])**2+(im[j][b+16]-im[j][b])**2})).sort((a,b)=>b.p-a.p);
      const [a,second,third]=tones,dual=second.p>a.p*.25,other=dual?second:a;
      const coherence=2*(a.p+(dual?second.p:0))/(period*power);
      if(power<period*.00002||!(coherence>.48)||(dual?second.p: a.p)<3*third.p){shift=false;continue;}
      const key=Math.min(a.n,other.n)*10+Math.max(a.n,other.n);
      const char=shift?shifted[key]:pairs[key];
      shift=char==='shift';
      if(char&&!shift&&char!=='idle')text+=char;
      accepted++;quality+=coherence**2;
    }
    if(!best||quality>best.quality)best={text,accepted,quality,firstSample:phase*hop};
  }
  return {text:best.text,accepted:best.accepted,firstAudioSecond:best.firstSample/rate,speed,hz};
}
self.onmessage=({data:{buffer,speed,hz,channel}})=>{
  try{
    const input=channel?wav(demodulate({iq:new Int8Array(buffer),rate:channel.rate},channel.sideband,
      {offsetHz:channel.offsetHz,channelWidth:10000,bandwidth:7900})):buffer;
    self.postMessage({result:decode(input,speed,hz)});
  }catch(error){self.postMessage({error:error.message});}
};
