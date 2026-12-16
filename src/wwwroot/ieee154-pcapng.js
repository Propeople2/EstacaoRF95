import {ieee154Fcs} from './ieee154.js';

const padded=length=>Math.ceil(length/4)*4;
function block(type,bodyLength){
  const bytes=new Uint8Array(bodyLength+12);
  const view=new DataView(bytes.buffer);
  view.setUint32(0,type,true);
  view.setUint32(4,bytes.length,true);
  view.setUint32(bytes.length-4,bytes.length,true);
  return {bytes,view};
}

export function ieee154PcapNg(frames,selection){
  const {captureUtc,rate,samples,firstSample,endSampleExclusive,offsetInCapture}=selection;
  const time=Date.parse(captureUtc);
  if(!Number.isSafeInteger(time)||time<0||!Number.isInteger(rate)||rate<=0||
    !Number.isSafeInteger(offsetInCapture)||offsetInCapture<0||!Number.isSafeInteger(firstSample)||
    !Number.isSafeInteger(endSampleExclusive)||endSampleExclusive-firstSample!==samples||!frames.length)
    throw new Error('Escolha quadros íntegros de uma captura com horário UTC e intervalo válidos.');

  const comment=new TextEncoder().encode(JSON.stringify(selection));
  if(comment.length>65535)throw new Error('Origem longa demais para o comentário PCAPNG.');
  const section=block(0x0a0d0d0a,16+4+padded(comment.length)+4);
  section.view.setUint32(8,0x1a2b3c4d,true);
  section.view.setUint16(12,1,true);
  section.view.setBigInt64(16,-1n,true);
  section.view.setUint16(24,1,true);
  section.view.setUint16(26,comment.length,true);
  section.bytes.set(comment,28);

  const link=block(1,8);
  link.view.setUint16(8,195,true); // IEEE 802.15.4 with FCS.
  link.view.setUint32(12,127,true);
  const start=BigInt(time)*1000n,frequency=BigInt(rate);
  const packets=frames.map(frame=>{
    const {first,end,bytes}=frame;
    if(!Number.isSafeInteger(first)||!Number.isSafeInteger(end)||first<0||first>=end||end>samples||
      !Array.isArray(bytes)||bytes.length<2||bytes.length>127||
      !bytes.every(byte=>Number.isInteger(byte)&&byte>=0&&byte<=255)||
      ieee154Fcs(bytes.slice(0,-2))!==(bytes.at(-2)|(bytes.at(-1)<<8)))
      throw new Error('O recorte contém um quadro 802.15.4 inválido para PCAPNG.');
    const offset=(BigInt(offsetInCapture)+BigInt(first))*1000000n;
    const timestamp=start+(offset+frequency/2n)/frequency;
    const packet=block(6,20+padded(bytes.length));
    packet.view.setUint32(12,Number(timestamp>>32n),true);
    packet.view.setUint32(16,Number(timestamp&0xffffffffn),true);
    packet.view.setUint32(20,bytes.length,true);
    packet.view.setUint32(24,bytes.length,true);
    packet.bytes.set(bytes,28);
    return packet.bytes;
  });
  return new Blob([section.bytes,link.bytes,...packets],{type:'application/x-pcapng'});
}
