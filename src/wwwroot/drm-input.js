const maximumFrames=120*24000;

export async function drmInput(file){
  if(file.size<4||file.size>16_000_000)throw Error('Escolha até 120 s de I/Q positivo a 24 kS/s.');
  const bytes=new Uint8Array(await file.arrayBuffer()),view=new DataView(bytes.buffer);
  const tag=i=>String.fromCharCode(...bytes.subarray(i,i+4));
  let raw;
  if(tag(0)==='RIFF'){
    if(bytes.length<44||tag(8)!=='WAVE'||view.getUint32(4,true)+8!==bytes.length)throw Error('Cabeçalho WAV DRM incompleto.');
    let format=false,pos=12;
    while(pos+8<=bytes.length){
      const id=tag(pos),length=view.getUint32(pos+4,true),start=pos+8;
      if(start+length>bytes.length)throw Error('Bloco WAV truncado.');
      if(id==='fmt '){
        if(format||length<16||view.getUint16(start,true)!==1||view.getUint16(start+2,true)!==2||
           view.getUint32(start+4,true)!==24000||view.getUint16(start+12,true)!==4||view.getUint16(start+14,true)!==16)
          throw Error('O WAV deve ter dois canais PCM de 16 bits a 24.000 Hz, I à esquerda e Q à direita.');
        format=true;
      }
      if(id==='data'){if(raw)throw Error('Dois blocos de dados no WAV.');raw=bytes.subarray(start,start+length);}
      pos=start+length+(length%2);
    }
    if(pos!==bytes.length||!format||!raw)throw Error('Estrutura WAV incompleta.');
  }else if(tag(0)==='fLaC'){
    if(bytes.length<42||(bytes[4]&127)!==0||bytes[5]!==0||bytes[6]!==0||bytes[7]!==34)
      throw Error('STREAMINFO FLAC incompleto.');
    const stream=view.getBigUint64(18),rate=Number(stream>>44n),channels=Number((stream>>41n)&7n)+1;
    const frames=Number(stream&0xfffffffffn);
    if(rate!==24000||channels!==2||frames<24000||frames>maximumFrames)
      throw Error('Use FLAC estéreo de 24 kHz com duração declarada de 1 a 120 s.');
    const pcm=await new OfflineAudioContext(2,1,24000).decodeAudioData(bytes.buffer);
    if(pcm.length!==frames||pcm.numberOfChannels!==2||pcm.sampleRate!==24000)throw Error('FLAC incompleto ou taxa divergente.');
    const i=pcm.getChannelData(0),q=pcm.getChannelData(1);
    raw=new Uint8Array(frames*4);
    const samples=new DataView(raw.buffer);
    for(let k=0;k<frames;k++){
      samples.setInt16(k*4,Math.min(32767,Math.max(-32768,Math.round(i[k]*32768))),true);
      samples.setInt16(k*4+2,Math.min(32767,Math.max(-32768,Math.round(q[k]*32768))),true);
    }
  }else if(/\.iq24$/i.test(file.name))raw=bytes;
  else throw Error('Escolha I/Q positivo em .iq24, WAV PCM ou FLAC estéreo.');
  if(raw.length%4||raw.length<96000||raw.length>maximumFrames*4)throw Error('Comprimento de I/Q incompatível com 1 a 120 s a 24 kS/s.');
  return raw;
}
