const modes=new Map([
  ['AM','AM'],['AM-Sync','SAM'],['USB','USB'],['LSB','LSB'],['CW-U','CW'],['CW-L','CW-R'],['Narrow FM','FM'],
  ['WFM (mono)','WFM'],['WFM (stereo)','WFM']
]);

const defaultTag={name:'Untagged',color:'#c0c0c0'};
export function validGqrxTags(tags){
  return Array.isArray(tags)&&tags.length>0&&tags.every(t=>typeof t?.name==='string'&&t.name.trim()===t.name&&
    t.name.length>0&&!t.name.startsWith('#')&&!/[;,\r\n]/.test(t.name)&&/^#[0-9a-f]{6}$/i.test(t.color));
}
export function readGqrxBookmarks(text){
  const entries=[],colors=new Map();
  let channels=false;
  for(const [index,line] of text.replace(/^\uFEFF/,'').split(/\r?\n/).entries()){
    const trimmed=line.trim();
    if(!trimmed){channels=true;continue;}
    if(trimmed.startsWith('#'))continue;
    const cells=trimmed.split(';').map(field=>field.trim());
    if(!channels && cells.length===2){
      const [name,color]=cells;
      if(!validGqrxTags([{name,color}]))throw Error('Etiqueta Gqrx inválida na linha '+(index+1)+'.');
      colors.set(name,color.toLowerCase());
      continue;
    }
    if(!channels || cells.length!==5)throw Error('Formato Gqrx inválido na linha '+(index+1)+'.');
    const [hz,name,modulation,width]=cells;
    const mode=modes.get(modulation);
    if(!mode)throw Error('Modo Gqrx sem equivalente na linha '+(index+1)+': '+modulation);
    if(!/^\d+$/.test(hz)||Number(hz)<1e6||Number(hz)>6e9||!/^\d+$/.test(width)||
      Number(width)<200||Number(width)>220000||name.length>42)
      throw Error('Frequência, largura ou nome incompatível na linha '+(index+1)+'.');
    const gqrxTags=cells[4].split(',').map(tag=>tag.trim()||defaultTag.name).map(name=>({name,color:colors.get(name)??defaultTag.color}));
    if(!validGqrxTags(gqrxTags))throw Error('Etiqueta Gqrx inválida na linha '+(index+1)+'.');
    entries.push({frequency:Number(hz)/1e6,name,mode,channelWidth:Number(width),gqrxTags,
      ...(mode==='WFM'?{fmStereo:modulation==='WFM (stereo)'}:{})});
  }
  if(!entries.length)throw Error('Nenhum canal Gqrx no arquivo.');
  return entries;
}

export function writeGqrxBookmarks(entries,presets){
  const lines=[],colors=new Map();
  for(const entry of entries){
    if(!entry)continue;
    const modulation=entry.mode==='WFM'?(entry.fmStereo?'WFM (stereo)':'WFM (mono)'):
      [...modes].find(([,mode])=>mode===entry.mode)?.[0];
    if(!modulation||/[;\r\n]/.test(entry.name??''))throw Error('Nome ou modo sem equivalente no Gqrx: '+(entry.name||entry.mode));
    const tags=entry.gqrxTags??[defaultTag];
    if(!validGqrxTags(tags))throw Error('Etiquetas de canal Gqrx inválidas.');
    for(const {name,color} of tags){
      if(colors.has(name)&&colors.get(name)!==color.toLowerCase())throw Error('Cores diferentes para a mesma etiqueta Gqrx: '+name);
      colors.set(name,color.toLowerCase());
    }
    lines.push([Math.round(entry.frequency*1e6),entry.name??'',modulation,entry.channelWidth||presets[entry.mode],tags.map(t=>t.name).join(',')].join('; '));
  }
  if(!lines.length)throw Error('O banco selecionado está vazio.');
  lines.unshift('# Gqrx bookmarks',...[...colors].map(([name,color])=>name+'; '+color),'','# Frequency; Name; Modulation; Bandwidth; Tags');
  return lines.join('\n')+'\n';
}
