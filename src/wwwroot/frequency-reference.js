import {analyzeSpectrum,frequencyAt} from './spectrum-analyzer.js';

export function measureReference(capture,{referenceHz,toleranceHz,position=0}){
  if(!Number.isFinite(referenceHz)||referenceHz<1e6||referenceHz>6e9||
    !Number.isFinite(toleranceHz)||toleranceHz<10||toleranceHz>20000)
    throw new Error('Informe uma referência em MHz e uma tolerância entre 10 e 20.000 Hz.');
  const spectrum=analyzeSpectrum(capture,{size:16384,windows:8,windowId:'hann',
    detector:'average',units:'spectrum',position});
  const {levels,length,binHz}=spectrum;
  if(toleranceHz<binHz/2)throw new Error('A tolerância é menor que meio bin. Reduza a taxa de amostragem ou amplie a tolerância.');
  const first=frequencyAt(spectrum,0),last=frequencyAt(spectrum,length-1);
  if(referenceHz-toleranceHz<first||referenceHz+toleranceHz>last)
    throw new Error('A janela de busca fica fora do I/Q. Refaça a captura com a referência dentro da faixa.');
  const low=Math.max(2,Math.ceil((referenceHz-toleranceHz-first)/binHz));
  const high=Math.min(length-3,Math.floor((referenceHz+toleranceHz-first)/binHz));
  const candidates=[];
  for(let bin=low;bin<=high;bin++){
    if(Math.abs(bin-length/2)<=2||!Number.isFinite(levels[bin]))continue;
    if(levels[bin]>levels[bin-1]&&levels[bin]>=levels[bin+1])candidates.push(bin);
  }
  candidates.sort((a,b)=>levels[b]-levels[a]);
  const [peak,second]=candidates;
  if(peak==null)throw new Error('Nenhum pico isolado nessa janela. Desloque a referência do centro I/Q ou amplie a tolerância.');
  const floorFirst=Math.max(0,Math.min(low,peak-32));
  const noise=levels.slice(floorFirst,Math.min(length,Math.max(high+1,peak+33)))
    .filter((level,index)=>{
      const bin=floorFirst+index;
      return Number.isFinite(level)&&Math.abs(bin-peak)>3&&Math.abs(bin-length/2)>2;
    }).sort((a,b)=>a-b);
  const floor=noise[Math.floor(noise.length/2)];
  if(!Number.isFinite(floor)||levels[peak]-floor<12)
    throw new Error('O pico precisa ficar pelo menos 12 dB acima do piso mediano para servir de referência.');
  if(second!=null&&levels[peak]-levels[second]<6)
    throw new Error('Dois picos semelhantes na janela. Reduza a tolerância para isolar a referência.');
  const a=levels[peak-1],b=levels[peak],c=levels[peak+1];
  const curvature=a-2*b+c;
  const fractional=Number.isFinite(a)&&Number.isFinite(c)&&curvature<0?Math.max(-.5,Math.min(.5,(a-c)/(2*curvature))):0;
  const observedHz=frequencyAt(spectrum,peak+fractional);
  const errorHz=observedHz-referenceHz;
  return {referenceHz,toleranceHz,observedHz,errorHz,errorPpm:errorHz/referenceHz*1e6,
    marginDb:levels[peak]-floor,binHz,spectrum};
}
