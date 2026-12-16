import {burstMonitor} from './burst-monitor.js';
import {liveIqHistory} from './live-iq-history.js';
import {inspectModeSIq} from './mode-s.js';
import {pilotMaxClips} from './replay-pilot.js';

const ramBytes = 64 * 1024 * 1024;

export function livePilot(rate, center, rule, save) {
  const before = Math.round(rate * rule.before);
  const after = Math.round(rate * rule.after);
  // Room for the complete window and two receiver blocks at typical rates.
  const ringBytes = (before + after + Math.ceil(rate * 1.5)) * 2;
  if (ringBytes > ramBytes) throw Error('A janela excede 64 MiB de memória. Reduza os segundos ou a taxa I/Q.');
  const ring = liveIqHistory(rate, ringBytes, ringBytes / (2 * rate));
  const monitor = burstMonitor(rate, center);
  const groups = new Map();
  const jobs = [];
  let last = null, origin = null, allocated = 0, currentEnd = null;
  let stopped = false, saving = false, alerted = 0, excluded = 0;
  const eligible = rate >= 2e6 && Math.abs(center - 1090e6) + 1e6 <= rate * .5;

  function snapshot() {
    return {jobs, alerts: alerted, bytes: allocated, excluded, active: !stopped};
  }

  function detect(iq, first) {
    monitor.push(iq, first);
    const i = monitor.events.indexOf(last);
    const recent = i < 0 ? monitor.events : monitor.events.slice(0, i);
    last = monitor.events[0] ?? null;
    for (const event of recent.slice().reverse()) {
      let group = groups.get(event.group);
      if (!group) {
        if (groups.size >= pilotMaxClips) {
          excluded++;
          continue;
        }
        group = {count: 0, confirmations: [], job: null};
        groups.set(event.group, group);
      }
      group.count++;
      if (eligible && event.first >= ring.first && event.end - event.first >= Math.ceil(rate * .000064) &&
          event.end - event.first <= Math.ceil(rate * .003)) {
        const frames = inspectModeSIq(ring.read(event.first, event.end), rate, event.first).frames;
        for (const frame of frames) {
          if (frame.parity !== 'CRC completo') continue;
          group.confirmations.push({protocol: 'Mode S', sample: frame.position,
            end: frame.position + Math.ceil((8 + frame.hex.length * 4) * rate / 1e6)});
        }
      }
      group.confirmations = group.confirmations.filter(item =>
        item.sample >= Math.min(ring.first, group.job?.status === 'aguardando' ? group.job.first : ring.first));
      if (group.job) group.job.count = group.count;
      if (group.count !== rule.repetitions) continue;
      const start = Math.max(ring.first, event.first - before);
      const end = event.end + after;
      const bytes = (end - start) * 2;
      const job = {group: event.group, frequencyHz: event.frequencyHz, first: start, end, trigger: event.first,
        count: group.count, incomplete: start !== event.first - before, bytes,
        status: allocated + bytes > rule.maxBytes ? 'limite' : 'aguardando', alert: false};
      if (job.status === 'aguardando') allocated += bytes;
      jobs.push(job);
      group.job = job;
    }
  }

  function flush() {
    if (saving || stopped) return;
    const job = jobs.find(item => item.status === 'aguardando' && item.end <= ring.end);
    if (!job) return;
    if (job.first < ring.first) {
      job.status = 'expirado';
      allocated -= job.bytes;
      return;
    }
    const iq = ring.read(job.first, job.end);
    job.confirmed = groups.get(job.group).confirmations.find(item => item.sample >= job.first && item.end <= job.end) ?? null;
    job.status = 'gravando';
    saving = true;
    const time = new Date(origin + job.first * 1000 / rate).toISOString();
    const frozen = {...job, iq, time};
    void (async () => {
      try {
        await save(frozen);
        job.status = 'salvo';
        job.alert = !rule.confirmedOnly || Boolean(job.confirmed);
        if (job.alert) alerted++;
      } catch (error) {
        // Keep this reservation after an error. The write may have reached disk.
        job.status = 'erro';
        job.error = error.message;
      } finally {
        saving = false;
        flush();
      }
    })();
  }

  function stop(reason = 'parado') {
    stopped = true;
    for (const job of jobs) {
      if (job.status !== 'aguardando') continue;
      job.status = reason;
      allocated -= job.bytes;
    }
  }

  return {
    snapshot,
    stop,
    push(iq, first, time) {
      if (stopped) return;
      if (currentEnd !== null && first !== currentEnd) {
        stop('lacuna');
        return;
      }
      currentEnd = first + iq.length / 2;
      origin ??= Date.parse(time) - currentEnd * 1000 / rate;
      ring.push(iq, first);
      detect(iq, first);
      flush();
    }
  };
}
