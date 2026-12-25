import type { ContextMenu } from "./ContextMenu.js";
import type { LiveSurface, LiveRow, MenuItem, OpenInput } from "./types.js";
import { firstSelectableIndex, isSelectable } from "./utils.js";

/** Adapter for borrowed nodes. No framework-owned subtree is ever reconstructed. */
export class LiveRenderer {
  rows: LiveRow[] = [];
  input?: OpenInput;
  ready = false;
  constructor(readonly surface: LiveSurface) {}

  /** Release exactly the temporary properties acquired during this opening. */
  attach(menu: ContextMenu, input: OpenInput) {
    const { root } = this.surface;
    this.input = input;
    const saved = new Map(
      [
        "position",
        "visibility",
        "left",
        "top",
        "max-height",
        "overflow-y",
        "z-index",
      ].map((name) => [
        name,
        [
          root.style.getPropertyValue(name),
          root.style.getPropertyPriority(name),
        ],
      ]),
    );
    const key = (event: KeyboardEvent) => menu.onKeyDown(event);
    const move = (event: PointerEvent) => menu.onPointerMove(event);
    const click = (event: MouseEvent) => menu.onClick(event);
    root.addEventListener("keydown", key);
    root.addEventListener("pointermove", move);
    root.addEventListener("click", click);
    root.style.visibility = "hidden";
    root.style.position = menu.options.strategy;
    root.style.zIndex = String(menu.options.zIndex ?? 9999);
    menu.globalCleanups.push(() => {
      this.input = undefined;
      this.ready = false;
      root.removeEventListener("keydown", key);
      root.removeEventListener("pointermove", move);
      root.removeEventListener("click", click);
      for (const [name, [value, priority]] of saved)
        root.style.setProperty(name, value, priority);
      this.rows = [];
      this.surface.onActiveChange?.(null);
      this.surface.onOpenChange?.(false);
    });

    // Each opening has its own renderer. A late framework tick cannot reclaim focus.
    const reveal = () => {
      if (!this.input || menu.root !== root) return;
      if (
        !root.isConnected ||
        root.ownerDocument.defaultView?.getComputedStyle(root).display ===
          "none"
      ) {
        menu.close();
        return;
      }
      this.ready = true;
      this.refresh(menu);
      root.style.visibility = saved.get("visibility")![0];
      root.focus({ preventScroll: true });
      menu.options.onOpen?.({ context: menu.currentContext!, root });
    };
    try {
      const rendered = this.surface.onOpenChange?.(true);
      if (rendered)
        void rendered.then(reveal, () => {
          if (this.input) menu.close();
        });
      else reveal();
    } catch (error) {
      menu.close();
      throw error;
    }
  }

  /** Resolve registration order after keyed moves and conditional rendering. */
  refresh(menu: ContextMenu) {
    if (!this.ready || !this.input || !menu.root) return;
    const previous = this.rows[menu.activeIndex]?.id;
    this.rows = this.surface
      .getItems()
      .filter((row) => this.surface.root.contains(row.element));
    menu.items = this.rows.map((row): MenuItem => {
      const action = {
        id: row.id,
        label: "",
        disabled: row.disabled,
        closeOnSelect: row.closeOnSelect,
      };
      return row.submenu ? { ...action, type: "submenu", items: [] } : action;
    });
    const index = this.rows.findIndex((row) => row.id === previous);
    menu.activeIndex = isSelectable(menu.items[index])
      ? index
      : firstSelectableIndex(menu.items);
    if (
      menu.childMenu &&
      menu.childMenu.currentContext?.target !==
        this.rows[menu.activeIndex]?.element
    )
      menu.closeChild();
    menu.updateActiveDom();
    menu.positionRoot(menu.root, this.input);
  }

  index(target: EventTarget | null) {
    return target instanceof Node
      ? this.rows.findIndex((row) => row.element.contains(target))
      : -1;
  }
}
