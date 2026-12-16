import {frequencyAt} from './spectrum-analyzer.js';

export function readSpectralMask(data){
  const name=typeof data?.name==='string'?data.name.trim():'';
  if(data?.format!=='rf95-mascara-espectral'||data.version!==1||!name||name.length>72||
    !Array.isArray(data.points)||data.points.length<2||data.points.length>64)
    throw new Error('Use uma máscara RF 95 com nome e 2 a 64 pontos.');
  let previous=-Infinity;
  const points=data.points.map(point=>{
    const {offsetHz,limitDbc}=point??{};
    if(!Number.isFinite(offsetHz)||Math.abs(offsetHz)>10e6||offsetHz<=previous||
      !Number.isFinite(limitDbc)||limitDbc< -180||limitDbc>6)
      throw new Error('Os desvios precisam estar em ordem crescente e os limites entre −180 e +6 dBc.');
    previous=offsetHz;
    return {offsetHz,limitDbc};
  });
  return {format:data.format,version:1,name,points};
}

export const exampleSpectralMask=readSpectralMask({format:'rf95-mascara-espectral',version:1,name:'Máscara de bancada',
  points:[{offsetHz:-52000,limitDbc:-42},{offsetHz:-14000,limitDbc:-28},{offsetHz:-4000,limitDbc:0},
    {offsetHz:4000,limitDbc:0},{offsetHz:14000,limitDbc:-28},{offsetHz:52000,limitDbc:-42}]});

export function checkSpectralMask(spectrum,profile,{requestedHz,toleranceHz=2000,marginDb=.5}={}){
  if(spectrum?.scale!=='dBFS'||!spectrum.levels?.length)
    throw new Error('Meça uma FFT na escala dBFS antes de comparar a máscara.');
  if(!Number.isFinite(requestedHz)||!Number.isFinite(toleranceHz)||toleranceHz<spectrum.binHz/2||
    toleranceHz>100000||!Number.isFinite(marginDb)||marginDb<0||marginDb>12)
    throw new Error('Confira a frequência de referência, a tolerância e a margem da máscara.');
  const begin=frequencyAt(spectrum,0),end=frequencyAt(spectrum,spectrum.length-1);
  if(requestedHz-toleranceHz<begin||requestedHz+toleranceHz>end)
    throw new Error('A janela da portadora de referência precisa estar dentro da FFT medida.');
  let peak=-Infinity,reference=-1;
  for(const [index,level] of spectrum.levels.entries()){
    if(!Number.isFinite(level)||Math.abs(frequencyAt(spectrum,index)-requestedHz)>toleranceHz)continue;
    if(level>peak){peak=level;reference=index;}
  }
  if(reference<0)throw new Error('Nenhuma portadora de referência foi medida nesta janela.');
  const background=spectrum.levels.filter((level,index)=>Number.isFinite(level)&&Math.abs(index-reference)>3)
    .sort((a,b)=>a-b);
  if(background.length<8||peak-background[Math.floor(background.length/2)]<10)
    throw new Error('Escolha uma portadora pelo menos 10 dB acima do piso mediano da FFT.');
  const carrierHz=frequencyAt(spectrum,reference),{points}=readSpectralMask(profile);
  const low=points[0].offsetHz,high=points.at(-1).offsetHz;
  let section=1;
  const rows=[];
  for(const [index,level] of spectrum.levels.entries()){
    const hz=frequencyAt(spectrum,index),offset=hz-carrierHz;
    if(offset<low||offset>high)continue;
    while(section<points.length-1&&offset>points[section].offsetHz)section++;
    const [a,b]=[points[section-1],points[section]];
    const ratio=(offset-a.offsetHz)/(b.offsetHz-a.offsetHz);
    const limit=a.limitDbc+ratio*(b.limitDbc-a.limitDbc);
    const dbc=Number.isFinite(level)?level-peak:null;
    const excess=dbc===null?null:dbc-limit;
    rows.push({hz,offset,dbc,limit,excess,violated:excess!==null&&excess>marginDb});
  }
  if(!rows.length)throw new Error('A máscara não contém nenhum bin na janela medida.');
  const measured=rows.filter(row=>row.dbc!==null),violations=rows.filter(row=>row.violated);
  const worst=violations.reduce((largest,row)=>!largest||row.excess>largest.excess?row:largest,null);
  return {rows,carrierHz,carrierDbfs:peak,binHz:spectrum.binHz,marginDb,measured:measured.length,
    violations:violations.length,worst,partial:carrierHz+low<begin||carrierHz+high>end||measured.length<rows.length};
}
