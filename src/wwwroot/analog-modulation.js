import {fftSpectrum} from './signal.js';

export function analogModulation({iq, rate, referenceHz}) {
  const count = iq.length / 2;
  const size = Math.min(16384, 2 ** Math.floor(Math.log2(count)));
  const binHz = rate / size;
  if (!Number.isFinite(referenceHz) || binHz > 100 || Math.abs(referenceHz) > rate * .42) return [];
  const power = new Float64Array(size);
  let magnitude = 0, squared = 0;
  for (let i = 0; i < iq.length; i += 2) {
    const energy = iq[i] ** 2 + iq[i + 1] ** 2;
    magnitude += Math.sqrt(energy);
    squared += energy;
  }
  const envelopeCv = Math.sqrt(Math.max(0, count * squared / magnitude ** 2 - 1));
  for (let slice = 0; slice < 3; slice++) {
    const spectrum = fftSpectrum(iq, size, Math.round((count - size) * slice / 2), true);
    for (let k = 0; k < size; k++) power[k] += spectrum[k];
  }
  const sorted = power.slice().sort();
  const floor = sorted[Math.floor(size * .5)];
  const center = size / 2 + Math.round(referenceHz / binHz);
  let peak = 0;
  for (let k = 1; k < size; k++) if (power[k] > power[peak]) peak = k;
  if (!power[peak] || (floor > 0 && power[peak] / floor < 25)) return [];
  let total = 0, carrier = 0, left = 0, right = 0, outsideVoice = 0, sideSquares = 0;
  const tolerance = Math.max(75, 2 * binHz);
  for (let k = 0; k < size; k++) {
    const value = Math.max(0, power[k] - 3 * floor);
    const hz = (k - center) * binHz;
    total += value;
    if (Math.abs(hz) <= tolerance) carrier += value;
    else {
      if (hz < 0) left += value;
      else right += value;
      if (Math.abs(hz) < 200 || Math.abs(hz) > 3600) outsideVoice += value;
      sideSquares += value * value;
    }
  }
  if (!(total > 0)) return [];
  const aroundPeak = power.slice(Math.max(0, peak - 2), Math.min(size, peak + 3))
    .reduce((sum, value) => sum + Math.max(0, value - 3 * floor), 0) / total;
  const fraction = carrier / total;
  const symmetry = Math.min(left, right) / Math.max(left, right, Number.MIN_VALUE);
  const linewidth = binHz * (left + right) ** 2 / Math.max(sideSquares, Number.MIN_VALUE);
  const carrierHz = (peak - size/2) * binHz;
  const evidence = {carrierHz, referenceHz, envelopeCv, analogSymmetry: symmetry,
    analogCarrier: fraction, analogSpread: linewidth, analogRbw: binHz};
  if (aroundPeak > .94 && envelopeCv < .23 && Math.abs(carrierHz - referenceHz) <= tolerance)
    return [{family:'CW',variant:'Portadora estreita compatível com CW',evidence}];
  if (fraction > .27 && fraction < .92 && symmetry > .58 && envelopeCv > .14 &&
      outsideVoice < .2 * (left + right))
    return [{family:'AM',variant:'Portadora e duas bandas laterais simétricas',evidence}];
  if (envelopeCv < .17 && fraction < .86 && symmetry > .30 && linewidth > 380)
    return [{family:'FM',variant:'Envelope constante e excursão bilateral',evidence}];
  if (fraction < .08 && symmetry < .12 && outsideVoice < .1 * total && linewidth >= 220 && envelopeCv > .14)
    return [{family:'SSB',variant:right>left?'USB em relação à referência':'LSB em relação à referência',evidence}];
  return [];
}