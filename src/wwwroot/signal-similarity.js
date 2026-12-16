import {fftSpectrum} from './signal.js';

function centeredRhythm(pattern) {
  const sum = pattern.reduce((total, value) => total + value * value, 0);
  return Array.from({length: Math.floor(pattern.length / 4)}, (_, index) => {
    const lag = index + 1;
    let cross = 0;
    for (let t = lag; t < pattern.length; t++) cross += pattern[t] * pattern[t - lag];
    return sum ? cross / sum : 0;
  });
}

function windowSpectrum(iq, first, count, rate) {
  const size = Math.min(2048, 2 ** Math.floor(Math.log2(count)));
  const power = new Float64Array(size);
  for (let window = 0; window < 5; window++) {
    const offset = first + Math.round(window * (count - size) / 4);
    const fft = fftSpectrum(iq, size, offset, true);
    for (let bin = 0; bin < size; bin++) power[bin] += fft[bin];
  }
  const total = power.reduce((sum, value) => sum + value, 0);
  if (!total) return null;
  let lower = 0, upper = size - 1, sum = 0;
  while (lower < upper && sum + power[lower] < total * .05) sum += power[lower++];
  sum = 0;
  while (upper > lower && sum + power[upper] < total * .05) sum += power[upper--];
  return {centerHz: ((lower + upper) / 2 - size / 2) * rate / size,
    widthHz: (upper - lower + 1) * rate / size, resolutionHz: rate / size};
}

function magnitudes(iq, first, count) {
  const stride = Math.max(1, Math.floor(count / 512));
  const values = [];
  for (let sample = 0; sample < count; sample += stride) {
    const index = (first + sample) * 2;
    values.push(Math.hypot(iq[index], iq[index + 1]));
  }
  return {stride, values};
}

export function makeSignature(iq, first, count, rate, envelope) {
  const spectrum = windowSpectrum(iq, first, count, rate);
  if (!spectrum) return null;
  const rhythm = centeredRhythm(envelope.pattern);
  return {spectrum, rhythm, durationMs: 1000 * count / rate, magnitudes: magnitudes(iq, first, count)};
}

export function refineSignature(iq, around, stride, count, {magnitudes: template}) {
  const first = Math.max(0, around - stride);
  const end = Math.min(iq.length / 2 - count, around + stride);
  const n = template.values.length;
  const mean = template.values.reduce((sum, value) => sum + value, 0) / n;
  const centered = template.values.map(value => value - mean);
  const energy = centered.reduce((sum, value) => sum + value * value, 0);
  let best = null;
  for (let start = first; start <= end; start++) {
    let sum = 0, squares = 0, cross = 0;
    for (let i = 0; i < n; i++) {
      const index = 2 * (start + i * template.stride);
      const value = Math.hypot(iq[index], iq[index + 1]);
      sum += value;
      squares += value * value;
      cross += centered[i] * value;
    }
    const other = squares - sum * sum / n;
    if (energy <= 0 || other <= 0) continue;
    const score = cross / Math.sqrt(energy * other);
    if (!best || score > best.score) best = {firstSample: start, score};
  }
  return best;
}

export function compareSignatures(reference, candidate, envelopeScore) {
  if (!candidate || envelopeScore < .85) return null;
  const {widthHz, resolutionHz} = reference.spectrum;
  const widthDeltaHz = candidate.spectrum.widthHz - widthHz;
  const rhythmDelta = Math.sqrt(reference.rhythm.reduce((sum, value, i) => sum +
    (value - candidate.rhythm[i]) ** 2, 0) / reference.rhythm.length);
  if (Math.abs(widthDeltaHz) > Math.max(widthHz * .2, resolutionHz * 4) || rhythmDelta > .12) return null;
  return {score: Math.min(1, envelopeScore), widthHz: candidate.spectrum.widthHz, widthDeltaHz,
    centerHz: candidate.spectrum.centerHz, rhythmDelta, durationMs: candidate.durationMs};
}