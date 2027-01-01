/**
 * Local EventBus + transactional outbox dispatcher. SQLite journal rows are
 * polled by cursor so delivery works across processes without LISTEN/NOTIFY.
 */
import type { EventBus, EventEnvelope } from "../../contracts/src/index.ts";
import { SqliteEventJournal, type SqliteDatabaseProvider } from "../../db-sqlite/src/index.ts";
import type { OutboxRecord, SqliteJobQueue } from "./index.ts";

export class SqliteEventBus implements EventBus {
  #journal: SqliteEventJournal;
  #handlers = new Map<string, Set<(event: EventEnvelope<any>) => Promise<void> | void>>();
  #cursor: number;
  #timer: ReturnType<typeof setInterval> | null = null;
  #pollIntervalMs: number;
  #onError?: (error: unknown) => void;
  #lastError: unknown = null;
  #delivered = 0;

  constructor(options: {
    provider: SqliteDatabaseProvider;
    startCursor?: number;
    pollIntervalMs?: number;
    onError?: (error: unknown) => void;
  }) {
    this.#journal = new SqliteEventJournal(options.provider);
    this.#cursor = options.startCursor ?? 0;
    this.#pollIntervalMs = options.pollIntervalMs ?? 250;
    this.#onError = options.onError;
  }

  async publish<T>(event: EventEnvelope<T>): Promise<void> {
    this.#journal.append({
      id: event.id,
      type: event.type,
      companyId: event.companyId,
      payload: { ...event.payload as Record<string, unknown>, __timestamp: event.timestamp },
      createdAt: event.timestamp,
    });
  }

  subscribe<T>(type: string, handler: (event: EventEnvelope<T>) => Promise<void> | void): () => void {
    const set = this.#handlers.get(type) ?? new Set();
    set.add(handler as (event: EventEnvelope<any>) => Promise<void> | void);
    this.#handlers.set(type, set);
    return () => {
      set.delete(handler as (event: EventEnvelope<any>) => Promise<void> | void);
      if (set.size === 0) this.#handlers.delete(type);
    };
  }

  /** Dispatches unread journal events to local subscribers; returns delivered count. */
  async pollOnce(limit = 200): Promise<number> {
    const events = this.#journal.readAfter(this.#cursor, limit);
    let delivered = 0;
    for (const stored of events) {
      this.#cursor = Math.max(this.#cursor, stored.seq);
      const payload = stored.payload && typeof stored.payload === "object" && !Array.isArray(stored.payload)
        ? stored.payload as Record<string, unknown>
        : { value: stored.payload };
      const timestamp = typeof payload.__timestamp === "number" ? payload.__timestamp : stored.createdAt;
      const cleanPayload = { ...payload };
      delete cleanPayload.__timestamp;
      const envelope: EventEnvelope<unknown> = {
        id: stored.id,
        type: stored.type,
        companyId: stored.companyId,
        timestamp,
        payload: cleanPayload,
      };
      const handlers = [...(this.#handlers.get(stored.type) ?? []), ...(this.#handlers.get("*") ?? [])];
      for (const handler of handlers) {
        try {
          await handler(envelope);
          delivered += 1;
          this.#delivered += 1;
        } catch (error) {
          this.#lastError = error;
          this.#onError?.(error);
        }
      }
    }
    return delivered;
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      void this.pollOnce().catch((error) => {
        this.#lastError = error;
        this.#onError?.(error);
      });
    }, this.#pollIntervalMs);
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  diagnostics(): { cursor: number; delivered: number; hasError: boolean } {
    return { cursor: this.#cursor, delivered: this.#delivered, hasError: this.#lastError !== null };
  }
}

export class SqliteOutboxDispatcher {
  #queue: SqliteJobQueue;
  #bus: EventBus;
  #batchSize: number;

  constructor(options: { queue: SqliteJobQueue; bus: EventBus; batchSize?: number }) {
    this.#queue = options.queue;
    this.#bus = options.bus;
    this.#batchSize = options.batchSize ?? 100;
  }

  async dispatchOnce(now = Date.now()): Promise<{ published: number; failed: OutboxRecord[] }> {
    const records = await this.#queue.listOutbox(this.#batchSize);
    let published = 0;
    const failed: OutboxRecord[] = [];
    for (const record of records) {
      try {
        const payload = record.payload && typeof record.payload === "object" && !Array.isArray(record.payload)
          ? record.payload as Record<string, unknown>
          : { value: record.payload };
        await this.#bus.publish({
          id: record.id,
          type: record.topic,
          companyId: typeof payload.companyId === "string" ? payload.companyId : null,
          timestamp: record.createdAt,
          payload: record.payload,
        });
        await this.#queue.markOutboxPublished(record.id, now);
        published += 1;
      } catch {
        failed.push(record);
      }
    }
    return { published, failed };
  }
}
