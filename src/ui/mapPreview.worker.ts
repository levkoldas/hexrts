import { BattleMap, type BattleMapSnapshot } from '../sim/map';
import { Pathfinder } from '../sim/path';

interface GenerateRequest {
  seed: number;
  players: number;
}

interface GenerateResponse {
  snapshot?: BattleMapSnapshot;
  landmarks?: Float32Array[];
  error?: string;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<GenerateRequest>) => void) | null;
  postMessage(message: GenerateResponse, transfer?: Transferable[]): void;
};

scope.onmessage = (event: MessageEvent<GenerateRequest>): void => {
  try {
    const map = BattleMap.generate(event.data.seed, event.data.players);
    // Post a cloned snapshot first so the menu can paint immediately, then
    // spend the remaining worker time building the exact ALT fields the match
    // would otherwise compute during its startup frame.
    scope.postMessage({ snapshot: map.snapshot(false) });
    const landmarks = new Pathfinder(map).snapshotLandmarks();
    const buffers = landmarks.map((field) => field.buffer as ArrayBuffer);
    scope.postMessage({ landmarks }, buffers);
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
