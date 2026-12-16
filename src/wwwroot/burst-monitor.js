import {fftSpectrum} from './signal.js';

export function burstMonitor(rate,centerHz){
  const size=256,window=new Int8Array(2*size),noise=[],groups=[],events=[];
  let fill=0,next=null,floor=1,active=null,serial=0,alerts=0;
  const stride=Math.max(1,Math.ceil(rate/512000));
  const fadeSamples=Math.round(rate*.012);
  const sustainedSamples=Math.round(rate*.028);
  function publish(first,end,frequencyHz){
      const duration=end-first,bin=rate/size;
      const match=groups.find(g=>Math.abs(g.frequencyHz-frequencyHz)<=2*bin &&
        Math.abs(g.duration-duration)<=Math.max(size,Math.min(g.duration,duration)*.25));
      const group=match??{id:++serial,frequencyHz,duration,count:0};
      if(!match){groups.unshift(group);if(groups.length>128)groups.pop();alerts++;}
      group.count++;
      events.unshift({first,end,frequencyHz,group:group.id,newPattern:!match});
      if(events.length>256)events.pop();
  }
  function finish(end){
    if(active.overlap>=3){
      for(const track of active.tracks)publish(track.first,Math.min(end,track.last+size*stride),centerHz+(track.bin/size-.5)*rate);
    }else if(active.windows>=2)publish(active.first,end,active.frequencyHz);
    active=null;
  }
  function hasEnvelopeBeating(sum){
    // Two simultaneous tones vary in amplitude. Sequential FSK can leave
    // two FFT peaks in the same window while its power stays nearly constant.
    let squares=0;
    for(let i=0;i<window.length;i+=2){
      const power=window[i]**2+window[i+1]**2;
      squares+=power*power;
    }
    return squares*size>1.15*sum*sum;
  }
  function measure(start){
    let sum=0;for(const n of window)sum+=n*n;
    const power=sum/size;
    let spectrum,k,frequencyBin,first=start;
    const scan=()=>{
      spectrum=fftSpectrum(window,size,0,true);
      k=0;
      for(let i=1;i<size;i++)if(spectrum[i]>spectrum[k])k=i;
      const left=spectrum[k-1],right=spectrum[k+1],curve=2*spectrum[k]-left-right;
      frequencyBin=k+(curve>0?.5*(right-left)/curve:0);
    };
    if(active){
      if(power<floor*1.3 || (active.fade!==null && power<=floor*1.65)){
        active.fade??=start;
        active.resume=null;
        active.overlapRun=0;
        if(active.fade-active.first>=sustainedSamples && start-active.fade<fadeSamples)return;
        finish(active.fade);
      }else if(active.fade!==null){
        // Hold the original end while waiting. A different peak after a gap
        // starts another event even when the gap was too short to time out.
        scan();
        active.resume??=start;
        if(power<active.peakPower*.45 && start-active.fade<fadeSamples)return;
        if(Math.abs(frequencyBin-active.lastBin)>.65){
          first=active.resume;
          finish(active.fade);
        }else {active.fade=null;active.resume=null;}
      }
    }
    if(!active && noise.length>=8 && power>floor*1.65)
      active={first,frequencyHz:null,peakPower:0,windows:0,tracks:[],overlap:0,overlapRun:0,fade:null,resume:null,lastBin:null};
    // The leading window may include only a few signal samples.
    if(active && active.windows%stride===0){
      if(!spectrum)scan();
      if(active.lastBin===null||power>=active.peakPower*.65)active.lastBin=frequencyBin;
      if(power>active.peakPower*1.1){
        active.frequencyHz=centerHz+(k/size-.5)*rate;
        active.peakPower=power;
      }
      let second=-1;
      for(let i=1;i<size-1;i++)if(Math.abs(i-k)>=5 && spectrum[i]>=spectrum[i-1] && spectrum[i]>=spectrum[i+1] &&
        (second<0||spectrum[i]>spectrum[second]))second=i;
      const threshold=Math.max(spectrum[k]*.15,floor*size*8/(128*128));
      const peaks=spectrum[k]<=threshold?[]:second>=0 && spectrum[second]>threshold?[k,second]:[k];
      let seen=0;
      for(const bin of peaks){
        let track=active.tracks.find(t=>Math.abs(t.bin-bin)<=2);
        if(!track&&active.tracks.length<2){
          track={first:start,last:start,bin};active.tracks.push(track);
        }
        if(track){track.last=start;seen++;}
      }
      active.overlapRun=seen===2&&hasEnvelopeBeating(sum)?active.overlapRun+1:0;
      active.overlap=Math.max(active.overlap,active.overlapRun);
    }
    if(active){active.windows++;return;}
    noise.push(power);
    if(noise.length>32)noise.shift();
    // Update once per eight idle windows to bound receiver-thread overhead.
    if(noise.length<=8 || (start/size|0)%8===0)
      floor=Math.max(1,[...noise].sort((a,b)=>a-b)[noise.length>>1]);
  }
  return {
    events,groups,get alerts(){return alerts;},
    finishReplay(){
      // A quiet window at the end is enough to close a recorded burst.
      // A recording cut mid-burst provides no observed end.
      if(active?.fade!=null)finish(active.fade);
    },
    push(iq,first){
      if(next!==first){fill=0;active=null;noise.length=0;floor=1;}
      next=first+iq.length/2;
      for(let pos=0;pos<iq.length;){
        const n=Math.min(window.length-fill,iq.length-pos);
        window.set(iq.subarray(pos,pos+n),fill);pos+=n;fill+=n;
        if(fill===window.length){measure(first+pos/2-size);fill=0;}
      }
    }
  };
}
