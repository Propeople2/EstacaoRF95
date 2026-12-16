export function namedCapture(name){
  const gqrx=/^gqrx_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})_(\d{1,10})_(\d{1,8})_fc\.(?:raw|sigmf-data)$/i.exec(name);
  if(gqrx){
    const [,year,month,day,hour,minute,second,frequencyHz,rate]=gqrx;
    const stamp=year+'-'+month+'-'+day+'T'+hour+':'+minute+':'+second+'.000Z';
    const time=new Date(stamp);
    if(!Number.isFinite(time.valueOf())||time.toISOString()!==stamp)throw new Error('A data UTC no nome Gqrx é inválida.');
    return {source:'Gqrx · I/Q',frequency:Number(frequencyHz)/1e6,rate:Number(rate),time:stamp,format:'cf32_le'};
  }
  const sdrpp=/^baseband_(\d{1,10})Hz_\d{2}-\d{2}-\d{2}_\d{2}-\d{2}-\d{4}\.wav$/i.exec(name);
  if(sdrpp)return {source:'SDR++ · WAV I/Q',frequency:Number(sdrpp[1])/1e6};
  const standard=name.match(/(?:_|^)(\d+(?:\.\d+)?)M(?:Hz)?_(\d+(?:\.\d+)?)k(?:SPS)?\./i);
  return standard?{frequency:Number(standard[1]),rate:Math.round(Number(standard[2])*1000)}:null;
}
