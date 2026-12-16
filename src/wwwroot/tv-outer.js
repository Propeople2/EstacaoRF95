import {repairColumn} from './rs-column.js';

function dispersalMask(length){
  const mask=new Uint8Array(length);
  let register=0xa9;
  for(let n=0;n<length;n++){
    for(let bit=0;bit<8;bit++){
      const feedback=((register>>14)^(register>>13))&1;
      register=((register<<1)|feedback)&32767;
      mask[n]=(mask[n]<<1)|feedback;
    }
  }
  return mask;
}
export class TransportOuter{
  constructor(bytesPerSymbol,resolveSymbolOffset=false){
    this.bytesPerSymbol=bytesPerSymbol;
    this.mask=dispersalMask(204*bytesPerSymbol);
    this.history=new Uint8Array(2245);
    this.seen=0;this.word=null;this.expected=null;
    this.symbolOffset=resolveSymbolOffset?null:0;
    this.probe=null;
  }
  consume(bytes,firstRxSymbol){
    const packets=[],errors=[];
    let warmup=0;
    if(!bytes.byteCount)return {packets,errors,warmup};
    if(this.symbolOffset===null){
      const probe=this.probe??={byteCount:0,firstBit:bytes.firstBit,hex:''};
      if(bytes.firstBit!==probe.firstBit+8*probe.byteCount)throw Error('Descontinuidade nos bytes do canal.');
      probe.byteCount+=bytes.byteCount;
      probe.hex+=bytes.hex;
      // The sync byte survives both energy dispersal and the final byte-interleaver branch.
      // Resolve the two-symbol QPSK/QAM alignment against its original 204-byte cadence.
      const abs=firstRxSymbol*this.bytesPerSymbol+probe.firstBit/8;
      const counts=[0,2].map(symbols=>{
        let seen=0,matches=0;
        const phase=(abs+symbols*this.bytesPerSymbol)%204;
        for(let j=203-phase;j<probe.byteCount&&seen<64;j+=204){
          seen++;
          if(probe.hex.slice(2*j,2*j+2)==='47')matches++;
        }
        return {symbols,seen,matches};
      });
      const aligned=counts.find((c,i)=>c.seen>=8&&c.matches>=.75*c.seen&&c.matches-counts[1-i].matches>=4);
      if(!aligned&&probe.byteCount<64*204)return {packets,errors,warmup};
      this.symbolOffset=aligned?.symbols??0;
      bytes=probe;
      this.probe=null;
    }
    const first=(firstRxSymbol+this.symbolOffset)*this.bytesPerSymbol+bytes.firstBit/8;
    if(this.expected!==null&&first!==this.expected)throw Error('Descontinuidade nos bytes do canal.');
    this.expected=first+bytes.byteCount;
    for(let j=0;j<bytes.byteCount;j++){
      const n=first+j,phase=n%204,branch=n%12;
      this.history[n%2245]=parseInt(bytes.hex.slice(2*j,2*j+2),16);
      if(this.seen++<2244){warmup++;continue;}
      if(!phase)this.word=new Uint8Array(204);
      if(!this.word){warmup++;continue;}
      const value=this.history[(n-(11-branch)*204)%2245];
      if(phase<203){this.word[phase+1]=value^this.mask[n%this.mask.length];continue;}
      this.word[0]=value;
      const position=n-203;
      try{
        const corrected=repairColumn(this.word,1,0,16,'Paridade RS(204,188) inválida.');
        if(this.word[0]!==0x47||!(this.word[3]&0x30))throw Error('Cabeçalho de transporte inválido.');
        packets.push({position,corrected,hex:Array.from(this.word.subarray(0,188),b=>b.toString(16).padStart(2,'0')).join('')});
      }catch(error){errors.push({position,reason:error.message});}
      this.word=null;
    }
    return {packets,errors,warmup};
  }
}
export class OuterQpsk extends TransportOuter{
  constructor(rate,scale=1){
    const bytesPerSymbol={'1/2':12,'2/3':16,'3/4':18,'5/6':20,'7/8':21}[rate];
    if(!bytesPerSymbol)throw Error('Taxa externa 1seg incompatível.');
    super(bytesPerSymbol*scale,scale>1);
  }
}
