import {peaks} from './signal.js';

const bucket = 100_000;
const frequencyKey = frequency => Math.round(frequency * 1e6 / bucket);
const matches = (a, b, tolerance) => Math.abs(a.frequency - b.frequency) <= tolerance;

export function huntVoids(range, frame) {
  if (!frame?.values?.length) return [{start: range.start, end: range.end}];
  const {values, covered} = frame;
  const step = (range.end - range.start) / values.length;
  const holes = [];
  let missing = null;
  for (let i = 0; i <= values.length; i++) {
    const present = i === values.length || (covered?.length === values.length ? covered[i] : Number.isFinite(values[i]));
    if (!present && missing === null) missing = i;
    if (present && missing !== null) {
      holes.push({start: range.start + missing * step, end: range.start + i * step});
      missing = null;
    }
  }
  return holes;
}

export function huntCandidates(range, frames, objective, known) {
  const tolerance = Math.max(.015, (range.end - range.start) / Math.max(...frames.map(frame => frame.values.length)));
  const candidates = [];
  for (const [pass, frame] of frames.entries()) {
    for (const peak of peaks(frame.values, range.start, range.end, range.threshold, 20, frame)) {
      if (!Number.isFinite(peak.frequency)) continue;
      let candidate = candidates.find(item => matches(item, peak, tolerance));
      if (!candidate) {
        candidate = {...peak, passes: new Set()};
        candidates.push(candidate);
      }
      if (peak.level > candidate.level) Object.assign(candidate, peak);
      candidate.passes.add(pass);
    }
  }
  const rows = candidates.map(item => {
    const previous = known.has(frequencyKey(item.frequency));
    const observations = item.passes.size;
    const reason = objective === 'new' ? (previous ? 'Visto em busca anterior' : 'Novo no histórico desta faixa') :
      objective === 'repeat' ? observations+' de '+frames.length+' passagens iniciais' : 'Pico de '+item.level.toFixed(1)+' dB';
    return {frequency:item.frequency,level:item.level,width:item.width,previous,observations,reason,revisits:[],
      tolerance,score:objective==='new'?(previous?0:200)+item.level:
        objective==='repeat'?observations*200+item.level:item.level};
  });
  return rows.sort((a,b)=>b.score-a.score||a.frequency-b.frequency).slice(0,3);
}

export function huntProbe(range, candidate) {
  const mid = Math.floor(candidate.frequency);
  return {start: Math.max(range.start, mid - 1), end: Math.min(range.end, mid + 2)};
}

export function huntObservation(range, candidate, frame, threshold) {
  const nearby = peaks(frame.values,range.start,range.end,threshold,64,frame).filter(peak =>
    matches(candidate,peak,Math.max(candidate.tolerance,(range.end-range.start)/frame.values.length)));
  const found = nearby[0];
  if (found) return {state:'detectado',frequency:found.frequency,level:found.level};
  const unvisited = huntVoids(range,frame).some(gap=>candidate.frequency>=gap.start&&candidate.frequency<gap.end);
  return {state:unvisited?'sem cobertura':'abaixo do limiar'};
}

export function huntRemember(known, candidates) {
  for (const item of candidates) {
    if (item.revisits.some(visit=>visit.state==='detectado')) known.add(frequencyKey(item.frequency));
  }
  while (known.size>500) known.delete(known.values().next().value);
}