export const pilotMaxSamples = 24_000_000;
export const pilotMaxClips = 128;

export function replayPilotPlan(events, {rate, samples, firstSample}, rule) {
  const before = Math.round(rate * rule.before);
  const after = Math.round(rate * rule.after);
  const groups = new Map();
  const clips = [];
  let bytes = 0;
  let skipped = 0;
  for (const event of events) {
    const group = groups.get(event.group) ?? {count: 0, confirmations: [], clip: null};
    groups.set(event.group, group);
    group.count++;
    if (event.confirmed) group.confirmations.push(event.confirmed);
    if (group.count === rule.repetitions) {
      if (clips.length >= pilotMaxClips) {
        skipped++;
        continue;
      }
      const from = event.first - before;
      const to = event.end + after;
      const first = Math.max(0, from);
      const end = Math.min(samples, to);
      const clipBytes = (end - first) * 2;
      const clip = {
        group: event.group, occurrencesAtTrigger: group.count, frequencyHz: event.frequencyHz,
        first, end, sourceFirst: firstSample + first, sourceEnd: firstSample + end,
        trigger: firstSample + event.first, bytes: clipBytes, incomplete: first !== from || end !== to,
        status: bytes + clipBytes > rule.maxBytes ? 'limite' : 'previsto'
      };
      if (clip.status === 'previsto') bytes += clipBytes;
      group.clip = clip;
      clips.push(clip);
    }
  }
  let alerts = 0;
  for (const group of groups.values()) {
    if (!group.clip) continue;
    const clip = group.clip;
    clip.totalOccurrences = group.count;
    clip.confirmed = group.confirmations.find(item => item.sample >= clip.sourceFirst && item.end <= clip.sourceEnd) ?? null;
    clip.alert = clip.status === 'previsto' && (!rule.confirmedOnly || Boolean(clip.confirmed));
    if (clip.alert) alerts++;
  }
  return {clips, bytes, alerts, skipped};
}