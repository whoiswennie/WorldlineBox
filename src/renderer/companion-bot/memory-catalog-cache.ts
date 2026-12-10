import type { BotMemoryCatalog } from '../../shared/companion-bot-memory';

type Page = { catalog?: BotMemoryCatalog; readAt?: number; pending?: Promise<BotMemoryCatalog> };

/** Kept by the chat workspace so closing the dialog does not discard a slow read. */
export class MemoryCatalogCache {
  private readonly pages = new Map<string, Page>();

  clear() { this.pages.clear(); }
  peek(key: string) { return this.pages.get(key)?.catalog; }

  read(key: string, fetch: () => Promise<BotMemoryCatalog>, force: boolean): Promise<BotMemoryCatalog> {
    const page = this.pages.get(key) ?? {};
    this.pages.delete(key);
    this.pages.set(key, page);
    if (this.pages.size > 16) this.pages.delete(this.pages.keys().next().value!);
    if (page.pending) return page.pending;
    if (!force && page.catalog && Date.now() - page.readAt! < 30_000) return Promise.resolve(page.catalog);
    page.pending = fetch().then(catalog => {
      page.catalog = catalog;
      page.readAt = Date.now();
      return catalog;
    }).finally(() => { page.pending = undefined; });
    return page.pending;
  }
}
