type Handler = (payload: never) => void;

/** 进程内事件总线：壳层事件与插件命名空间事件共用，但插件事件会加上 plugin:<id>: 前缀。 */
class EventBus {
  private handlers = new Map<string, Set<Handler>>();

  on<T>(event: string, handler: (payload: T) => void): () => void {
    const set = this.handlers.get(event) ?? new Set<Handler>();
    set.add(handler as Handler);
    this.handlers.set(event, set);
    return () => {
      set.delete(handler as Handler);
      if (set.size === 0) this.handlers.delete(event);
    };
  }

  emit<T>(event: string, payload?: T): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const handler of [...set]) {
      try {
        (handler as (value: T | undefined) => void)(payload);
      } catch (error) {
        console.error(`[event-bus] handler for "${event}" failed`, error);
      }
    }
  }

  clear(): void {
    this.handlers.clear();
  }
}

export const eventBus = new EventBus();
