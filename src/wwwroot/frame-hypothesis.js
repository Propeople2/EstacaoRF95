// Frame field positions count from the most significant bit of the first nibble.
export const nexusFields=[
  {name:'id',start:0,bits:8},
  {name:'battery_ok',start:8,bits:1},
  {name:'channel',start:10,bits:2,bias:1},
  {name:'temperature_C',start:12,bits:12,signed:true,scale:0.1},
  {name:'humidity',start:28,bits:8}
];

export function evaluateFrames(input,schema,reference=[]){
  if(typeof input!=='string'||input.length>65536)throw Error('Use até 64 KiB de quadros.');
  if(!Array.isArray(schema)||!schema.length||schema.length>64)throw Error('Informe de 1 a 64 campos.');
  const names=new Set();
  for(const f of schema){
    if(!f||typeof f.name!=='string'||!f.name.trim()||f.name.length>80||names.has(f.name)||
       !Number.isInteger(f.start)||f.start<0||!Number.isInteger(f.bits)||f.bits<1||f.bits>32||
       f.start+f.bits>4096||!Number.isFinite(f.scale??1)||!Number.isFinite(f.bias??0)||
       (f.signed!==undefined&&typeof f.signed!=='boolean')||
       (f.order!==undefined&&!['msb','lsb'].includes(f.order)))
      throw Error('Campo inválido ou duplicado. Confira nome, início, largura, ordem e escala.');
    names.add(f.name);
  }
  const lines=input.trim().split(/\r?\n/);
  if(lines.length>256)throw Error('O limite é 256 quadros por ensaio.');
  if(!Array.isArray(reference)||(reference.length&&reference.length!==lines.length))
    throw Error('Informe um objeto de referência por quadro, ou uma lista vazia.');
  return lines.map((line,index)=>{
    const match=/^\s*(?:\{(\d+)\})?([a-fA-F0-9]+)\s*$/.exec(line);
    if(!match)throw Error('Quadro '+(index+1)+' inválido. Use hexadecimal ou {bits}hex.');
    const hex=match[2],size=match[1]===undefined?hex.length*4:Number(match[1]);
    if(!size||size>4096||Math.ceil(size/4)!==hex.length)throw Error('Comprimento inválido no quadro '+(index+1)+'.');
    const bits=[...hex].map(c=>parseInt(c,16).toString(2).padStart(4,'0')).join('');
    const ref=reference[index];
    if(reference.length&&(!ref||typeof ref!=='object'||Array.isArray(ref)||!Object.keys(ref).length||
       Object.entries(ref).some(([key,value])=>!names.has(key)||!Number.isFinite(value))))
      throw Error('Referência inválida no quadro '+(index+1)+'.');
    return {frame:index+1,hex,size,fields:schema.map(f=>{
      if(f.start+f.bits>size)throw Error('Quadro '+(index+1)+' curto para '+f.name+'.');
      let word=bits.slice(f.start,f.start+f.bits);
      if(f.order==='lsb')word=[...word].reverse().join('');
      let raw=parseInt(word,2);
      if(f.signed&&word[0]==='1')raw-=2**f.bits;
      const value=raw*(f.scale??1)+(f.bias??0);
      if(!Number.isFinite(value))throw Error('Escala fora do intervalo numérico.');
      const expected=ref&&Object.hasOwn(ref,f.name)?ref[f.name]:null;
      return {name:f.name,raw,value,expected,match:expected===null?null:Math.abs(expected-value)<=1e-9};
    })};
  });
}
