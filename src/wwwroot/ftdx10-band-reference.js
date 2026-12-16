// Yaesu FTDX10 operating manual, pp. 73, 77 and 115.
// Frequencies are integer Hz. These are receiver limits and manual references.
export const ftdx10Regions={general:'Geral',us:'Estados Unidos',uk:'Reino Unido'};
const us60=[5332000,5348000,5358500,5373000,5405000];
const uk60=[5260000,5280000,5290000,5368000,5373000,5400000,5405000];
const alaska=5167500;

export function ftdx10Memories(region){
  const frequencies=region==='us'?[...us60,...us60]:region==='uk'?uk60:[];
  const presets=frequencies.map((hz,index)=>({hz,mode:region==='us'&&index>=us60.length?'CW':'USB',
    label:'5-'+String(index+1).padStart(2,'0')}));
  if(region==='us')presets.push({hz:alaska,mode:'USB',label:'Alasca · referência de emergência'});
  return presets;
}

export function ftdx10BandReference(region,hz,mode,sourceLimits){
  if(!Object.hasOwn(ftdx10Regions,region)||!Number.isSafeInteger(hz)||hz<1||hz>6e9)return null;
  const receive=hz>=30000&&hz<=75000000;
  const source=hz>=Math.round(sourceLimits[0]*1e6)&&hz<=Math.round(sourceLimits[1]*1e6);
  const memory=ftdx10Memories(region).find(item=>item.hz===hz&&item.mode===mode);
  let tx;
  if(hz===alaska)tx=region==='us'&&mode==='USB'?'Canal de emergência do Alasca no manual':'Fora da referência desta variante/modo';
  else if(hz>=5000000&&hz<6000000)tx=memory?'Memória de 5 MHz do manual':'Sem memória de 5 MHz para esta frequência e modo';
  else if(hz>=70000000&&hz<=70500000)tx=region==='uk'?'Faixa de 70 MHz da variante UK':'Faixa de 70 MHz exclusiva da variante UK';
  else if(hz>=1800000&&hz<=54000000)tx='Envelope HF/50 MHz · somente bandas amadoras';
  else tx='Fora do envelope do manual';
  return {receive,source,tx};
}
