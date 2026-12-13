import type pg from 'pg';

// Mark the transfer completed AND record the event in one transaction.
// The event id is the transfer id, so a retry can never create a second event.
export async function completeTransfer(
  pool: pg.Pool,
  id: string,
  fromAccountId: string,
  toAccountId: string,
  amountMinor: number,
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "UPDATE transfers SET status = 'completed', reason = NULL, updated_at = now() WHERE id = $1",
      [id],
    );
    await client.query(
      `INSERT INTO outbox (event_id, type, payload)
       VALUES ($1, 'transfer.completed', $2)
       ON CONFLICT (event_id) DO NOTHING`,
      [id, JSON.stringify({ transferId: id, fromAccountId, toAccountId, amountMinor })],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Every 2 seconds, send unsent events to the fraud service, oldest first.
// If fraud is down, stop and try again later. Nothing is lost.
export function startRelay(
  pool: pg.Pool,
  log: { warn: (...args: any[]) => void },
  fraudUrl: string,
  timeoutMs: number,
) {
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const { rows } = await pool.query(
        'SELECT id, event_id, type, payload FROM outbox WHERE sent_at IS NULL ORDER BY id LIMIT 20',
      );
      for (const r of rows) {
        try {
          const res = await fetch(`${fraudUrl}/events`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ eventId: r.event_id, type: r.type, data: r.payload }),
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!res.ok) throw new Error(`fraud returned ${res.status}`);
          await pool.query('UPDATE outbox SET sent_at = now() WHERE id = $1', [r.id]);
        } catch (err) {
          log.warn({ err: String(err) }, 'relay: fraud unavailable, will retry');
          break;
        }
      }
    } catch (err) {
      log.warn({ err: String(err) }, 'relay: database error, will retry');
    } finally {
      running = false;
    }
  }, 2000);
}
