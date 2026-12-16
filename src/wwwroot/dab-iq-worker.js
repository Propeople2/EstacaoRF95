import {inspectDabIq,extractMsc,findDabIqSegments,dabMscServices} from './dab-iq.js';
import {unpackPlus} from './dab-plus.js';
import {readDabMp2Slides,readDabPacketSlides,readDabSlides} from './dab-slideshow.js';
import {prepareDabChannel} from './dab-channel.js';
import {extractDabSlideshowMsc} from './dab-iq-slideshow.js';
import {readDabPacketSpi,readDabPadSpi} from './dab-spi.js';

self.onmessage=async ({data})=>{
  try{
    if(data.job==='prepare'){
      const result=prepareDabChannel(data.input,data.rate,data.offsetHz,data.streamStart);
      self.postMessage({result},[result.buffer]);
      return;
    }
    if(data.job==='fic'){
      self.postMessage({result:inspectDabIq(data.input)});
      return;
    }
    if(data.job==='segments'){
      self.postMessage({result:findDabIqSegments(data.input)});
      return;
    }
    const kind=data.job==='spi'?(data.spiPad?'spi-pad':'spi'):data.packet;
    const m=data.capture?await extractDabSlideshowMsc(data.capture,data.info,data.service,kind):
      extractMsc(data.input,data.info,data.service,kind);
    if(data.job==='spi'){
      const service=dabMscServices(data.info,kind).find(s=>s.id===data.service);
      const decode=data.spiPad?readDabPadSpi:readDabPacketSpi;
      self.postMessage({result:{...await decode(m.data,m.frameSize,service),blockCount:m.blockCount??1}});
      return;
    }
    const audioService=data.info.audioServices.find(s=>s.id===data.service);
    const plus=audioService?.plus;
    if(data.job==='slideshow'){
      const service=data.packet&&data.info.packetServices.find(s=>s.id===data.service);
      const result=service?readDabPacketSlides(m.data,m.frameSize,service.address,service.scheme):
        plus?readDabSlides(unpackPlus(m.data,m.frameSize,true),audioService.slideshowType):
          readDabMp2Slides(m.data,m.frameSize,audioService.slideshowType);
      if(m.blockCount)result.blockCount=m.blockCount;
      self.postMessage({result},result.slides.map(slide=>slide.bytes.buffer));
      return;
    }
    if(!plus){
      self.postMessage({result:{mpeg:m.data,bitrate:m.bitrate}},[m.data.buffer]);
      return;
    }
    const audio=unpackPlus(m.data,m.frameSize,true);
    self.postMessage({result:{audio,bitrate:m.bitrate}});
  }catch(error){self.postMessage({error:error.message});}
};
