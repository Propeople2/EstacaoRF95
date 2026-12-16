import {audioFrequency} from './sstv.js';

const rate=12000;
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));

function findPhasing(frequency,first,period,invert){
  const end=Math.min(frequency.length,first+120*rate);
  const step=6;
  let run=NaN,runStart=first,blackFraction=0;
  const ticks=[];
  const finish=()=>ticks.length>=8?{first:Math.round(ticks.at(-1)+period),lines:ticks.length,ticks}:null;
  for(let i=first;i<end;i+=step){
    const hertz=frequency[i];
    const level=hertz>=1325&&hertz<1640?Number(invert):
      hertz>2160&&hertz<=2475?Number(!invert):-1;
    if(level===run)continue;
    const fraction=(i-runStart)/period;
    if(run===0)blackFraction=fraction;
    if(run===1){
      const pulse=fraction>=.033&&fraction<=.072||fraction>=.46&&fraction<=.54;
      if(pulse){
        const last=ticks.at(-1),gap=last===undefined?0:(runStart-last)/period;
        if(gap<.988||gap>1.012||blackFraction+fraction<.94){
          const sync=finish();
          if(sync)return sync;
          ticks.length=0;
        }
        ticks.push(runStart);
      }
      blackFraction=0;
    }
    if(ticks.length&&i-ticks.at(-1)>period*1.64){
      const sync=finish();
      if(sync)return sync;
      ticks.length=0;
    }
    run=level;runStart=i;
  }
  return finish();
}

function phasingClock(ticks,nominal){
  if(ticks.length<12)return null;
  const origin=ticks.reduce((sum,value)=>sum+value,0)/ticks.length;
  const mid=(ticks.length-1)/2;
  let numerator=0,denominator=0;
  for(const [index,value] of ticks.entries()){
    const x=index-mid;
    numerator+=x*(value-origin);denominator+=x*x;
  }
  const period=numerator/denominator;
  const residual=Math.sqrt(ticks.reduce((sum,value,index)=>sum+(value-origin-(index-mid)*period)**2,0)/ticks.length);
  const ppm=(period/nominal-1)*1e6;
  if(Math.abs(ppm)>1000||residual>9)return null;
  return {period,ppm,residualMs:1000*residual/rate,first:Math.round(origin+(ticks.length-mid)*period)};
}

export function decodeFax(audio,{lpm=120,ioc=576,start=0,phase=0,ppm=0,invert=false,auto=false,autoClock=false}={}){
  if(![60,90,120,240].includes(lpm)||![288,576].includes(ioc)||!Number.isFinite(start)||start<0||
    !Number.isFinite(phase)||Math.abs(phase)>50||!Number.isFinite(ppm)||Math.abs(ppm)>1000)
    throw new Error('Confira velocidade, índice, início, fase e ajuste de relógio.');
  const width=Math.round(Math.PI*ioc);
  const nominal=rate*60/lpm,requested=nominal*(1+ppm/1e6);
  const offset=Math.round(start*rate);
  if(audio.length-offset<2*requested)
    throw new Error('O áudio precisa ter pelo menos duas linhas completas após o início indicado.');
  const frequency=audioFrequency(audio);
  const sync=auto||autoClock?findPhasing(frequency,offset,requested,invert):null;
  if((auto||autoClock)&&!sync)throw new Error('Sincronismo WEFAX não localizado. Confira as linhas por minuto ou use o início manual.');
  const clock=sync?phasingClock(sync.ticks,nominal):null;
  if(autoClock&&!clock)throw new Error('O preâmbulo não forneceu pelo menos 12 linhas estáveis dentro de ±1.000 ppm.');
  const samplesPerLine=autoClock?clock.period:requested;
  const first=autoClock?clock.first:sync?.first??offset;
  const height=Math.min(2400,Math.floor((audio.length-first)/samplesPerLine));
  if(height<2)throw new Error('O áudio precisa ter pelo menos duas linhas completas após o início indicado.');
  const pixels=new Uint8ClampedArray(width*height*4);
  const shift=Math.round(phase*width/100);
  let valid=0;
  for(let row=0;row<height;row++){
    const origin=first+row*samplesPerLine;
    for(let column=0;column<width;column++){
      const x=(column+shift+width)%width;
      const index=Math.round(origin+(x+.5)*samplesPerLine/width);
      const value=frequency[index];
      const acceptable=Number.isFinite(value)&&value>=1325&&value<=2475;
      if(acceptable)valid++;
      const level=acceptable?clamp(Math.round((value-1500)*255/800),0,255):128;
      const pixel=(row*width+column)*4;
      pixels[pixel]=pixels[pixel+1]=pixels[pixel+2]=invert?255-level:level;
      pixels[pixel+3]=255;
    }
  }
  const validFraction=valid/(width*height);
  if(validFraction<.5)throw new Error('O trecho tem poucos tons úteis de rádiofax. Confira o áudio e o início.');
  return {width,height,pixels,validFraction,lpm,ioc,start:first/rate,phase,ppm:autoClock?clock.ppm:ppm,
    syncLines:sync?.lines??0,clockPpm:clock?.ppm??null,clockResidualMs:clock?.residualMs??null,autoClock};
}

export function faxExample(withPhasing=false,clockPpm=0){
  const width=240,rows=128,lineSamples=rate/2*(1+clockPpm/1e6);
  const leader=withPhasing?Math.round(rate*.37):0, phasing=withPhasing?Math.round(60*lineSamples):0;
  const audio=new Float32Array(leader+phasing+Math.round(rows*lineSamples));
  let phase=0;
  for(let i=0;i<phasing;i++){
    const hertz=i%lineSamples<.05*lineSamples?2300:1500;
    audio[leader+i]=.62*Math.sin(phase);
    phase=(phase+2*Math.PI*hertz/rate)%(2*Math.PI);
  }
  for(let y=0;y<rows;y++){
    for(let x=0;x<width;x++){
      const grid=x%30<2||y%24<2;
      const curve=Math.abs(y-(62+30*Math.sin(x*.035)))<2||Math.abs(y-(76+22*Math.sin(x*.025)))<2;
      const level=x<12?0:curve ? .08 : grid ? .65 : .94;
      const step=2*Math.PI*(1500+level*800)/rate;
      const first=leader+phasing+Math.round((y+x/width)*lineSamples);
      const end=leader+phasing+Math.round((y+(x+1)/width)*lineSamples);
      for(let sample=first;sample<end;sample++){
        audio[sample]=.62*Math.sin(phase);
        phase=(phase+step)%(2*Math.PI);
      }
    }
  }
  return audio;
}
