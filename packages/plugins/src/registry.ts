import type { Application, Job } from '@jobpilot/shared';

export interface JobpilotPlugin {
  readonly id: string;
  readonly name: string;
  isEnabled(): boolean;
  onApplicationRecorded?(event: { application: Application; job: Job }): Promise<void>;
}

export class PluginRegistry {
  private readonly plugins = new Map<string, JobpilotPlugin>();

  register(plugin: JobpilotPlugin): void {
    this.plugins.set(plugin.id, plugin);
  }

  list(): Array<{ id: string; name: string; enabled: boolean }> {
    return Array.from(this.plugins.values()).map((p) => ({
      id: p.id,
      name: p.name,
      enabled: p.isEnabled(),
    }));
  }

  async notifyApplicationRecorded(event: { application: Application; job: Job }): Promise<void> {
    for (const plugin of this.plugins.values()) {
      if (!plugin.isEnabled() || !plugin.onApplicationRecorded) continue;
      try {
        await plugin.onApplicationRecorded(event);
      } catch (err) {
        console.error(`Plugin ${plugin.id} hook failed:`, err);
      }
    }
  }
}
