import { backendMode } from './backend';
import {
  createTacticId,
  normalizeTacticScenario,
  type StoredTacticScenario,
  type TacticScenario,
} from './tactics';

const API_BASE = '/api';
const DEMO_PREFIX = 'pitchlaws:tactics:cloud-demo:';

function demoKey(userId: string): string {
  return `${DEMO_PREFIX}${userId}`;
}

function readDemoTactics(userId: string): StoredTacticScenario[] {
  if (typeof window === 'undefined') return [];
  const raw = window.localStorage.getItem(demoKey(userId));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list: StoredTacticScenario[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const value = item as Record<string, unknown>;
      try {
        const scenario = normalizeTacticScenario(value, { strictActionCues: true });
        const id = typeof value.id === 'string' && value.id ? value.id : createTacticId('tactic');
        list.push({
          ...scenario,
          id,
          createdAt: typeof value.createdAt === 'string' ? value.createdAt : new Date().toISOString(),
          updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
        });
      } catch {
        continue;
      }
    }
    return list;
  } catch {
    return [];
  }
}

function writeDemoTactics(userId: string, list: StoredTacticScenario[]): void {
  window.localStorage.setItem(demoKey(userId), JSON.stringify(list));
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers,
      credentials: 'include',
      cache: 'no-store',
    });
  } catch {
    throw new Error('网络连接失败，请检查网络后重试');
  }
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && 'error' in payload
        ? String((payload as { error?: unknown }).error ?? '')
        : '';
    throw new Error(message || (response.status >= 500 ? '服务器暂时无法处理请求，请稍后重试' : '操作失败，请稍后重试'));
  }
  return payload as T;
}

function toStored(
  scenario: TacticScenario,
  id: string,
  createdAt = new Date().toISOString(),
  updatedAt = new Date().toISOString(),
): StoredTacticScenario {
  return { ...normalizeTacticScenario(scenario, { strictActionCues: true }), id, createdAt, updatedAt };
}

function mapServerScenario(value: unknown): StoredTacticScenario {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('云端返回的演示数据格式错误');
  const record = value as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id : '';
  if (!id) throw new Error('云端返回的演示数据缺少 id');
  const scenario = normalizeTacticScenario(record, { strictActionCues: true });
  return {
    ...scenario,
    id,
    createdAt: typeof record.createdAt === 'string' ? record.createdAt : new Date().toISOString(),
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : new Date().toISOString(),
  };
}

export async function listCloudTactics(userId: string): Promise<StoredTacticScenario[]> {
  if (backendMode === 'demo') {
    return readDemoTactics(userId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  const data = await request<{ scenarios: unknown[] }>('/tactic-scenarios/mine');
  return (data.scenarios ?? []).map(mapServerScenario);
}

export async function createCloudTactic(
  scenario: TacticScenario,
  userId: string,
): Promise<StoredTacticScenario> {
  const normalized = normalizeTacticScenario(scenario, { strictActionCues: true });
  if (backendMode === 'demo') {
    const now = new Date().toISOString();
    const stored = toStored(normalized, createTacticId('tactic'), now, now);
    const list = readDemoTactics(userId);
    list.push(stored);
    writeDemoTactics(userId, list);
    return stored;
  }
  const data = await request<{ scenario: unknown }>('/tactic-scenarios', {
    method: 'POST',
    body: JSON.stringify({ scenario: normalized }),
  });
  return mapServerScenario(data.scenario);
}

export async function updateCloudTactic(
  id: string,
  scenario: TacticScenario,
  userId: string,
): Promise<StoredTacticScenario> {
  const normalized = normalizeTacticScenario(scenario, { strictActionCues: true });
  if (backendMode === 'demo') {
    const list = readDemoTactics(userId);
    const index = list.findIndex((item) => item.id === id);
    if (index < 0) throw new Error('没有找到该战术演示');
    const updated = {
      ...list[index],
      ...normalized,
      id,
      updatedAt: new Date().toISOString(),
    };
    list[index] = updated;
    writeDemoTactics(userId, list);
    return updated;
  }
  const data = await request<{ scenario: unknown }>(`/tactic-scenarios/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ scenario: normalized }),
  });
  return mapServerScenario(data.scenario);
}

export async function deleteCloudTactic(id: string, userId: string): Promise<void> {
  if (backendMode === 'demo') {
    const list = readDemoTactics(userId).filter((item) => item.id !== id);
    writeDemoTactics(userId, list);
    return;
  }
  await request<{ ok: true }>(`/tactic-scenarios/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

