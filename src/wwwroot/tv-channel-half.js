// Masks per input bit: bit 1 selects X parity, bit 0 selects Y.
const puncture={'1/2':[3],'2/3':[3,1],'3/4':[3,1,2],'5/6':[3,1,2,1,2],'7/8':[3,1,1,1,2,1,2]};
// Input position counts QPSK carriers from the first complete temporal symbol.
const parity=n=>{let p=0;while(n){p^=1;n&=n-1;}return p;};
const code=Array.from({length:128},(_,n)=>2*parity(n&0x4f)+parity(n&0x6d));
const distance=[0,1,1,2];
export class ChannelViterbi{
  constructor(rate){
    this.mask=puncture[rate];
    if(!this.mask)throw Error('Taxa convolucional incompatível.');
    this.phase=0;this.x=null;this.steps=0;
    this.delay=new Uint8Array(120);
    this.cost=new Int32Array(64);this.nextCost=new Int32Array(64);
    this.path=new Uint32Array(64);this.nextPath=new Uint32Array(64);
    const olderWords=rate==='7/8'?5:rate==='5/6'?3:rate==='3/4'?2:0;
    this.older=Array.from({length:olderWords},()=>new Uint32Array(64));
    this.nextOlder=this.older.map(()=>new Uint32Array(64));
    this.traceBits=32*(olderWords+1);
    this.position=0;this.byte=0;
  }
  step(received,mask){
    let best=0;
    for(let state=0;state<64;state++){
      const a=state>>>1,b=a+32;
      const ca=this.cost[a]+distance[(received^code[state])&mask];
      const cb=this.cost[b]+distance[(received^code[state+64])&mask];
      const from=ca<=cb?a:b;
      this.nextCost[state]=Math.min(ca,cb);
      this.nextPath[state]=(this.path[from]<<1)|(state&1);
      let prior=this.path[from];
      for(let w=0;w<this.older.length;w++){
        const word=this.older[w][from];
        this.nextOlder[w][state]=(word<<1)|(prior>>>31);
        prior=word;
      }
      if(this.nextCost[state]<this.nextCost[best])best=state;
    }
    [this.cost,this.nextCost]=[this.nextCost,this.cost];
    [this.path,this.nextPath]=[this.nextPath,this.path];
    [this.older,this.nextOlder]=[this.nextOlder,this.older];
    return (this.older.at(-1)??this.path)[best]>>>31;
  }
  readBits(bits){
    const bytes=[];let firstBit=null;
    const accept=bit=>{
      const pos=this.steps++-(this.traceBits-1);
      if(pos<32)return;
      this.byte=((this.byte<<1)|bit)&255;
      if(pos%8===7){if(firstBit===null)firstBit=pos-7;bytes.push(this.byte);}
    };
    for(const bit of bits){
      const mask=this.mask[this.phase];
      if(mask===3&&this.x===null){this.x=bit;continue;}
      const received=mask===3?2*this.x+bit:mask===2?2*bit:bit;
      accept(this.step(received,mask));
      this.x=null;this.phase=(this.phase+1)%this.mask.length;
    }
    return {firstBit,hex:bytes.map(b=>b.toString(16).padStart(2,'0')).join(''),byteCount:bytes.length};
  }
  *qpskBits(symbols,firstCarrier){
    for(const symbol of symbols)for(const [i,q] of symbol.values){
      const t=this.position++,slot=t%120,oldI=this.delay[slot];
      this.delay[slot]=Number(i<0);
      if(t<firstCarrier)continue;
      yield oldI;
      yield Number(q<0);
    }
  }
  read(symbols,firstCarrier=120){return this.readBits(this.qpskBits(symbols,firstCarrier));}
}
