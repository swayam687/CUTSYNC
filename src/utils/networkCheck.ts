export type ConnectionTier = 'fast_stable' | 'slow_or_offline';

interface NetworkInformationLike {
  effectiveType?: 'slow-2g' | '2g' | '3g' | '4g';
  downlink?: number;
}

export interface NetworkCheckResult {
  tier: ConnectionTier;
  online: boolean;
  effectiveType?: string;
  downlink?: number;
  reason: string;
}

export function checkNetworkQuality(): NetworkCheckResult {
  if (typeof navigator === 'undefined') {
    return {
      tier: 'fast_stable',
      online: true,
      reason: 'Browser API unavailable',
    };
  }

  if (!navigator.onLine) {
    return {
      tier: 'slow_or_offline',
      online: false,
      reason: 'Offline',
    };
  }

  const nav = navigator as Navigator & { connection?: NetworkInformationLike };
  const conn = nav.connection;

  // Safari / Firefox fallback: online without Network Information API -> assume fast_stable
  if (!conn) {
    return {
      tier: 'fast_stable',
      online: true,
      reason: 'Online',
    };
  }

  const effectiveType = conn.effectiveType;
  const downlink = conn.downlink;

  if (
    effectiveType === 'slow-2g' ||
    effectiveType === '2g' ||
    effectiveType === '3g' ||
    (typeof downlink === 'number' && downlink > 0 && downlink < 2)
  ) {
    return {
      tier: 'slow_or_offline',
      online: true,
      effectiveType,
      downlink,
      reason: effectiveType ? `${effectiveType.toUpperCase()} connection` : 'Low bandwidth',
    };
  }

  return {
    tier: 'fast_stable',
    online: true,
    effectiveType,
    downlink,
    reason: effectiveType ? `${effectiveType.toUpperCase()} connection` : 'Fast connection',
  };
}
