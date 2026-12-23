import { UsageError } from './errors.js';

export function sinceTimestamp(value: string, now = Date.now()): number {
  const duration = /^(\d+)(d|h|w)$/.exec(value);
  if (duration !== null) {
    const amount = Number(duration[1]);
    if (!Number.isSafeInteger(amount) || amount < 1)
      throw new UsageError(`Invalid --since value: ${value}`);
    const unit = duration[2] === 'w' ? 7 * 24 : duration[2] === 'd' ? 24 : 1;
    return now - amount * unit * 60 * 60 * 1000;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new UsageError(`Invalid --since value: ${value}. Use 7d, 24h, 2w, or YYYY-MM-DD.`);
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value)
    throw new UsageError(`Invalid --since value: ${value}. Use 7d, 24h, 2w, or YYYY-MM-DD.`);
  return timestamp;
}
