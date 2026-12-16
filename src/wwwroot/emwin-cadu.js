import {crc16} from './jma-cadu.js';

// Deframed, derandomized GOES AOS. Packet zones are 884 bytes and the
// first ten payload bytes of a starting LRIT packet are transport metadata.
export function extractEmwin(bytes){return extractGoesProducts(bytes,false);}
export function extractGoesImages(bytes){return extractGoesProducts(bytes,true);}
// Identity fields use the same GOES/NOAA records as the gallery. The server
// still validates each segment plus the coverage and positions of the mosaic.
export function goesSceneKey(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const end=view.getUint32(4);
  let image=null,noaa=null,utc=null;
  for(let i=16;i+3<=end;){
    const size=view.getUint16(i+1);
    if(size<3||i+size>end)return null;
    if(bytes[i]===128&&size===17)image=view.getUint16(i+3);
    if(bytes[i]===129&&size===14)noaa=[view.getUint16(i+7),view.getUint16(i+9),view.getUint16(i+11)];
    if(bytes[i]===5&&size===10)utc=[view.getUint16(i+4),view.getUint32(i+6)];
    i+=size;
  }
  return image===null||noaa===null?null:JSON.stringify([image,noaa,utc]);
}
function incompleteImage(header){
  const view=new DataView(header.buffer,header.byteOffset,header.byteLength);
  const end=view.getUint32(4);
  if(end<16||end>header.length)return null;
  let dimensions=null,product=null,rice=null,geometry=null,annotation='',definition=null;
  let navigation=null,seenNavigation=false;
  for(let i=16;i<end;){
    if(i+3>end)return null;
    const size=view.getUint16(i+1);
    if(size<3||i+size>end)return null;
    if(header[i]===1&&size===9){
      const width=view.getUint16(i+4),height=view.getUint16(i+6);
      if(width&&height)dimensions={width,height,bits:header[i+3],compression:header[i+8]};
    }
    if(header[i]===2){
      navigation=!seenNavigation&&size===51?header.subarray(i+3,i+size):null;
      seenNavigation=true;
    }
    if(header[i]===129&&size===14&&view.getUint32(i+3)===0x4e4f4141){
      const id=view.getUint16(i+7);
      if(id>=13&&id<=19)product={product:id,subId:view.getUint16(i+9),noaaCompression:header[i+13]};
    }
    if(header[i]===131&&size===7&&header[i+6]===1)
      rice={flags:view.getUint16(i+3),block:header[i+5]};
    if(header[i]===128&&size===17)geometry={segment:view.getUint16(i+5),firstColumn:view.getUint16(i+7),
      firstRow:view.getUint16(i+9),segments:view.getUint16(i+11),sceneWidth:view.getUint16(i+13),sceneHeight:view.getUint16(i+15)};
    if(header[i]===4&&size<=300)annotation=new TextDecoder().decode(header.subarray(i+3,i+size)).replace(/\0+$/,'');
    if(header[i]===3&&size<=8192)definition=definition===null?new TextDecoder().decode(header.subarray(i+3,i+size)):'';
    i+=size;
  }
  if(!dimensions||!product)return null;
  if(geometry&&(geometry.firstColumn+dimensions.width>geometry.sceneWidth||
    geometry.firstRow+dimensions.height>geometry.sceneHeight||!geometry.segments||geometry.segment>geometry.segments))geometry=null;
  const abi=/^OR_ABI-L2-CMIP(?:F|C|M[12])-M\dC(\d{2})_G(1[6-9])_s\d{14}_e\d{14}_c\d{14}\.lrit$/.exec(annotation);
  const band=abi&&Number(abi[2])===product.product?Number(abi[1]):null;
  return {width:dimensions.width,height:dimensions.height,product:product.product,subId:product.subId,
    ...(geometry?{geometry}:{}),...(band>=1&&band<=16?{annotation,band}:{}),
    calibration:band>=1&&band<=16?abiCalibration(definition,band):null,
    navigation:band>=1&&band<=16?navigation:null,
    rice:dimensions.bits===8&&dimensions.compression===1&&product.noaaCompression===1&&end===header.length?rice:null};
}
function abiCalibration(definition,band){
  const infrared=band>=7,quantity=infrared?'toa_brightness_temperature':
    'toa_lambertian_equivalent_albedo_multiplied_by_cosine_solar_zenith_angle',unit=infrared?'K':'1';
  const fields=(definition??'').split(/\r?\n/).map(value=>value.trim()).filter(Boolean);
  if(fields[0]!=='$HALFTONE:=8'||!fields.includes('_NAME:='+quantity)||!fields.includes('_UNIT:='+unit))return null;
  const values=new Map();
  for(const field of fields.slice(1)){
    if(field.startsWith('_'))continue;
    const item=/^(\d{1,3}):=([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i.exec(field);
    if(!item)return null;
    const index=Number(item[1]),value=Number(item[2]);
    if(index>255||value<0||value>(infrared?500:2)||values.has(index))return null;
    values.set(index,value);
  }
  if(values.size!==256)return null;
  return {quantity,unit,values};
}
export function goesPartialPixel(partial,column,row){
  const {info,calibration,pgm,pixelStart}=partial;
  if(!pgm||!Number.isInteger(column)||!Number.isInteger(row)||column<1||column>info.width||row<1||row>partial.rows.length)
    throw Error('Escolha uma coluna e uma linha entre as linhas realmente recebidas.');
  const rawCount=pgm[pixelStart+(row-1)*info.width+column-1],geometry=info.geometry;
  return {column,row,rawCount,
    ...(geometry?{sceneColumn:geometry.firstColumn+column,sceneRow:geometry.firstRow+row}:{}),
    ...(calibration?{value:calibration.values.get(rawCount),quantity:calibration.quantity,unit:calibration.unit}:{})};
}
function extractGoesProducts(bytes,images){
  if(!bytes.length||bytes.length%1024||bytes.length>32*1024*1024)
    throw Error('Use CADUs GOES completos de até 32 MiB.');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const channels=new Map(),products=[],incomplete=[];
  let spacecraft=null,losses=0,incompleteCount=0,partial=null,crcFailures=0,packetGaps=0;
  function remember(c,apid,item,reason){
    if(!images||!item?.packets)return;
    const parsed=incompleteImage(item.parts[0]);
    if(!parsed)return;
    const {rice,calibration,navigation,...header}=parsed;
    incompleteCount++;
    const info={...header,reason,vcid:c.vcid,apid,firstOffset:item.firstOffset,
      firstSeq:item.firstSeq,lastSeq:item.lastSeq,packets:item.packets};
    if(incomplete.length<12)incomplete.push(info);
    const rows=item.parts.length-1;
    // Only a contiguous prefix beginning at the actual segment header is placeable.
    if(!partial&&reason==='end-of-selection'&&rice&&rows>0&&rows<header.height&&header.width*rows<=8_388_608)
      partial={info,rice,calibration,navigation,rows:item.parts.slice(1)};
  }
  function abandon(c){
    for(const [apid,item] of c.files)remember(c,apid,item,'frame-gap');
    c.used=0;c.files.clear();
  }
  function receive(c,p){
    const header=p[0]*256+p[1],apid=header&2047;
    if(apid===2047)return;
    const flags=p[2]>>>6,seq=((p[2]&63)<<8)|p[3],start=Boolean(flags&1);
    if(start){
      remember(c,apid,c.files.get(apid),'new-start');
      c.files.delete(apid);
    }
    let item=c.files.get(apid);
    const data=p.subarray(start?16:6,-2);
    if(start){
      if(data.length<16||data[0]!==0||data[1]!==0||data[2]!==16||data[3]!== (images?0:2))return;
      item={parts:[],length:0,firstOffset:c.offset,firstSeq:seq,packets:0};
      c.files.set(apid,item);
    }
    if(!item)return;
    if(crc16(p.subarray(6,-2))!==p.at(-2)*256+p.at(-1)){
      if(!images)throw Error('CRC de pacote do produto GOES divergente.');
      crcFailures++;
      remember(c,apid,item,'packet-crc');
      c.files.delete(apid);
      return;
    }
    if(!start&&seq!==((item.lastSeq+1)&16383)){
      if(!images)throw Error('Lacuna nos pacotes do produto GOES.');
      packetGaps++;
      remember(c,apid,item,'packet-gap');
      c.files.delete(apid);
      return;
    }
    item.length+=data.length;
    if(item.length>(images?16777216:4194304))throw Error('Produto GOES excede o limite de tamanho.');
    item.parts.push(data.slice());item.packets++;item.lastSeq=seq;
    if(!(flags&2))return;
    c.files.delete(apid);
    const b=new Uint8Array(item.length);let pos=0;
    for(const part of item.parts){b.set(part,pos);pos+=part.length;}
    const d=new DataView(b.buffer),limit=d.getUint32(4);
    if(limit<16||limit>b.length||!images&&(d.getBigUint64(8)+7n)/8n!==BigInt(b.length-limit))
      throw Error('Comprimento LRIT do produto incompatível.');
    for(let i=16;i<limit;){
      if(i+3>limit)throw Error('Cabeçalho LRIT truncado.');
      const n=d.getUint16(i+1);
      if(n<3||i+n>limit)throw Error('Cabeçalho LRIT incompatível.');
      if(b[i]===129&&n===14&&d.getUint32(i+3)===0x4e4f4141&&
        (images?d.getUint16(i+7)>=13&&d.getUint16(i+7)<=19:[6,9].includes(d.getUint16(i+7)))){
        let riceRows=null;
        if(images&&b[i+13]===1){
          if(item.parts[0].length!==limit)throw Error('O primeiro pacote Rice deve terminar no fim do cabeçalho LRIT.');
          riceRows=item.parts.slice(1).map(row=>row.length);
        }
        products.push({bytes:b,riceRows,origin:{spacecraft,vcid:c.vcid,apid,firstOffset:item.firstOffset,firstSeq:item.firstSeq,lastSeq:seq,packets:item.packets}});
        break;
      }
      i+=n;
    }
  }
  function feed(c,begin,end,allowNext){
    let i=begin;
    while(i<end){
      if(!c.used){c.offset=i;c.need=6;}
      const take=Math.min(c.need-c.used,end-i);
      c.packet.set(bytes.subarray(i,i+take),c.used);c.used+=take;i+=take;
      if(c.used<c.need)break;
      if(c.need===6){c.need=7+c.packet[4]*256+c.packet[5];continue;}
      receive(c,c.packet.subarray(0,c.used));c.used=0;
      if(!allowNext&&i!==end)throw Error('Fim de pacote divergente do ponteiro CADU.');
    }
  }
  for(let base=0;base<bytes.length;base+=1024){
    if(view.getUint32(base)!==0x1acffc1d||bytes[base+4]>>>6!==1)throw Error('Marcador AOS GOES inválido.');
    const vcid=bytes[base+5]&63;
    if(vcid===63)continue;
    const scid=((bytes[base+4]&63)<<2)|(bytes[base+5]>>>6);
    if(spacecraft!==null&&scid!==spacecraft)throw Error('Captura contém mais de uma espaçonave.');
    spacecraft=scid;
    let c=channels.get(vcid);
    if(!c){c={vcid,packet:new Uint8Array(65542),used:0,files:new Map()};channels.set(vcid,c);}
    const counter=view.getUint32(base+5)&0xffffff;
    if(c.counter!==undefined&&counter!==((c.counter+1)&0xffffff)){losses++;abandon(c);}
    c.counter=counter;
    const pointer=view.getUint16(base+10)&2047,start=base+12,end=start+884;
    if(pointer===2046){if(c.used||c.files.size){losses++;abandon(c);}continue;}
    if(pointer!==2047&&pointer>=884)throw Error('Ponteiro CADU fora da zona de pacotes.');
    const boundary=pointer===2047?end:start+pointer;
    if(c.used)feed(c,start,boundary,false);
    if(pointer!==2047){
      if(c.used)throw Error('Pacote interrompido antes do ponteiro CADU.');
      feed(c,boundary,end,true);
    }
  }
  for(const c of channels.values())
    for(const [apid,item] of c.files)remember(c,apid,item,'end-of-selection');
  const transport={frames:bytes.length/1024,frameGaps:losses,crcFailures,packetGaps,incompleteCount,incomplete};
  if(!products.length){
    const message=images?(incompleteCount?'Imagem GOES identificada pelo cabeçalho, com transmissão incompleta no recorte.':'Sem imagem GOES completa.'):
      'Sem produto EMWIN completo nesta captura.';
    const error=Error((losses?'Captura com lacuna. ':'')+message);
    if(images)error.goesTransport=transport;
    if(partial)error.goesPartial=partial;
    throw error;
  }
  return {products,losses,...(images?{transport}:{})};
}
