import {compositeColorDecoder,compositeColorProfiles} from './composite-color.js';

export const videoStandards={
  '525':{lineUs:63.5555,fieldLines:262.5,visible:240,blankLines:13,activeStartUs:9.4,activeUs:52.6},
  '625':{lineUs:64,fieldLines:312.5,visible:288,blankLines:15,activeStartUs:10.35,activeUs:52},
};

function quantileBin(histogram,count,fraction){
  const rank=Math.floor(count*fraction);
  let total=0;
  for(let i=0;i<histogram.length;i++){
    total+=histogram[i];
    if(total>rank)return i;
  }
  return histogram.length-1;
}

export function decodeCompositeVideo(samples,{rate,standard='625',field=1,skip=null,invert=false,width=480,previewCount=1,
  ntscColor=false,colorMode=ntscColor?'ntsc':'mono',hue=0,saturation=100,setup=0}={}){
  const profile=videoStandards[standard];
  if(!Object.hasOwn(videoStandards,standard)||!(samples instanceof Int8Array)||
    !Number.isInteger(rate)||rate<8e6||rate>24e6||samples.length<150000||samples.length>24e6||
    ![320,480,640].includes(width)||!Number.isInteger(field)||field<1||field>100||
    !Number.isInteger(previewCount)||previewCount<1||previewCount>16||
    (skip!==null&&(!Number.isInteger(skip)||skip<0||skip>30)))
    throw new Error('Use vídeo composto bruto de 8 bits, 8 a 24 MS/s e um campo válido.');
  const colorEnabled=colorMode!=='mono';
  if(colorEnabled&&(!Object.hasOwn(compositeColorProfiles,colorMode)||
    compositeColorProfiles[colorMode].standard!==standard||rate<12e6||!Number.isFinite(hue)||Math.abs(hue)>180||
    !Number.isFinite(saturation)||saturation<0||saturation>150||![0,7.5].includes(setup)))
    throw new Error('A cor NTSC usa 525 linhas. PAL usa a cadência selecionada para a variante. Confira padrão, 12 MS/s ou mais e controles de cor.');
  const microseconds=rate/1e6;
  const line=profile.lineUs*microseconds,half=line/2;
  const sample=i=>invert?Math.min(127,-samples[i]):samples[i];
  const histogram=new Uint32Array(256);
  for(let i=0;i<samples.length;i++)histogram[128+sample(i)]++;
  const sync=quantileBin(histogram,samples.length,.023)-128,black=quantileBin(histogram,samples.length,.13)-128;
  if(black-sync<10)throw new Error('Sem contraste entre pulso de sincronismo e patamar de preto.');
  const threshold=sync+.43*(black-sync);
  const white=Math.min(127,black+(black-sync)*2.5);
  const horizontal=[],vertical=[];
  let start=-1,group=[];
  function finishVertical(){
    if(group.length>=4)vertical.push({first:group[0],last:group.at(-1),pulses:group.length});
    group=[];
  }
  for(let index=0;index<=samples.length;index++){
    const low=index<samples.length&&sample(index)<threshold;
    if(low){
      if(start<0)start=index;
      continue;
    }
    if(start<0)continue;
    const duration=(index-start)/microseconds;
    if(duration>=3.5&&duration<=6.3)horizontal.push(start);
    if(duration>=22&&duration<=31){
      const gap=start-(group.at(-1)??start-half);
      if(Math.abs(gap-half)>half*.08)finishVertical();
      group.push(start);
    }
    start=-1;
  }
  finishVertical();
  if(!vertical.length)throw new Error('Nenhum grupo de sincronismo vertical encontrado.');
  const blank=skip??profile.blankLines;
  const fields=[];
  let cursor=0;
  for(const marker of vertical){
    while(cursor<horizontal.length&&horizontal[cursor]<=marker.last+half)cursor++;
    const begin=cursor+blank,end=begin+profile.visible;
    if(end>=horizontal.length||horizontal[begin]-marker.last>line*(blank+7))continue;
    const lines=horizontal.slice(begin,end+1);
    const measured=(lines.at(-1)-lines[0])/profile.visible;
    if(Math.abs(measured-line)>line*.003)continue;
    const deviations=lines.slice(1).map((value,index)=>value-lines[index]-line);
    if(deviations.some(value=>Math.abs(value)>line*.05))continue;
    const rms=Math.sqrt(deviations.reduce((sum,value)=>sum+value*value,0)/deviations.length);
    fields.push({start:lines[0],syncStart:marker.first,end:lines.at(-1),pulses:marker.pulses,
      jitterUs:rms/microseconds,lineUs:measured/microseconds,lines});
  }
  if(!fields.length)throw new Error('O arquivo não tem um campo completo na cadência selecionada.');
  const selected=fields[field-1];
  if(!selected)throw new Error('O campo pedido não está completo no arquivo.');
  const height=profile.visible;
  const gain=255/Math.max(1,white-black),active=profile.activeUs*microseconds,
    porch=profile.activeStartUs*microseconds;
  const decodeColor=colorEnabled?compositeColorDecoder(rate,colorMode,{hue,saturation,setup,
    activeStartUs:profile.activeStartUs,activeUs:profile.activeUs}):null;
  function drawField(item){
    const pixels=new Uint8ClampedArray(width*height*4);
    const burst=decodeColor?.prepare(sample,item.lines.slice(0,height));
    let colorLines=0;
    for(let row=0;row<height;row++){
      if(decodeColor?.decodeLine(sample,burst,row,width,pixels,row*width*4)){colorLines++;continue;}
      const x0=item.lines[row]+porch;
      for(let column=0;column<width;column++){
        const index=Math.round(x0+(column+.5)*active/width);
        const level=(sample(index)-black)*gain,pixel=(row*width+column)*4;
        pixels[pixel]=pixels[pixel+1]=pixels[pixel+2]=level;
        pixels[pixel+3]=255;
      }
    }
    return {pixels,colorLines};
  }
  const preview=fields.slice(field-1,field-1+previewCount).map(item=>({
    milliseconds:1000*(item.start-selected.start)/rate,...drawField(item),
  }));
  return {width,height,pixels:preview[0].pixels,preview,rate,standard,field,blank,sync,black,white,
    ntscColor:colorMode==='ntsc',colorMode,colorLines:preview[0].colorLines,
    fieldDuration:profile.fieldLines*profile.lineUs/1000,
    fields:fields.map(({lines,...item})=>item)};
}

export function detectFmVideo(iq,{rate,offsetHz=0}){
  if(!(iq instanceof Int8Array)||iq.length%2!==0||iq.length<400000||iq.length>16e6||
    !Number.isInteger(rate)||rate<12e6||rate>20e6||!Number.isFinite(offsetHz)||Math.abs(offsetHz)>rate*.35)
    throw new Error('Use I/Q de 12 a 20 MS/s, pelo menos 200 mil pares e um desvio dentro dos 70% centrais.');
  const tau=2*Math.PI,roll=tau*offsetHz/rate,scale=32767/Math.PI;
  const values=new Int16Array(iq.length/2-1),histogram=new Uint32Array(2048);
  let previousI=iq[0],previousQ=iq[1],weak=0,edge=0;
  for(let i=0;i<values.length;i++){
    const re=iq[2*i+2],im=iq[2*i+3];
    const raw=Math.atan2(im*previousI-re*previousQ,re*previousI+im*previousQ);
    let angle=raw-roll;
    if(angle>Math.PI)angle-=tau;
    if(angle<-Math.PI)angle+=tau;
    if(re*re+im*im<64)weak++;
    if(Math.abs(raw)>.45*tau)edge++;
    const value=Math.round(angle*scale);
    values[i]=value;
    histogram[(value+32768)>>5]++;
    previousI=re;previousQ=im;
  }
  if(weak>values.length*.04)throw new Error('A portadora tem amplitude insuficiente em parte do I/Q.');
  if(edge>values.length*.025)throw new Error('A excursão se aproxima da borda de Nyquist. Recentre a portadora ou aumente a taxa.');
  const first=quantileBin(histogram,values.length,.01)*32-32768;
  const last=quantileBin(histogram,values.length,.99)*32-32768+31;
  const spanHz=(last-first)*rate/(scale*tau);
  if(spanHz<75000)throw new Error('A portadora não apresenta excursão suficiente para vídeo composto.');
  const samples=Int8Array.from(values,value=>Math.max(-128,Math.min(127,Math.round(230*(value-first)/(last-first)-115))));
  return {samples,spanHz,offsetHz,weakPercent:100*weak/values.length,edgePercent:100*edge/values.length};
}

export function weaveCompositeFields(result,index=0,reverse=false){
  const {rate,standard,width,height,field,fields,preview}=result;
  const a=preview[index],b=preview[index+1],first=fields[field-1+index],second=fields[field+index];
  if(!a||!b||!first||!second)throw new Error('Selecione dois campos consecutivos para montar um quadro.');
  const line=(first.lineUs+second.lineUs)/2*rate/1e6;
  const period=videoStandards[standard].fieldLines,spacing=(second.start-first.start)/line;
  if(Math.abs(spacing-period)>.15)
    throw new Error('Os dois campos não têm a separação esperada de um par entrelaçado.');
  const stride=4*width,pixels=new Uint8ClampedArray(stride*height*2);
  const top=reverse?b:a,bottom=reverse?a:b;
  for(let row=0;row<height;row++){
    const start=row*stride,end=start+stride;
    pixels.set(top.pixels.subarray(start,end),start*2);
    pixels.set(bottom.pixels.subarray(start,end),start*2+stride);
  }
  return {pixels,width,height:height*2,firstField:field+index,secondField:field+index+1,reverse,
    fieldSeparation:spacing};
}

export function exampleCompositeVideo(rate,standard,fieldCount=2,color=false){
  const profile=videoStandards[standard];
  const period=profile.lineUs*rate/1e6,half=period/2;
  const fieldSize=profile.fieldLines*period,leader=Math.round(period*2);
  const samples=new Int8Array(Math.ceil(leader+fieldSize*fieldCount+period*3));
  const palette=[[1,1,1],[.75,.75,0],[0,.75,.75],[0,.75,0],[.75,0,.75],[.75,0,0],[0,0,.75],[0,0,0]]
    .map(([r,g,b])=>{
      const y=.299*r+.587*g+.114*b;
      return {y,u:.493*(b-y),v:.877*(r-y)};
    });
  const colorProfile=color?compositeColorProfiles[color===true?'ntsc':color]:null;
  const phaseStep=2*Math.PI*(colorProfile?.carrier??0)/rate;
  samples.fill(color?-32:-22);
  for(let field=0;field<fieldCount;field++){
    const origin=leader+field*fieldSize;
    const framePhase=fieldCount===2?field*.24:2*Math.PI*field/fieldCount;
    for(let index=0;index<6;index++){
      const start=Math.round(origin+index*half);
      samples.fill(color?-82:-70,start,Math.round(start+26.5*rate/1e6));
    }
    for(let row=0;row<profile.fieldLines-4;row++){
      const line=origin+4*period+row*period,start=Math.round(line);
      samples.fill(color?-82:-70,start,Math.round(line+4.7*rate/1e6));
      const sign=colorProfile?.pal&&(row+field)%2?-1:1;
      if(color){
        const burstStart=Math.round(line+(colorProfile.startBurst-.2)*rate/1e6);
        const burstEnd=Math.round(line+(colorProfile.endBurst+.24)*rate/1e6);
        for(let index=burstStart;index<burstEnd;index++){
          const phase=index*phaseStep+.31;
          const burst=colorProfile.pal?(-Math.sin(phase)+sign*Math.cos(phase))*Math.SQRT1_2:-Math.sin(phase);
          samples[index]=Math.round(-32+24*burst);
        }
      }
      const y=row-profile.blankLines;
      if(y<0||y>=profile.visible)continue;
      const from=Math.round(line+profile.activeStartUs*rate/1e6),count=Math.floor(profile.activeUs*rate/1e6);
      for(let x=0;x<count;x++){
        const band=Math.min(7,Math.floor(8*x/count));
        const grid=y%48<2||x%(Math.floor(count/8))<2;
        const curve=Math.abs(y-profile.visible*(.5+.27*Math.sin(x/count*6.28+framePhase)))<3;
        if(color){
          const {y:level,u,v}=palette[band],phase=(from+x)*phaseStep+.31;
          samples[from+x]=Math.max(-128,Math.min(127,Math.round(-32+125*(level+u*Math.sin(phase)+sign*v*Math.cos(phase)))));
        }else samples[from+x]=grid?69:curve?98:-12+band*14;
      }
    }
  }
  return samples;
}
