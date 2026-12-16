import {burstMonitor} from './burst-monitor.js';
import {inspectModeSIq} from './mode-s.js';
import {pilotMaxSamples, replayPilotPlan} from './replay-pilot.js';

self.onmessage = ({data: {iq, rate, center, firstSample, rule}}) => {
  try {
    const samples = iq.length / 2;
    if (samples > pilotMaxSamples) throw Error('A prévia aceita até 24 milhões de pares. Abra um recorte menor.');
    const monitor = burstMonitor(rate, center);
    const block = 32768;
    const events = [];
    let last = null;
    function collect() {
      const current = monitor.events.indexOf(last);
      const pending = current < 0 ? monitor.events : monitor.events.slice(0, current);
      for (let i = pending.length - 1; i >= 0; i--) events.push(pending[i]);
      last = monitor.events[0] ?? null;
    }
    for (let first = 0; first < samples; first += block) {
      const end = Math.min(samples, first + block);
      monitor.push(iq.subarray(first * 2, end * 2), first);
      collect();
    }
    monitor.finishReplay();
    collect();
    // A frame confirms only the monitored interval where its own CRC validated.
    if (rate >= 2e6 && Math.abs(center - 1090e6) + 1e6 <= rate * .5) {
      for (const event of events) {
        if (event.end - event.first < rate * .000064) continue;
        const range = iq.subarray(event.first * 2, event.end * 2);
        const frames = inspectModeSIq(range, rate, firstSample + event.first).frames;
        const verified = frames.find(frame => frame.parity === 'CRC completo');
        if (verified) event.confirmed = {protocol: 'Mode S', integrity: 'CRC completo', sample: verified.position, end: verified.position + Math.ceil((8 + verified.hex.length * 4) * rate / 1e6)};
      }
    }
    events.sort((a, b) => a.first - b.first || a.group - b.group);
    self.postMessage({result: replayPilotPlan(events, {rate, samples, firstSample}, rule), events: events.length});
  } catch (error) {
    self.postMessage({error: error.message});
  }
};
