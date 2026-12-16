const outputWidth=3840,outputHeight=2160;

export function freezeWorkbench(node){
  const bounds=node.getBoundingClientRect(),width=Math.ceil(bounds.width),height=Math.ceil(bounds.height);
  if(width<=0||height<=0)throw new Error('A bancada precisa estar visível para gerar o SNAP.');
  const copy=node.cloneNode(true);
  const holder=document.createElement('div');
  holder.inert=true;
  holder.setAttribute('aria-hidden','true');
  holder.style.cssText='position:fixed;top:0;left:-100000px;pointer-events:none;width:'+width+'px';
  copy.style.width=width+'px';
  copy.style.height=height+'px';
  const originals=node.querySelectorAll('canvas,input,textarea,select');
  const copies=copy.querySelectorAll('canvas,input,textarea,select');
  originals.forEach((original,index)=>{
    const clone=copies[index];
    if(original instanceof HTMLCanvasElement){
      if(original.width&&original.height)clone.getContext('2d').drawImage(original,0,0);
    }else if(original instanceof HTMLInputElement){
      if(original.type==='file')return;
      if(original.type==='password'){clone.value='';clone.removeAttribute('value');return;}
      clone.value=original.value;
      clone.checked=original.checked;
      clone.toggleAttribute('checked',original.checked);
    }else if(original instanceof HTMLSelectElement){
      clone.value=original.value;
      for(const option of clone.options)option.toggleAttribute('selected',option.selected);
    }else clone.value=original.value;
  });
  holder.append(copy);
  document.body.append(holder);
  return {copy,width,height,release:()=>holder.remove()};
}

export async function encodeWorkbench(frozen){
  await import('./vendor/html-to-image-1.11.13.js');
  const {copy,width,height}=frozen;
  const scale=Math.min(outputWidth/width,outputHeight/height);
  const fittedWidth=Math.round(width*scale),fittedHeight=Math.round(height*scale);
  const panel=await globalThis.htmlToImage.toCanvas(copy,{width,height,canvasWidth:fittedWidth,canvasHeight:fittedHeight,
    pixelRatio:1,skipFonts:true});
  const canvas=document.createElement('canvas');
  canvas.width=outputWidth;canvas.height=outputHeight;
  const context=canvas.getContext('2d');
  context.fillStyle='#2e3438';
  context.fillRect(0,0,outputWidth,outputHeight);
  const x=Math.floor((outputWidth-fittedWidth)/2),y=Math.floor((outputHeight-fittedHeight)/2);
  context.drawImage(panel,x,y,fittedWidth,fittedHeight);
  const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
  if(!png)throw new Error('Falha ao gerar a imagem do SNAP.');
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',await png.arrayBuffer()));
  return {png,image:{file:'bancada.png',width:outputWidth,height:outputHeight,
    panel:{x,y,width:fittedWidth,height:fittedHeight},sourceWidth:width,sourceHeight:height,
    sha256:Array.from(hash,byte=>byte.toString(16).padStart(2,'0')).join('')}};
}
