// Classic PCAP 2.4. Preserve each Nordic pseudo-header and the original time precision.
export function readNordicPcap(buffer){
  if(buffer.byteLength<24)throw Error('CabeÃ§alho PCAP incompleto.');
  const view=new DataView(buffer),magic=view.getUint32(0);
  const little=magic===0xd4c3b2a1 || magic===0x4d3cb2a1;
  const nano=magic===0xa1b23c4d || magic===0x4d3cb2a1;
  if(!little && !nano && magic!==0xa1b2c3d4)throw Error('Escolha um arquivo PCAP clÃ¡ssico.');
  const word=offset=>view.getUint32(offset,little);
  if(view.getUint16(4,little)!==2 || view.getUint16(6,little)!==4 || word(20)!==272)
    throw Error('O arquivo precisa ser PCAP 2.4 com enlace Nordic BLE (272).');
  const limit=word(16),records=[];
  for(let pos=24;pos<buffer.byteLength;){
    if(records.length>=50000)throw Error('Limite de 50 mil registros por arquivo.');
    if(pos+16>buffer.byteLength)throw Error('CabeÃ§alho de registro truncado.');
    const fraction=word(pos+4),length=word(pos+8),end=pos+16+length;
    if(!length || length>limit || length!==word(pos+12) || end>buffer.byteLength)
      throw Error('Registro vazio, truncado ou com tamanho incompatÃ­vel.');
    if(fraction>=(nano?1e9:1e6))throw Error('FraÃ§Ã£o de segundo invÃ¡lida.');
    const utc=new Date(word(pos)*1000).toISOString().slice(0,19)+'.'+String(fraction).padStart(nano?9:6,'0')+'Z';
    records.push({start:pos,end,length,utc,measurement:nordicMeasurement(new DataView(buffer,pos+16,length))});
    pos=end;
  }
  if(!records.length)throw Error('O PCAP nÃ£o contÃ©m registros.');
  return records;
}


// Board ID and UART event header in Nordic sniffer protocol versions 1–3.
function nordicMeasurement(data){
  if(data.byteLength<17||data.getUint16(0)===0xbeef)return null;
  const version=data.getUint8(3),id=data.getUint8(6);
  if(version<1||version>3||![2,6].includes(id))return null;
  const size=version===1?data.getUint8(2):data.getUint16(1,true);
  if((version===1&&data.getUint8(1)!==6)||size+7!==data.byteLength||data.getUint8(7)!==10)return null;
  const channel=data.getUint8(9),level=data.getUint8(10);
  if(channel>39||level>127||size<10+4)return null;
  return {version,board:data.getUint8(0),counter:data.getUint16(4,true),channel,rssi:-level,
    crcReportedOk:Boolean(data.getUint8(8)&1)};
}
