import { useCallback, useEffect, useRef, useState } from 'react';
import { loadFinanceData, type FinanceScope } from '@/lib/finance-api';
import type { FinanceData } from '@/lib/finance';

type Request = { owner: string; scope: FinanceScope; controller?: AbortController };
type Read = { data: FinanceData; loadedAt: number };
type Snapshot = {
  owner: string;
  scope: FinanceScope;
  data: FinanceData | null;
  error: string;
  reads: Partial<Record<FinanceScope, Read>>;
};

const compatibleScopes: Partial<Record<FinanceScope, FinanceScope[]>> = {
  dashboard: ['dashboard'],
  ledger: ['dashboard', 'ledger'],
  transactions: ['transactions', 'dashboard', 'ledger', 'analytics'],
  analytics: ['analytics'],
};
const reuseForMs = 30_000;

function recentData(snapshot: Snapshot | null, scope: FinanceScope): FinanceData | null {
  if (!snapshot) return null;
  let newest: Read | undefined;
  const cutoff = Date.now() - reuseForMs;
  for (const source of compatibleScopes[scope] ?? []) {
    const read = snapshot.reads[source];
    const matchesScope = source === scope || (scope === 'ledger' && source === 'dashboard');
    if (read && (matchesScope || !read.data.report) && read.loadedAt >= cutoff
      && (!newest || read.loadedAt > newest.loadedAt)) newest = read;
  }
  return newest?.data ?? null;
}

export function useFinanceData(workspaceOwnerId: string | null, scope: FinanceScope) {
  const active = useRef<Request | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);

  const load = useCallback(async (request: Request) => {
    request.controller?.abort();
    const controller = new AbortController();
    request.controller = controller;
    const { owner, scope } = request;
    try {
      const data = await loadFinanceData(owner, scope, controller.signal);
      if (controller.signal.aborted) return;
      const loadedAt = Date.now();
      setSnapshot((previous) => ({
        owner, scope, data, error: '',
        reads: compatibleScopes[scope]
          ? { ...(previous?.owner === owner ? previous.reads : {}), [scope]: { data, loadedAt } }
          : {},
      }));
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : 'Something went wrong while loading your records.';
      setSnapshot({ owner, scope, data: null, error: message, reads: {} });
    }
  }, []);

  const invalidate = useCallback(() => {
    active.current?.controller?.abort();
    setSnapshot((current) => current && { ...current, reads: {} });
  }, []);

  const refresh = useCallback(async (targetScope?: FinanceScope) => {
    const request = active.current;
    if (!request || (targetScope && request.scope !== targetScope)) return;
    invalidate();
    await load(request);
  }, [invalidate, load]);

  useEffect(() => {
    if (!workspaceOwnerId) {
      setSnapshot(null);
      return;
    }
    const request: Request = { owner: workspaceOwnerId, scope };
    active.current = request;
    setSnapshot((previous) => {
      const sameOwner = previous?.owner === workspaceOwnerId ? previous : null;
      return {
        owner: workspaceOwnerId, scope, data: recentData(sameOwner, scope), error: '',
        reads: compatibleScopes[scope] ? sameOwner?.reads ?? {} : {},
      };
    });
    void load(request);
    return () => {
      request.controller?.abort();
      active.current = null;
    };
  }, [workspaceOwnerId, scope, load]);

  // This hook lives inside the authenticated session tree. Only its owner can reuse a read.
  const sameOwner = snapshot?.owner === workspaceOwnerId ? snapshot : null;
  const current = sameOwner?.scope === scope ? sameOwner : null;
  return {
    data: current ? current.data : recentData(sameOwner, scope),
    loadError: current?.error ?? '',
    refresh,
    invalidate,
  };
}
