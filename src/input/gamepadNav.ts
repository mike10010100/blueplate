import {
  type NavDir,
  GamepadUiNavigator as SkyGamepadUiNavigator,
  type SpatialZoneConfig,
  findSpatialCandidate as skyFindSpatialCandidate,
} from '@mike10010100/skygame-input/nav';
import { type ControlBindings, isGamepadActionPressed } from './bindings';

export type { NavDir };

export interface GamepadNavCallbacks {
  getActiveScope: () => HTMLElement | null;
  getBindings: () => ControlBindings;
  onBack: () => void;
  onMenuToggle: () => void;
  onFeedback?: (kind: 'move' | 'confirm' | 'back') => void;
}

const BP_ZONE_CONFIG: SpatialZoneConfig = {
  horizontalBarClasses: ['modal-header', 'modal-tabs', 'modal-footer'],
  cardZoneClasses: ['card', 'daily-card', 'mp-banner'],
  headerClass: 'modal-header',
  headerDownTargetSelector: '.modal-tabs .selected',
};

const BP_TAB_GROUP_SELECTORS = ['.modal-tabs button:not(:disabled)'] as const;

export function findSpatialCandidate(
  current: HTMLElement,
  candidates: readonly HTMLElement[],
  dir: NavDir,
): HTMLElement | null {
  return skyFindSpatialCandidate(current, candidates, dir, BP_ZONE_CONFIG);
}

/**
 * BLUEPLATE controller-only UI navigator powered by `@mike10010100/skygame-input/nav`
 * (card/bar spatial routing, cyan Edit Mode, expanded top-layer `<select>` popups, 190ms stick
 * snap-back suppression, and 28px pointer-jitter filtering).
 */
export class GamepadUiNavigator extends SkyGamepadUiNavigator {
  constructor(callbacks: GamepadNavCallbacks) {
    super({
      ...BP_ZONE_CONFIG,
      getActiveScope: callbacks.getActiveScope,
      getPromptStyle: () => callbacks.getBindings().buttonPromptStyle,
      isPausePressed: (pad) => {
        const b = callbacks.getBindings();
        return isGamepadActionPressed(pad, b.gamepad.menu, b.gamepadDeadzone);
      },
      onBack: callbacks.onBack,
      onPauseToggle: callbacks.onMenuToggle,
      onFeedback: callbacks.onFeedback,
      tabGroupSelectors: BP_TAB_GROUP_SELECTORS,
      scrollContainerSelector: '.modal-shell',
      lookupAttributes: ['data-focus-id'],
      isPauseScope: () => true,
      enableSelectPopup: true,
    });
  }
}
