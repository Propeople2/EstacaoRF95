// ETSI EN 300 401, FIB and FIG 1/0, 1/1 and 1/5.
export const maxFibBytes=32*32768;
const utf8=new TextDecoder('utf-8',{fatal:true});

export function readDabLabel(chars,charset,trimEnd=true){
  if(charset===15){
    try{
      const value=utf8.decode(chars);
      if(!/[\u0000-\u001f\u007f-\u009f]/u.test(value))return trimEnd?value.trimEnd():value;
    }catch{/* Incomplete or invalid UTF-8 label. */}
  }
  if(charset===0 && chars.every(x=>x>=32 && x<=126 && ![36,92,94,96,123,124,125,126].includes(x))){
    const value=String.fromCharCode(...chars);
    return trimEnd?value.trimEnd():value;
  }
  return null;
}

function validCrc(block){
  let crc=0xffff;
  for(const octet of block.subarray(0,30)){
    crc^=octet<<8;
    for(let i=0;i<8;i++)crc=((crc<<1)^((crc&0x8000)?0x1021:0))&0xffff;
  }
  return (crc^0xffff)===(block[30]<<8|block[31]);
}

export function readFib(bytes){
  if(!bytes.length||bytes.length%32||bytes.length>maxFibBytes)
    throw Error('Use blocos FIB completos de 32 bytes, até 1 MiB.');
  const labels=new Map();
  let invalidCrc=0,malformed=0,unsupported=0;
  for(let start=0;start<bytes.length;start+=32){
    const block=bytes.subarray(start,start+32);
    if(!validCrc(block)){invalidCrc++;continue;}
    const pending=[];
    let skipped=0,valid=true;
    for(let p=0;p<30 && block[p]!==255;){
      const header=block[p++],len=header&31,end=p+len;
      if(!len||end>30){valid=false;break;}
      const extension=block[p]&7;
      if(header>>5===1 && !(block[p]&8) && [0,1,5].includes(extension)){
        const idSize=extension===5?4:2;
        if(len!==19+idSize){valid=false;break;}
        const first=p+1+idSize;
        const label=readDabLabel(block.subarray(first,first+16),block[p]>>4);
        if(label===null)skipped++;
        else{
          const kind=extension===5?'Serviço de dados':extension===1?'Serviço':'Ensemble';
          let id=0;
          for(const octet of block.subarray(p+1,first))id=id*256+octet;
          pending.push({kind,id,label,offset:start});
        }
      }
      p=end;
    }
    if(!valid){malformed++;continue;}
    unsupported+=skipped;
    for(const label of pending)labels.set(label.kind+'/'+label.id,label);
  }
  return {blocks:bytes.length/32,invalidCrc,malformed,unsupported,labels:[...labels.values()]};
}
