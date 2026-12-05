export class ProviderRateLimiter {
  private readonly windows = new Map<string, number[]>();

  canProceed(providerId: string, rpmLimit: number): boolean {
    const cutoff = Date.now() - 60_000;
    const list = (this.windows.get(providerId) ?? []).filter((ts) => ts > cutoff);
    this.windows.set(providerId, list);
    return list.length < rpmLimit;
  }

  record(providerId: string): void {
    const cutoff = Date.now() - 60_000;
    const list = (this.windows.get(providerId) ?? []).filter((ts) => ts > cutoff);
    list.push(Date.now());
    this.windows.set(providerId, list);
  }
}
