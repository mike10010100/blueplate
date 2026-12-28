import { type ReplayVerificationResult, verifyTimeTrialProof } from './inputProof';

interface VerifyRequestMsg {
  id: number;
  bp2Code: string;
}

interface VerifyResponseMsg {
  id: number;
  result: ReplayVerificationResult;
}

// Worker runtime handler (executes when loaded via `new Worker(new URL('./replayVerifyWorker.ts', import.meta.url), { type: 'module' })`)
if (typeof self !== 'undefined' && typeof window === 'undefined' && 'postMessage' in self) {
  self.onmessage = async (ev: MessageEvent<VerifyRequestMsg>) => {
    const { id, bp2Code } = ev.data;
    const result = await verifyTimeTrialProof(bp2Code);
    (self as unknown as { postMessage: (msg: VerifyResponseMsg) => void }).postMessage({
      id,
      result,
    });
  };
}

let sharedWorker: Worker | null = null;
let nextReqId = 1;
const pending = new Map<number, (res: ReplayVerificationResult) => void>();

/**
 * Offloads deterministic 120 Hz `BP2:` replay verification to a background Web Worker
 * so the 3D WebGL frame loop stays locked at 60–120 FPS (falls back to direct async verify in Node/Vitest).
 */
export function verifyProofInWorker(bp2Code: string): Promise<ReplayVerificationResult> {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    return verifyTimeTrialProof(bp2Code);
  }

  try {
    if (!sharedWorker) {
      sharedWorker = new Worker(new URL('./replayVerifyWorker.ts', import.meta.url), {
        type: 'module',
      });
      sharedWorker.onmessage = (ev: MessageEvent<VerifyResponseMsg>) => {
        const cb = pending.get(ev.data.id);
        if (cb) {
          pending.delete(ev.data.id);
          cb(ev.data.result);
        }
      };
      sharedWorker.onerror = () => {
        // Fallback any in-flight callers if worker fails to boot
        sharedWorker?.terminate();
        sharedWorker = null;
      };
    }

    const id = nextReqId++;
    return new Promise<ReplayVerificationResult>((resolve) => {
      pending.set(id, resolve);
      sharedWorker?.postMessage({ id, bp2Code } satisfies VerifyRequestMsg);
    });
  } catch {
    return verifyTimeTrialProof(bp2Code);
  }
}
