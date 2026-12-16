class VoiceCapture extends AudioWorkletProcessor {
  constructor({processorOptions}){
    super();
    this.samples=new Float32Array(90*sampleRate);
    this.count=0;
    this.elapsed=0;
    this.until=0;
    this.settings=processorOptions;
    this.state=null;
    this.port.onmessage=({data})=>{
      if(data==='finish')this.finish();
      else this.settings=data;
    };
  }
  finish(){
    if(!this.samples)return;
    const audio=this.samples.slice(0,this.count);
    this.samples=null;
    this.port.postMessage({audio},[audio.buffer]);
  }
  process(inputs){
    if(!this.samples)return false;
    const channel=inputs[0][0],mic=inputs[1][0];
    if(!channel)return true;
    const frames=Math.min(channel.length,this.samples.length-this.elapsed);
    const {enabled,threshold,reference,hold}=this.settings;
    let state='continuous';
    if(enabled){
      let sum=0;
      for(let i=0;i<frames;i++)sum+=(mic?.[i]??0)**2;
      const rms=Math.sqrt(sum/Math.max(1,frames));
      if(reference>0&&rms<=reference){this.until=0;state='blocked';}
      else if(rms>=threshold){this.until=this.elapsed+frames+hold*sampleRate;state='active';}
      else state=this.until>this.elapsed?'hold':'waiting';
    }
    if(state!==this.state){
      this.state=state;this.port.postMessage({state});
    }
    if(['continuous','active','hold'].includes(state)){
      this.samples.set(channel.subarray(0,frames),this.count);
      this.count+=frames;
    }
    this.elapsed+=frames;
    if(this.elapsed===this.samples.length)this.finish();
    return Boolean(this.samples);
  }
}
registerProcessor('voice-capture',VoiceCapture);
