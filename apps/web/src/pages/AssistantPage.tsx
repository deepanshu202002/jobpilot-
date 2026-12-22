import { AssistantChatPanel } from '../components/AssistantChatPanel.js';

export function AssistantPage() {
  return (
    <div className="flex h-[calc(100vh-8rem)] flex-col overflow-hidden rounded-md border border-border bg-surface shadow-sm">
      <AssistantChatPanel thread="dashboard" className="h-full" />
    </div>
  );
}
