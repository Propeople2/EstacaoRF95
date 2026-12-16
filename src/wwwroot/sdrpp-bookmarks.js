// Native bookmark exchange from the SDR++ Frequency Manager export dialog.
const modes=['FM','WFM','AM','DSB','USB','CW','LSB'];
export function readSdrppBookmarks(text){
  const rows=JSON.parse(text.replace(/^\uFEFF/,'')).bookmarks;
  if(!rows||Array.isArray(rows)||typeof rows!=='object'||!Object.keys(rows).length)
    throw Error('Escolha uma lista exportada pelo Frequency Manager do SDR++.');
  return Object.entries(rows).map(([name,row])=>{
    if(!row||!name.trim()||name.length>42||!Number.isInteger(row.mode)||!modes[row.mode]||
        !Number.isSafeInteger(row.frequency)||row.frequency<1e6||row.frequency>6e9||
        !Number.isSafeInteger(row.bandwidth)||row.bandwidth<200||row.bandwidth>220000)
      throw Error('Canal SDR++ incompatível: '+name);
    return {name,frequency:row.frequency/1e6,mode:modes[row.mode],channelWidth:row.bandwidth};
  });
}
export function sdrppBookmarks(entries,presets){
  const bookmarks=Object.create(null);
  for(const entry of entries.filter(Boolean)){
    const name=entry.name??'',mode=modes.indexOf(entry.mode);
    if(!name.trim()||Object.hasOwn(bookmarks,name)||mode<0)
      throw Error('O SDR++ requer nomes únicos e um modo compatível para cada canal.');
    bookmarks[name]={frequency:Math.round(entry.frequency*1e6),bandwidth:entry.channelWidth||presets[entry.mode],mode};
  }
  if(!Object.keys(bookmarks).length)throw Error('O banco selecionado está vazio.');
  return {bookmarks};
}
