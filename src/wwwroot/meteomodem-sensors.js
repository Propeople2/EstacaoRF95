// Transfer curves and field layout from the rs1729 Meteomodem decoders.
const seriesOhms=[12100,36500,475000],parallelOhms=[Infinity,330000,2000000];
const airCurve=[1.07303516e-3,2.41296733e-4,2.26744154e-6,6.52855181e-8];
const probeCurve=[4.42606809e-3,-6.58184309e-4,8.95735557e-5,-2.84347503e-6];
const humidityCurve=[-2797,1388.2,-211.62,10.087];

function polynomial(x,coefficients){
  return coefficients.reduceRight((acc,coefficient)=>acc*x+coefficient,0);
}

function bounded(value,min,max){
  return Number.isFinite(value)&&value>=min&&value<=max?value:null;
}

function clampHumidity(value){
  return bounded(value,-20,120)===null?null:Math.max(0,Math.min(100,value));
}

function temperatureFromOhms(ohms,curve){
  return ohms>0?bounded(1/polynomial(Math.log(ohms),curve)-273.15,-120,70):null;
}

function airTemperature(adc,range){
  if(adc<=0||adc>=4095||range<0||range>=seriesOhms.length)return null;
  const series=seriesOhms[range];
  return temperatureFromOhms(series/(4095/adc-1-series/parallelOhms[range]),airCurve);
}

function probeTemperature(adc,m20){
  if(adc<=0||adc>=4095)return null;
  const resistance=22100*adc/(4095-adc);
  if(!m20)return temperatureFromOhms(resistance,probeCurve);
  return bounded(1/(1/298.15+Math.log(resistance/2200)/3650)-273.15,-120,70);
}

function u24le(view,offset){
  return view.getUint16(offset,true)+view.getUint8(offset+2)*65536;
}

function readM10(view){
  const adc=view.getUint16(0x3f,true)-0xa000,range=view.getUint8(0x3e);
  const temperature=airTemperature(adc,range);
  const probeAdc=view.getUint16(0x59,true),batteryAdc=view.getUint16(0x45,true);
  const reference=u24le(view,0x32),count=u24le(view,0x35);
  let humidity=null;
  if(temperature!==null&&reference>0&&reference<0xffffff&&count>0&&count<0xffffff){
    const base=(count/reference-.8955)/.002;
    const coldCorrection=Math.max(0,-temperature)/5.5;
    humidity=clampHumidity((base+coldCorrection)*(1+Math.max(0,-30-temperature)/75));
  }
  return {temperature,humidity,probeTemperature:probeTemperature(probeAdc,false),pressureHpa:null,
    battery:batteryAdc>0&&batteryAdc<=1023?2.709*2.5*batteryAdc/1023:null,firmware:null,
    raw:{airAdc:adc>=0&&adc<=4095?adc:null,airRange:range,probeAdc,humidityCount:count,
      humidityReference:reference,batteryAdc}};
}

function readM20(view){
  const airRaw=view.getUint16(0x04,true),range=airRaw>>>12,adc=airRaw&0xfff;
  const probeAdc=view.getUint16(0x06,true),probe=probeTemperature(probeAdc,true);
  const humidityAdc=view.getUint16(0x02,true),calibration=view.getUint16(0x2f,true);
  const firmwareByte=view.getUint8(view.byteLength<70?view.byteLength-3:0x43);
  const firmware=bounded(firmwareByte,1,32);
  const pressureWord=view.getUint16(0x24,true)*256+(firmware>=7?view.getUint8(0x16):0);
  const batteryAdc=view.getUint8(0x26);
  let humidity=null;
  if(probe!==null&&humidityAdc<48000&&calibration>0&&calibration!==0xffff){
    const ratio=6.5*(calibration+80000)/((humidityAdc+80000)*(1-.00058*(probe-25)));
    humidity=clampHumidity(polynomial(ratio,humidityCurve));
  }
  return {temperature:airTemperature(adc,range),humidity,probeTemperature:probe,
    pressureHpa:firmware===null?null:bounded(pressureWord/4096,.1,1200),
    battery:batteryAdc?3.3*batteryAdc/255:null,firmware,
    raw:{airAdc:adc,airRange:range,probeAdc,humidityAdc,humidityCalibration:calibration,pressureWord,batteryAdc}};
}

export function readMeteomodemSensors(view,model){
  return model==='M20'?readM20(view):readM10(view);
}
