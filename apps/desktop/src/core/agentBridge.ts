import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { describeError } from '../lib/bridge';
import { pluginRuntime } from './pluginRuntime';

interface AgentInvokePayload {
  request_id: string;
  action_id: string;
  input: Record<string, unknown> | null;
}

let registered = false;

function requiredString(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`validation_error: ${key} is required`);
  }
  return value;
}

async function runAgentAction(actionId: string, input: Record<string, unknown>): Promise<unknown> {
  switch (actionId) {
    case 'plugin.enable': {
      const pluginId = requiredString(input, 'plugin_id');
      const permissions = Array.isArray(input.permissions)
        ? input.permissions.filter((item): item is string => typeof item === 'string')
        : undefined;
      return pluginRuntime.enable(pluginId, permissions);
    }
    case 'plugin.disable': {
      const pluginId = requiredString(input, 'plugin_id');
      return pluginRuntime.disable(pluginId);
    }
    case 'plugin.reload': {
      await pluginRuntime.reloadAll();
      return { reloaded: true, commands: pluginRuntime.listActiveCommands().length };
    }
    case 'plugin.run_command': {
      const pluginId = requiredString(input, 'plugin_id');
      const commandId = requiredString(input, 'command_id');
      await pluginRuntime.runCommand(pluginId, commandId);
      return { invoked: true, plugin_id: pluginId, command_id: commandId };
    }
    default:
      throw new Error(`action_not_found: ${actionId} is not a frontend runtime action`);
  }
}

/**
 * Receives Agent Gateway actions that need the live plugin runtime.
 * The gateway blocks the HTTP caller until this bridge answers or times out.
 */
export function registerAgentBridge(): void {
  if (registered) return;
  registered = true;
  void listen<AgentInvokePayload>('workbench://agent-invoke', async (event) => {
    const payload = event.payload;
    try {
      const result = await runAgentAction(payload.action_id, payload.input ?? {});
      await invoke('agent_response', {
        requestId: payload.request_id,
        ok: true,
        result,
        error: null,
      });
    } catch (error) {
      await invoke('agent_response', {
        requestId: payload.request_id,
        ok: false,
        result: null,
        error: describeError(error),
      }).catch(() => undefined);
    }
  }).catch(() => undefined);
}
