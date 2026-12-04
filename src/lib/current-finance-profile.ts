import { createContext, useContext } from 'react';
import type { CurrentFinanceProfile } from '@/lib/auth-api';

type SignedInFinanceProfile = CurrentFinanceProfile & { sessionId: string };

export const CurrentFinanceProfileContext = createContext<SignedInFinanceProfile | null>(null);

export function useCurrentFinanceProfile(): SignedInFinanceProfile | null {
  return useContext(CurrentFinanceProfileContext);
}
