import {fftSpectrum} from './signal.js';

export const rfMetricFftSize = 2048;

export function summarize(values) {
  const data = values.filter(Number.isFinite);
  if (!data.length) return null;
  const mean = data.reduce((sum, value) => sum + value, 0) / data.length;
  let min=Infinity,max=-Infinity;
  for(const value of data){min=Math.min(min,value);max=Math.max(max,value);}
  return {
    count: data.length, min, max, mean,
    deviation: Math.sqrt(data.reduce((sum, value) => sum + (value - mean) ** 2, 0) / data.length)
  };
}

// Full capture band, excluding the DC main lobe. Estimate the mean
// white-noise power from the median of exponential periodogram bins.
export function bandSnrDb(levels, floor) {
  if (!Number.isFinite(floor) || floor <= -119.9) return null;
  const noise = 10 ** (floor / 10) / Math.LN2;
  let power = 0, count = 0, peak = -Infinity;
  for (let i = 0; i < levels.length; i++) {
    if (Math.abs(i - levels.length / 2) <= 2) continue;
    power += 10 ** (levels[i] / 10);
    peak = Math.max(peak, levels[i]);
    count++;
  }
  const ratio = power / (count * noise) - 1;
  return peak >= floor + 12 && ratio >= 1 && Number.isFinite(ratio)
    ? 10 * Math.log10(ratio) : null;
}

export function rfMetrics(capture, position = 0, size = rfMetricFftSize) {
  const samples = capture.iq.length / 2;
  const offset = Math.floor(position * Math.max(0, samples - size));
  const levels = fftSpectrum(capture.iq, size, offset);
  let peakIndex = 0;
  for (let i = 1; i < levels.length; i++) if (levels[i] > levels[peakIndex]) peakIndex = i;
  const sorted = levels.slice().sort((a, b) => a - b);
  const floor = sorted[size / 2];
  const binHz = capture.rate / size;
  const bins = levels.map(level => Math.max(0, 10 ** (level / 10) - 10 ** ((floor + 6) / 10)));
  const total = bins.reduce((sum, bin) => sum + bin, 0);
  let left = 0, right = bins.length - 1;
  if (total > 0) {
    let sum = 0;
    while (left < right && sum + bins[left] < total * .005) sum += bins[left++];
    sum = 0;
    while (right > left && sum + bins[right] < total * .005) sum += bins[right--];
  }
  const count = Math.min(size, samples - offset);
  let energy = 0, clips = 0, dcI = 0, dcQ = 0;
  const histogram = Array(32).fill(0);
  for (let i = 0; i < count; i++) {
    const inPhase = capture.iq[(i + offset) * 2], quadrature = capture.iq[(i + offset) * 2 + 1];
    dcI += inPhase; dcQ += quadrature;
    energy += inPhase ** 2 + quadrature ** 2;
    if (Math.max(Math.abs(inPhase), Math.abs(quadrature)) >= 127) clips++;
    histogram[(inPhase + 128) >> 3]++;
    histogram[(quadrature + 128) >> 3]++;
  }
  const rms = Math.sqrt(energy / Math.max(1, count)) / 128;
  return {
    snrDb: count === size && !clips ? bandSnrDb(levels, floor) : null,
    levels, histogram, binHz, samples: count, firstSample: offset, floor, peak: levels[peakIndex],
    offsetHz: (peakIndex - size / 2) * binHz,
    occupiedHz: total > 0 && levels[peakIndex] > floor + 6 ? (right - left + 1) * binHz : null,
    rmsDb: rms > 0 ? 20 * Math.log10(rms) : null,
    clips: count ? clips / count * 100 : null, dc: Math.hypot(dcI, dcQ) / Math.max(1, count) / 128 * 100
  };
}

export const sensorKey = row => JSON.stringify([row.model ?? '', row.id ?? '', row.channel ?? '']);

export function sensorChannels(rows, metric) {
  const groups = new Map();
  for (const row of rows) {
    const key = sensorKey(row);
    if (!groups.has(key)) groups.set(key, {key, row, values: []});
    const group = groups.get(key);
    group.row = row;
    if (Number.isFinite(row[metric])) group.values.push(row[metric]);
  }
  return [...groups.values()];
}

export function telemetryLimit(value,rule){
  if(!rule||!Number.isFinite(value))return null;
  if(rule.minimum!==null&&value<rule.minimum)return 'below';
  if(rule.maximum!==null&&value>rule.maximum)return 'above';
  return 'within';
}
export function validTelemetryRule(rule){
  if(!rule||typeof rule.key!=='string'||rule.key.length>400)return false;
  const {minimum,maximum}=rule;
  return (minimum===null||Number.isFinite(minimum))&&(maximum===null||Number.isFinite(maximum))&&
    (minimum!==null||maximum!==null)&&(minimum===null||maximum===null||minimum<=maximum);
}

export function validSensorDelay(rule){
  return Boolean(rule&&typeof rule.key==='string'&&rule.key.length<=2048&&typeof rule.label==='string'&&
    rule.label.length<=300&&Number.isInteger(rule.minutes)&&rule.minutes>=1&&rule.minutes<=10080&&
    (rule.absentMinutes==null||Number.isInteger(rule.absentMinutes)&&
      rule.absentMinutes>rule.minutes&&rule.absentMinutes<=43200)&&
    (rule.sinceUtc==null||typeof rule.sinceUtc==='string'&&Number.isFinite(Date.parse(rule.sinceUtc))));
}

export function sensorDelay(records,minutes,now){
  const newest=(records??[]).reduce((latest,record)=>{
    const time=Date.parse(record.recordedUtc);
    return Number.isFinite(time)?Math.max(latest,time):latest;
  },-Infinity);
  if(!Number.isFinite(newest))return {status:'missing',minutes:null,utc:null};
  if(newest>now)return {status:'future',minutes:null,utc:new Date(newest).toISOString()};
  const age=(now-newest)/60000;
  return {status:age>=minutes?'late':'recent',minutes:age,utc:new Date(newest).toISOString()};
}

const firstReading = (...values) => values.find(Number.isFinite) ?? null;
const converted = (value, factor, offset=0) => Number.isFinite(value) ? (value+offset)*factor : null;

export function weatherStations(rows,includeHistory=false) {
  const groups = new Map();
  for (const row of rows) {
    if (typeof row?.model !== 'string' || !row.model || row.type === 'TPMS') continue;
    const sample = {
      time: typeof row.time === 'string' || Number.isFinite(row.time) ? row.time : '',
      temperature: firstReading(row.temperature_C, converted(row.temperature_F, 5/9, -32)),
      humidity: firstReading(row.humidity),
      pressure: firstReading(row.pressure_hPa, converted(row.pressure_psi, 68.9475729)),
      wind: firstReading(row.wind_avg_km_h, converted(row.wind_avg_m_s, 3.6), converted(row.wind_avg_mi_h, 1.609344)),
      gust: firstReading(row.wind_max_km_h, converted(row.wind_max_m_s, 3.6), converted(row.wind_max_mi_h, 1.609344)),
      rain: firstReading(row.rain_mm, converted(row.rain_in, 25.4)),
      direction: firstReading(row.wind_dir_deg)
    };
    if (sample.humidity < 0 || sample.humidity > 100) sample.humidity = null;
    if (sample.direction < 0 || sample.direction > 360) sample.direction = null;
    if (sample.direction === 360) sample.direction = 0;
    if (!Object.entries(sample).some(([field,value])=>field!=='time' && value!==null)) continue;
    if(includeHistory){
      sample.recordedUtc=row.recordedUtc;
      sample.source=row.observationSource;
    }
    const key = sensorKey(row);
    if (!groups.has(key)) groups.set(key, {key, model:row.model, id:row.id ?? '', channel:row.channel ?? '', samples:[]});
    groups.get(key).samples.push(sample);
  }
  return [...groups.values()];
}

function timedReadings(samples,metric,timeSource,strict){
  const conflicts=new Set();
  const ordered=new Map();
  let untimed=0,duplicate=0,missing=0;
  for(const sample of samples){
    const value=sample[metric],stamp=sample[timeSource];
    if(!Number.isFinite(value)){missing++;continue;}
    const explicit=typeof stamp==='string'&&/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(stamp);
    const precise=explicit&&!/[T ]24:|\.\d{3}\d*[1-9]\d*(?:Z|[+-])/i.test(stamp);
    const utc=explicit&&(!strict||precise)?Date.parse(stamp):NaN;
    const day=explicit?Date.parse(stamp.slice(0,10)+'T00:00:00Z'):NaN;
    if(!Number.isFinite(utc)||!Number.isFinite(day)||new Date(day).toISOString().slice(0,10)!==stamp.slice(0,10)){
      untimed++;continue;
    }
    if(ordered.has(utc)){
      duplicate++;
      if(strict&&ordered.get(utc).value!==value)conflicts.add(utc);
    }
    ordered.set(utc,{utc,value});
  }
  for(const utc of conflicts)ordered.delete(utc);
  return {points:[...ordered.values()].sort((a,b)=>a.utc-b.utc),untimed,duplicate,missing,conflicts:conflicts.size};
}

function nearestReading(ordered,utc){
  let start=0,end=ordered.length;
  while(start<end){
    const middle=(start+end)>>1;
    if(ordered[middle].utc<utc)start=middle+1;
    else end=middle;
  }
  const before=ordered[start-1],after=ordered[start];
  if(!before||!after)return before??after;
  return utc-before.utc<=after.utc-utc?before:after;
}

export function compareWeatherStations(a,b,metric,timeSource,toleranceMs){
  if(!['temperature','humidity','pressure','wind','gust'].includes(metric)||
    !['time','recordedUtc'].includes(timeSource)||!Number.isInteger(toleranceMs)||(toleranceMs!==0&&toleranceMs<1000)||toleranceMs>3600000)
    throw new Error('Confira a variável, a referência UTC e a tolerância da comparação.');
  const first=timedReadings(a,metric,timeSource,toleranceMs===0),second=timedReadings(b,metric,timeSource,toleranceMs===0),pairs=[];
  for(const left of first.points){
    const right=nearestReading(second.points,left.utc);
    if(!right||Math.abs(right.utc-left.utc)>toleranceMs||nearestReading(first.points,right.utc)!==left)continue;
    pairs.push({utcA:left.utc,utcB:right.utc,a:left.value,b:right.value,lagMs:right.utc-left.utc,delta:right.value-left.value});
  }
  return {pairs,first,second,delta:summarize(pairs.map(pair=>pair.delta))};
}

export function windDistribution(samples){
  const directions=['N','NE','L','SE','S','SO','O','NO'];
  const sectors=directions.map((direction,index)=>({direction,azimuth:index*45,counts:[0,0,0]}));
  let calm=0,missing=0,measured=0;
  for(const {direction,wind} of samples){
    if(wind===0){calm++;continue;}
    if(!Number.isFinite(wind)||wind<0||!Number.isFinite(direction)){
      missing++;
      continue;
    }
    const index=Math.floor((((direction%360+360)%360)+22.5)/45)%8;
    sectors[index].counts[wind<10?0:wind<25?1:2]++;
    measured++;
  }
  return {sectors,calm,missing,measured};
}

export function imageLevels(context, width, height) {
  const {data} = context.getImageData(0, 0, width, height);
  const histogram = Array(32).fill(0);
  const levels = Array(256).fill(0);
  let sum = 0, count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const light = Math.round(.2126 * data[i] + .7152 * data[i + 1] + .0722 * data[i + 2]);
    histogram[light >> 3]++;
    levels[light]++;
    sum += light;
    count++;
  }
  return {histogram, levels, count, mean: count ? sum / count : null};
}
