import { describe, expect, it } from 'vitest';
import { loadAssistantVoiceSkillText, loadJobPilotAgentSkillText } from './gateway.js';

describe('Phase 6: Gateway Voice Skill Loading', () => {
  it('loads skills/assistant-voice.md into the agent skill prompt', () => {
    const voice = loadAssistantVoiceSkillText();
    expect(voice).toContain('Assistant Voice Guide');
    const combined = loadJobPilotAgentSkillText();
    expect(combined).toContain('Assistant Voice Guide');
  });
});
