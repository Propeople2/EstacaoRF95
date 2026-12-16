const grid=/^[A-R]{2}\d{2}(?:[A-X]{2})?$/;
const call=/^(?=[A-Z0-9/]{3,13}$)(?=.*[A-Z])(?=.*[0-9])[A-Z0-9]+(?:\/[A-Z0-9]+)*$/;
const report=/^(?:R?[+-]\d{2}|RRR|RR73|73)$/;
const field=(name,value)=>'<'+name+':'+String(value).length+'>'+value;

function stationFor(text,mode){
  const words=text.toUpperCase().trim().split(/\s+/);
  const [a,b,c]=words;
  if(mode==='WSPR'){
    if(words.length!==3||!call.test(a)||!grid.test(b)||!/^\d{1,2}$/.test(c))return null;
    return {call:a,grid:b};
  }
  if(a==='CQ'){
    const last=words.at(-1),locator=grid.test(last)?last:'';
    const index=words.length-(locator?2:1);
    if((index!==1&&index!==2)||!call.test(words[index])||
      (index===2&&!/^(?:[A-Z]{1,4}|\d{3})$/.test(b)))return null;
    return {call:words[index],grid:locator};
  }
  const locator=c?.startsWith('R')&&c.length===5?c.slice(1):c||'';
  if(words.length===3&&call.test(a)&&call.test(b)&&(grid.test(locator)||report.test(c)))
    return {call:b,grid:!report.test(c)&&grid.test(locator)?locator:''};
  return null;
}

export function weakAdif(messages,{mode,originUtc,dialMHz,version}){
  const utc=Date.parse(originUtc);
  if(!['FT8','FT4','WSPR'].includes(mode)||!Number.isFinite(utc)||new Date(utc).getUTCFullYear()<1930||
    !Number.isFinite(dialMHz)||dialMHz<=0||dialMHz>6000)
    throw new Error('Informe data/hora UTC da origem e frequência USB válida para o ADIF.');
  const rows=[];
  for(const result of messages){
    const station=stationFor(result.text,mode);
    if(!station||!Number.isFinite(result.audioHz)||!Number.isFinite(result.seconds))continue;
    const epoch=utc+(mode==='WSPR'?0:Math.round(result.seconds*1000));
    const date=new Date(epoch).toISOString();
    const signalMHz=dialMHz+result.audioHz/1e6;
    if(signalMHz<=0||signalMHz>6000)continue;
    const fields=[
      ['QSO_DATE',date.slice(0,10).replaceAll('-','')],['TIME_ON',date.slice(11,19).replaceAll(':','')],
      ['CALL',station.call],['MODE',mode==='FT4'?'MFSK':mode],
      ...(mode==='FT4'?[['SUBMODE','FT4']]:[]),['FREQ',signalMHz.toFixed(6)],['SWL','Y'],['QSO_COMPLETE','N'],
      ...(station.grid?[['GRIDSQUARE',station.grid]]:[]),
      ['COMMENT','RX file: '+(mode==='WSPR'&&Number.isFinite(result.snrDb)?'SNR '+result.snrDb+' dB, ':'')+
        result.text.replace(/[^\x20-\x7e]/g,' ').replace(/[<>]/g,'').slice(0,128)]
    ];
    rows.push(fields.map(([name,value])=>field(name,value)).join(' ')+' <EOR>');
  }
  if(!rows.length)throw new Error('Nenhuma mensagem decodificada identificou um indicativo de origem para o ADIF.');
  const header=[field('ADIF_VER','3.1.5'),field('PROGRAMID','EstacaoRF95'),field('PROGRAMVERSION',version),'<EOH>'];
  return {count:rows.length,skipped:messages.length-rows.length,text:header.join(' ')+'\r\n'+rows.join('\r\n')+'\r\n'};
}
