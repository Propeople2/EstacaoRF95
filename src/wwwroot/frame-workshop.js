const preamble = [0xD3, 0x91];
const samplesPerSymbol = 8;
const rate = 48000;
const maxFields = 16;
const maxBytes = preamble.length + maxFields + 2;
const fileLimit = maxBytes * 8 * samplesPerSymbol * 2;
const hex = bytes => Array.from(bytes, byte => byte.toString(16).toUpperCase().padStart(2, '0')).join(' ');

export function checksum(bytes) {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
    }
  }
  return crc;
}

function validateFields(fields) {
  if (!Array.isArray(fields) || !fields.length || fields.length > maxFields)
    throw Error('Defina de 1 a 16 campos.');
  const names = new Set();
  for (const field of fields) {
    if (!field || typeof field.name !== 'string' || !/^[\p{L}_][\p{L}\p{N}_-]{0,31}$/u.test(field.name) ||
        names.has(field.name) || !Number.isInteger(field.value) || field.value < 0 || field.value > 255)
      throw Error('Use nomes únicos e valores inteiros de 0 a 255, como temperatura=21.');
    names.add(field.name);
  }
}

function parseFields(value) {
  return value.trim().split(/\r?\n/).filter(line => line.trim()).map(line => {
    const match = /^\s*([^=]+?)\s*=\s*(\d{1,3})\s*$/.exec(line);
    if (!match) throw Error('Use um campo por linha no formato nome=valor.');
    return {name: match[1], value: Number(match[2])};
  });
}

export function encode(fields, corrupt = false) {
  validateFields(fields);
  const payload = fields.map(field => field.value);
  const crc = checksum(payload);
  const frame = Uint8Array.from([...preamble, ...payload, crc >>> 8, crc & 255]);
  if (corrupt) frame[preamble.length] ^= 1;
  const iq = new Int8Array(frame.length * 8 * samplesPerSymbol * 2);
  let pos = 0;
  for (const byte of frame) {
    for (let bit = 7; bit >= 0; bit--) {
      const amplitude = (byte & (1 << bit)) ? 88 : -88;
      for (let sample = 0; sample < samplesPerSymbol; sample++) {
        iq[pos] = amplitude;
        pos += 2;
      }
    }
  }
  return {iq, frame};
}

export function decode(iq, fields) {
  validateFields(fields);
  const byteCount = preamble.length + fields.length + 2;
  if (iq.length !== byteCount * 8 * samplesPerSymbol * 2)
    throw Error('I/Q truncado ou quantidade de campos incompatível com a receita.');
  const bytes = new Uint8Array(byteCount);
  let pos = 0;
  for (let i = 0; i < bytes.length; i++) {
    for (let bit = 0; bit < 8; bit++) {
      let amplitude = 0;
      for (let sample = 0; sample < samplesPerSymbol; sample++, pos += 2) amplitude += iq[pos];
      if (Math.abs(amplitude) < samplesPerSymbol * 24)
        throw Error('Amplitude insuficiente no relógio fixo deste exercício.');
      bytes[i] = (bytes[i] << 1) | Number(amplitude > 0);
    }
  }
  if (!preamble.every((byte, i) => byte === bytes[i])) throw Error('Preâmbulo didático ausente.');
  const payload = bytes.slice(preamble.length, -2);
  const received = (bytes.at(-2) << 8) | bytes.at(-1);
  const calculated = checksum(payload);
  const accepted = received === calculated;
  return {bytes, received, calculated, accepted, fields: accepted ?
    fields.map((field, i) => ({name: field.name, value: payload[i]})) : []};
}

function download(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], {type}));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function recipeFor(fields) {
  const examples = [false, true].map(corrupt => {
    const {frame, iq} = encode(fields, corrupt);
    const {accepted} = decode(iq, fields);
    return {corrupt, frame: hex(frame), accepted};
  });
  return {format: 'rf95-oficina-bpsk-1', rate, samplesPerSymbol, fields, examples};
}

export function installFrameWorkshop({bind, refresh, waveform}) {
  const panel = document.getElementById('frameWorkshop').content.firstElementChild.cloneNode(true);
  const find = selector => panel.querySelector(selector);
  const fieldsInput = find('textarea');
  const result = find('pre');
  const saveIq = find('[data-workshop-iq]');
  const trace = find('canvas');
  const receivedValue = find('[data-workshop-received]');
  const calculatedValue = find('[data-workshop-calculated]');
  const sampleValue = find('[data-workshop-samples]');
  let latest = null;
  let revision = 0;
  function reset() {
    revision++;
    latest = null;
    saveIq.disabled = true;
    result.textContent = 'Aguardando quadro.';
    delete panel.dataset.state;
    for (const value of [receivedValue, calculatedValue, sampleValue]) value.textContent = '—';
    refresh(trace);
    return revision;
  }
  function read(action) {
    return async (...args) => {
      try { await action(...args); }
      catch (error) { result.textContent = error.message; }
    };
  }
  function present(iq, fields, source) {
    const decoded = decode(iq, fields);
    const crcHex = value => value.toString(16).toUpperCase().padStart(4, '0');
    result.textContent = [
      source,
      'Quadro recebido · ' + hex(decoded.bytes),
      'CRC-16 recebido ' + crcHex(decoded.received) + ' · calculado ' + crcHex(decoded.calculated),
      decoded.accepted ? 'Mensagem recuperada\n' + decoded.fields.map(item => item.name + '=' + item.value).join('\n')
        : 'Quadro rejeitado · checksum divergente.'
    ].join('\n');
    latest = iq;
    saveIq.disabled = false;
    panel.dataset.state = decoded.accepted ? 'accepted' : 'rejected';
    receivedValue.textContent = crcHex(decoded.received);
    calculatedValue.textContent = crcHex(decoded.calculated);
    sampleValue.textContent = String(iq.length / 2);
    refresh(trace);
  }
  for (const [selector, corrupt] of [['[data-workshop-run]', false], ['[data-workshop-corrupt]', true]]) {
    find(selector).addEventListener('click', read(() => {
      reset();
      const fields = parseFields(fieldsInput.value);
      const {iq} = encode(fields, corrupt);
      present(iq, fields, 'Sinal sintético BPSK · 48 kS/s · ' + iq.length / 2 + ' amostras complexas');
    }));
  }
  fieldsInput.addEventListener('input', reset);
  saveIq.addEventListener('click', () => {
    if (latest) download('oficina_10M_48k.cs8', latest, 'application/octet-stream');
  });
  find('[data-workshop-recipe]').addEventListener('click', read(() => {
    const recipe = recipeFor(parseFields(fieldsInput.value));
    download('oficina-rf95.json', JSON.stringify(recipe, null, 2), 'application/json');
  }));
  find('[data-workshop-pick-recipe]').addEventListener('click', () => find('[data-workshop-open-recipe]').click());
  find('[data-workshop-pick-iq]').addEventListener('click', () => find('[data-workshop-open-iq]').click());
  find('[data-workshop-open-recipe]').addEventListener('change', read(async event => {
    const input = event.target;
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    const ticket = reset();
    if (file.size > 16384) throw Error('Receita excede 16 KiB.');
    const text = await file.text();
    if (ticket !== revision) return;
    const recipe = JSON.parse(text);
    const expected = recipeFor(recipe?.fields);
    if (recipe.format !== expected.format || recipe.rate !== rate || recipe.samplesPerSymbol !== samplesPerSymbol ||
        !Array.isArray(recipe.examples) || recipe.examples.length !== expected.examples.length ||
        expected.examples.some((example, i) => !recipe.examples[i] ||
          Object.keys(example).some(key => recipe.examples[i][key] !== example[key])))
      throw Error('Formato ou exemplos incompatíveis com a receita BPSK.');
    fieldsInput.value = recipe.fields.map(item => item.name + '=' + item.value).join('\n');
    result.textContent = 'Receita reaberta · exemplos com CRC válido e inválido conferidos.';
  }));
  find('[data-workshop-open-iq]').addEventListener('change', read(async event => {
    const input = event.target;
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    const ticket = reset();
    if (file.size > fileLimit) throw Error('Arquivo maior do que um quadro desta oficina.');
    const iq = new Int8Array(await file.arrayBuffer());
    if (ticket === revision) present(iq, parseFields(fieldsInput.value), 'Arquivo I/Q · ' + file.name);
  }));
  return host => {
    if (!host) return;
    host.append(panel);
    bind(trace, (g, w, h) => {
      const count = Math.min((latest?.length ?? 0) / 2, 48 * samplesPerSymbol);
      const data = Array.from({length:count}, (_, index) => latest[2 * index] / 128);
      waveform(g, w, h, {data, duration:count / rate * 1000, color:'#f6c486'});
    });
  };
}
