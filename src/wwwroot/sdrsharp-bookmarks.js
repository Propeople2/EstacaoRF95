const modes=['NFM','WFM','AM','DSB','USB','LSB','CW'];

export function readSharpBookmarks(text){
  if(/<!DOCTYPE/i.test(text))throw Error('Arquivo SDR# com DTD incompatível.');
  const doc=new DOMParser().parseFromString(text,'application/xml');
  const root=doc.documentElement;
  if(root.nodeName!=='ArrayOfMemoryEntry'||!root.children.length)
    throw Error('Escolha um banco Frequencies.xml do SDR#.');
  return Array.from(root.children,row=>{
    if(row.nodeName!=='MemoryEntry')throw Error('Registro SDR# incompatível.');
    const fields=new Map();
    for(const child of row.children){
      if(child.children.length||fields.has(child.nodeName))throw Error('Campo SDR# ambíguo.');
      fields.set(child.nodeName,child.textContent.trim());
    }
    const name=fields.get('Name'),mode=fields.get('DetectorType');
    const hz=fields.get('Frequency'),width=fields.get('FilterBandwidth');
    if(!name||name.length>42||!modes.includes(mode)||!/^\d+$/.test(hz)||!/^\d+$/.test(width)||
      Number(hz)<1e6||Number(hz)>6e9||Number(width)<200||Number(width)>220000)
      throw Error('Canal SDR# incompatível: '+(name||'sem nome'));
    if(!/^[+-]?0+$/.test(fields.get('Shift')??'0'))throw Error('O canal SDR# usa deslocamento de conversor. Importe um canal com Shift zero.');
    const favourite=fields.get('IsFavourite')??'false';
    if(!['false','true','0','1'].includes(favourite))throw Error('Indicador de favorito SDR# inválido.');
    const sharpFavourite=favourite==='true'||favourite==='1';
    const sharpGroup=fields.get('GroupName')??'Estação RF 95';
    return {name,sharpFavourite,sharpGroup,frequency:Number(hz)/1e6,mode:mode==='NFM'?'FM':mode,channelWidth:Number(width)};
  });
}

export function writeSharpBookmarks(entries,presets){
  const doc=document.implementation.createDocument(null,'ArrayOfMemoryEntry');
  for(const entry of entries.filter(Boolean)){
    const mode=entry.mode==='FM'?'NFM':entry.mode;
    if(!modes.includes(mode))throw Error('Modo incompatível com SDR#.');
    const row=doc.createElement('MemoryEntry');
    const fields={IsFavourite:entry.sharpFavourite===true,Name:entry.name,GroupName:entry.sharpGroup??'Estação RF 95',Frequency:Math.round(entry.frequency*1e6),
      DetectorType:mode,Shift:0,FilterBandwidth:entry.channelWidth||presets[entry.mode]};
    for(const [key,value] of Object.entries(fields)){
      const child=doc.createElement(key);
      child.textContent=String(value);
      row.append(child);
    }
    doc.documentElement.append(row);
  }
  if(!doc.documentElement.children.length)throw Error('O banco selecionado está vazio.');
  return '<?xml version="1.0" encoding="utf-8"?>\n'+new XMLSerializer().serializeToString(doc);
}
