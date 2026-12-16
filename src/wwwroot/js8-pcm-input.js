class Js8PcmInput extends AudioWorkletProcessor {
  process(inputs){
    const mono=inputs[0]?.[0];
    if(mono?.length){
      const block=Int16Array.from(mono,v=>Math.round(Math.max(-1,Math.min(1,v))*32767));
      this.port.postMessage({frame:currentFrame,block},[block.buffer]);
    }
    return true;
  }
}
registerProcessor('js8-pcm-input',Js8PcmInput);
