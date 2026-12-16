import {repairColumn} from './rs-column.js';

// ETSI EN 300 401 §5.3.5. Each column in transmission order holds one
// byte from each of 12 shortened RS(204,188) codewords.
const rows=12,dataSize=rows*188,paritySymbols=16;
const packetSize=24,fecPackets=9,blockSize=dataSize+packetSize*fecPackets;

function hasFecHeader(bytes,offset){
  for(let i=0;i<fecPackets;i++){
    const start=offset+i*packetSize;
    if(bytes[start]!==((i<<2)|3)||bytes[start+1]!==254)return false;
  }
  return true;
}

export function* dabPacketFecBlocks(bytes){
  let expected=0;
  for(let parity=dataSize;parity+packetSize*fecPackets<=bytes.length;parity+=packetSize){
    if(!hasFecHeader(bytes,parity))continue;
    const start=parity-dataSize;
    if(start<expected)continue;
    if(start>expected)yield {lost:true,unframed:bytes.subarray(expected,start),start:expected};
    expected=start+blockSize;
    const codewords=new Uint8Array(dataSize+rows*paritySymbols);
    codewords.set(bytes.subarray(start,parity));
    for(let i=0;i<fecPackets;i++){
      const packet=parity+i*packetSize,length=i===8?16:22;
      codewords.set(bytes.subarray(packet+2,packet+2+length),dataSize+i*22);
    }
    let corrected=0;
    try{
      for(let row=0;row<rows;row++)corrected+=repairColumn(codewords,rows,row,paritySymbols,'Bloco FEC DAB irrecuperável.');
      yield {bytes:codewords.subarray(0,dataSize),start,corrected};
    }catch{yield {lost:true,original:bytes.subarray(start,parity),start};}
    parity=expected+dataSize-packetSize;
  }
  if(expected<bytes.length)yield {lost:true,unframed:bytes.subarray(expected),start:expected};
}
