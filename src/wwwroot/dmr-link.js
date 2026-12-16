// ETSI TS 102 361-1, Annex B. Row and column syndromes in systematic bit order.
const rows=[9,11,15,7,14,5,10,13,3,6,12,1,2,4,8];
const columns=[15,7,14,5,10,13,3,6,12,1,2,4,8];
const payloadPositions=Array.from({length:99},(_,index)=>1+Math.floor(index/11)*15+index%11).slice(3);
const parityMask={1:0x96,2:0x99};

function syndrome(bits,start,stride,codes){
  let value=0;
  for(let index=0;index<codes.length;index++)if(bits[start+index*stride])value^=codes[index];
  return value;
}
function repair(bits,start,stride,codes){
  const check=syndrome(bits,start,stride,codes);
  if(!check)return false;
  const found=codes.indexOf(check);
  if(found<0)return false;
  bits[start+found*stride]^=1;
  return true;
}
function decodeBlock(read){
  const raw=Uint8Array.from({length:196},(_,position)=>{
    const interleaved=position*181%196;
    return read(interleaved<98?interleaved:interleaved+68);
  });
  const bits=raw.slice();
  for(let pass=0;pass<5;pass++){
    let changed=false;
    for(let col=0;col<15;col++)if(repair(bits,col+1,15,columns))changed=true;
    for(let row=0;row<9;row++)if(repair(bits,1+15*row,1,rows))changed=true;
    if(!changed)break;
  }
  for(let col=0;col<15;col++)if(syndrome(bits,col+1,15,columns))return null;
  for(let row=0;row<9;row++)if(syndrome(bits,1+15*row,1,rows))return null;
  if(bits[1]||bits[2]||bits[3])return null;
  const corrected=bits.reduce((sum,value,index)=>sum+Number(index>0&&value!==raw[index]),0);
  const data=new Uint8Array(12);
  payloadPositions.forEach((position,index)=>{data[index>>3]|=bits[position]<<(7-(index&7));});
  return {data,corrected};
}
function multiply(a,b){
  let value=0;
  while(b){
    if(b&1)value^=a;
    a<<=1;
    if(a&256)a^=0x11d;
    b>>=1;
  }
  return value;
}
function parityValid(data,mask){
  let older=0,previous=0,current=0;
  for(let index=0;index<9;index++){
    const feedback=data[index]^current;
    [older,previous,current]=[multiply(64,feedback),older^multiply(56,feedback),previous^multiply(14,feedback)];
  }
  return data[9]===(current^mask)&&data[10]===(previous^mask)&&data[11]===(older^mask);
}
function address(data,start){
  return (data[start]<<16)|(data[start+1]<<8)|data[start+2];
}

export function dmrLinkControl(read,type){
  if(!Object.hasOwn(parityMask,type))return null;
  const decoded=decodeBlock(read);
  if(!decoded)return {valid:false,reason:'bptc'};
  const {data,corrected}=decoded;
  if(!parityValid(data,parityMask[type]))return {valid:false,reason:'reed-solomon',corrected};
  const opcode=data[0]&63,fid=data[1],protectedLink=Boolean(data[0]&128);
  const call=protectedLink||fid!==0?null:opcode===0?'group':opcode===3?'unit':null;
  return {valid:true,corrected,opcode,fid,protectedLink,call,
    ...(call?{destination:address(data,3),source:address(data,6),
      emergency:Boolean(data[2]&128),privacy:Boolean(data[2]&64)}:{})};
}
