const standards = {
  NTSC: { lineHz: 15750000 / 1001, fieldLines: 262.5, height: 240 },
  PAL: { lineHz: 15625, fieldLines: 312.5, height: 288 },
};

function percentile(values, fraction) {
  const sorted = Array.from(values).sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * fraction)];
}

export function decodeFpvField(buffer, { format, rate, standard, inverted = false }) {
  const profile = standards[standard];
  if (!profile || !Number.isInteger(rate) || rate < 8000000 || rate > 20000000)
    throw Error('Escolha NTSC ou PAL e uma taxa entre 8 e 20 MS/s.');
  const pairBytes = format === 'ci8' ? 2 : format === 'cf32_le' ? 8 : 0;
  if (!pairBytes || !buffer.byteLength || buffer.byteLength % pairBytes || buffer.byteLength > 32 * 1024 * 1024)
    throw Error('Use um arquivo I/Q CI8 ou CF32 LE completo, de até 32 MiB.');
  const line = rate / profile.lineHz;
  const count = Math.min(buffer.byteLength / pairBytes, Math.ceil(line * profile.fieldLines * 3.5));
  if (count < Math.ceil(line * (profile.height + 20)))
    throw Error('O arquivo é curto demais para conter um campo de vídeo.');

  const input = format === 'ci8' ? new Int8Array(buffer) : new Float32Array(buffer);
  const integrated = new Float64Array(count);
  let previousI = input[0], previousQ = input[1], carrierPairs = 0;
  const polarity = inverted ? -1 : 1;
  for (let k = 1; k < count; k++) {
    const i = input[k * 2], q = input[k * 2 + 1];
    if (!Number.isFinite(i) || !Number.isFinite(q)) throw Error('O I/Q contém amostra numérica inválida.');
    if ((i || q) && (previousI || previousQ)) carrierPairs++;
    integrated[k] = integrated[k - 1] + polarity * Math.atan2(q * previousI - i * previousQ, i * previousI + q * previousQ);
    previousI = i;
    previousQ = q;
  }
  if (carrierPairs < count * 0.8) throw Error('Sem portadora suficiente para sincronizar o vídeo.');
  const average = (a, b) => {
    const first = Math.round(a), last = Math.round(b);
    return (integrated[last] - integrated[first]) / (last - first);
  };
  const bins = 64, folded = new Float64Array(bins);
  const lineCount = Math.floor((count - 2) / line);
  for (let row = 0; row < lineCount; row++) {
    for (let bin = 0; bin < bins; bin++) {
      const start = (row + bin / bins) * line;
      folded[bin] += average(start, start + line / bins) / lineCount;
    }
  }
  let phase = 0;
  for (let bin = 1; bin < bins; bin++) if (folded[bin] < folded[phase]) phase = bin;
  const sync = folded[phase], blank = percentile(folded, 0.2);
  const syncDepth = blank - sync;
  if (syncDepth < 0.055 || syncDepth < (percentile(folded, 0.9) - sync) * 0.10)
    throw Error('Sincronismo de linha insuficiente. Confira a taxa, o padrão e a polaridade.');

  // Phase identifies the tip of the horizontal sync pulse. Broad, repeated pulses mark vertical sync.
  const phaseSamples = phase * line / bins;
  const firstActive = 0.135, lastActive = 0.91;
  const threshold = sync + syncDepth * 0.52;
  let broadRun = 0, recentVerticalEnd = -Infinity, firstRow = -1;
  for (let row = 0; row < lineCount - 1; row++) {
    const start = phaseSamples + row * line;
    let low = 0;
    for (let cell = 0; cell < 16; cell++) {
      if (average(start + cell * line / 16, start + (cell + 1) * line / 16) < threshold) low++;
    }
    if (low >= 10) broadRun++;
    else if (broadRun) {
      if (broadRun >= 2) recentVerticalEnd = row;
      broadRun = 0;
    }
    const skipAfterSync = standard === 'NTSC' ? 12 : 16;
    if (row === recentVerticalEnd + skipAfterSync && row + profile.height <= lineCount - 1) {
      firstRow = row;
      break;
    }
  }
  if (firstRow < 0) throw Error('O arquivo não contém um campo completo após o sincronismo vertical.');

  const width = 320, height = profile.height, values = new Float32Array(width * height);
  const step = (lastActive - firstActive) * line / width;
  const histogram = [];
  for (let row = 0; row < height; row++) {
    const start = phaseSamples + (firstRow + row + firstActive) * line;
    for (let col = 0; col < width; col++) {
      const pixel = row * width + col;
      const middle = start + (col + .5) * step;
      values[pixel] = average(middle - rate / 4000000, middle + rate / 4000000);
      if (pixel % 8 === 0) histogram.push(values[pixel]);
    }
  }
  const black = percentile(histogram, .02), white = percentile(histogram, .98);
  const span = Math.max(white - black, 0.045);
  const pixels = Uint8Array.from(values, value => Math.round(255 * Math.max(0, Math.min(1, (value - black) / span))));
  return { pixels, width, height, standard, lineHz: profile.lineHz, firstSample: Math.round(firstRow * line + phaseSamples), syncDepth };
}
