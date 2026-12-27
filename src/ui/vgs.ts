/**
 * Authentic Tribes-style VGS (Voice Game System) nested quick-chat tree!
 * Press V -> follow keys (e.g. V-G-S = "Shazbot!", V-G-W = "Woohoo!", V-G-T-G = "I am the greatest!").
 */

export interface VgsLeaf {
  code: string;
  label: string;
  text: string;
  scope: 'global' | 'team';
  pitch: number;
}

export interface VgsBranch {
  label: string;
  children: Record<string, VgsNode>;
}

export type VgsNode = VgsLeaf | VgsBranch;

export function isVgsLeaf(node: VgsNode): node is VgsLeaf {
  return 'code' in node;
}

export const VGS_TREE: VgsBranch = {
  label: 'VGS VOICE MENU',
  children: {
    G: {
      label: 'Global',
      children: {
        S: { code: 'VGS', label: 'Shazbot!', text: 'Shazbot!', scope: 'global', pitch: 0.92 },
        W: { code: 'VGW', label: 'Woohoo!', text: 'Woohoo!', scope: 'global', pitch: 1.15 },
        N: { code: 'VGN', label: 'Nice move!', text: 'Nice move!', scope: 'global', pitch: 1.05 },
        Q: { code: 'VGQ', label: 'Quiet!', text: 'Quiet!', scope: 'global', pitch: 0.85 },
        H: { code: 'VGH', label: 'Hi!', text: 'Hi!', scope: 'global', pitch: 1.1 },
        B: { code: 'VGB', label: 'Bye!', text: 'Bye!', scope: 'global', pitch: 1.0 },
        C: {
          label: 'Compliment',
          children: {
            A: { code: 'VGCA', label: 'Awesome!', text: 'Awesome!', scope: 'global', pitch: 1.12 },
            G: {
              code: 'VGCG',
              label: 'Good game!',
              text: 'Good game!',
              scope: 'global',
              pitch: 1.02,
            },
            N: {
              code: 'VGCN',
              label: 'Nice shot!',
              text: 'Nice shot!',
              scope: 'global',
              pitch: 1.08,
            },
          },
        },
        T: {
          label: 'Taunt',
          children: {
            G: {
              code: 'VGTG',
              label: 'I am the greatest!',
              text: 'I am the greatest!',
              scope: 'global',
              pitch: 1.06,
            },
            A: {
              code: 'VGTA',
              label: 'Aww, that is too bad!',
              text: 'Aww, that is too bad!',
              scope: 'global',
              pitch: 0.96,
            },
            W: {
              code: 'VGTW',
              label: 'When will you learn?',
              text: 'When will you learn?',
              scope: 'global',
              pitch: 0.95,
            },
          },
        },
      },
    },
    F: {
      label: 'Flag',
      children: {
        F: {
          code: 'VFF',
          label: 'I have the flag!',
          text: 'I have the flag!',
          scope: 'team',
          pitch: 1.08,
        },
        R: {
          code: 'VFR',
          label: 'Retrieve our flag!',
          text: 'Retrieve our flag!',
          scope: 'team',
          pitch: 0.98,
        },
        S: {
          code: 'VFS',
          label: 'Our flag is secure.',
          text: 'Our flag is secure.',
          scope: 'team',
          pitch: 1.0,
        },
        G: {
          code: 'VFG',
          label: 'Give me the flag!',
          text: 'Give me the flag!',
          scope: 'team',
          pitch: 1.06,
        },
      },
    },
    D: {
      label: 'Defend',
      children: {
        F: {
          code: 'VDF',
          label: 'Defend our flag!',
          text: 'Defend our flag!',
          scope: 'team',
          pitch: 0.96,
        },
        B: {
          code: 'VDB',
          label: 'Defend our base!',
          text: 'Defend our base!',
          scope: 'team',
          pitch: 0.94,
        },
      },
    },
    C: {
      label: 'Command',
      children: {
        A: {
          code: 'VCA',
          label: 'Acknowledged!',
          text: 'Acknowledged!',
          scope: 'team',
          pitch: 1.0,
        },
        Y: { code: 'VCY', label: 'Yes.', text: 'Yes.', scope: 'team', pitch: 1.04 },
        N: { code: 'VCN', label: 'No.', text: 'No.', scope: 'team', pitch: 0.92 },
      },
    },
  },
};

export interface VgsChatEntry {
  id: number;
  timeSec: number;
  senderHandle: string;
  team: 0 | 1;
  code: string;
  text: string;
  scope: 'global' | 'team';
}

export class VgsController {
  private open = false;
  private path: string[] = [];
  private current: VgsBranch = VGS_TREE;

  isOpen(): boolean {
    return this.open;
  }

  getPath(): string {
    return this.open ? `V${this.path.join('')}` : '';
  }

  getOptions(): Array<{ key: string; label: string; isBranch: boolean }> {
    if (!this.open) return [];
    return Object.entries(this.current.children).map(([key, node]) => ({
      key,
      label: node.label,
      isBranch: !isVgsLeaf(node),
    }));
  }

  cancel(): void {
    this.open = false;
    this.path = [];
    this.current = VGS_TREE;
  }

  /**
   * Handle an uppercase single-letter key press. Returns a VgsLeaf if a command completed!
   */
  handleKey(letter: string): VgsLeaf | null {
    const k = letter.toUpperCase();
    if (!this.open) {
      if (k === 'V') {
        this.open = true;
        this.path = [];
        this.current = VGS_TREE;
      }
      return null;
    }

    if (k === 'ESCAPE' || k === 'BACKSPACE') {
      this.cancel();
      return null;
    }

    const next = this.current.children[k];
    if (!next) {
      this.cancel();
      return null;
    }

    if (isVgsLeaf(next)) {
      this.cancel();
      return next;
    }
    this.path.push(k);
    this.current = next;
    return null;
  }
}
