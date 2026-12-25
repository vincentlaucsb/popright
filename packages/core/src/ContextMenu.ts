import type { MenuController } from "./MenuController.js";
import { computeMenuPosition } from "./positioning.js";
import { createMenuRoot, renderMenuItems, updateActiveDom } from "./render.js";
import { applyTheme } from "./theme.js";
import { contextMenuTheme } from "./ThemeStore.js";
import type {
  CloseReason,
  ContextMenuOptions,
  MenuContext,
  MenuItem,
  MenuSelectEvent,
  NormalizedContextMenuOptions,
  OpenInput
} from "./types.js";
import {
  applyStyle,
  canUseDom,
  containsEventTarget,
  createMenuContext,
  firstSelectableIndex,
  hasSelectableOrLabelContent,
  isChildMenuItem,
  isSelectable,
  lastSelectableIndex,
  normalizeItems,
  normalizeOptions,
  normalizeTargets,
  resolveItems,
  selectableIndexes, splitClasses
} from "./utils.js";

import { LiveRenderer } from "./LiveRenderer.js";
import type { LiveSurface } from "./types.js";

type Cleanup = () => void;

interface ContextMenuInternalOptions {
  /** Parent root when this instance is acting as an unregistered submenu. */
  parent?: ContextMenu;

  /** Submenus are real ContextMenu objects, but they do not participate as root menus. */
  register?: boolean;
  surface?: LiveSurface;
}

/**
 * Owns one context menu instance: target listeners, resolved items, DOM, focus,
 * global cleanup, and any open submenu branch.
 *
 * Root menus register with `MenuController`; submenus reuse the same behavior
 * but opt out of controller registration so the controller's active-menu
 * invariant remains about root menus only.
 */
export class ContextMenu {
  readonly controller: MenuController;

  /** Native targets that may trigger this menu. Empty means programmatic/manual only. */
  readonly targets: EventTarget[];

  options: NormalizedContextMenuOptions;

  /** The currently rendered menu root. Null means no DOM or global listeners should exist. */
  root: HTMLElement | null = null;

  items: MenuItem[] = [];

  /** Index into `items`; disabled items, labels, and separators are skipped. */
  activeIndex = -1;

  /** Open-time context is retained so selection callbacks see the original trigger data. */
  currentContext: MenuContext | null = null;

  destroyed = false;

  /** Assigned by the controller and used only for same-depth native-event tie-breaking. */
  registeredAt = 0;

  /** Element that had focus before open; restored on close when it is still focusable. */
  previousFocus: Element | null = null;

  /** Theme subscriptions exist only while the DOM root is open. */
  unsubscribeTheme: Cleanup | null = null;

  /** Target listeners live for the menu instance lifetime. */
  targetCleanups: Cleanup[] = [];

  /** Global listeners live only while the menu is open. */
  globalCleanups: Cleanup[] = [];

  /** Only one child submenu branch may be open from a menu at a time. */
  childMenu: ContextMenu | null = null;

  readonly parent: ContextMenu | null;

  readonly registeredWithController: boolean;

  /** Only an external renderer borrows a surface across openings. */
  readonly surface?: LiveSurface;
  live?: LiveRenderer;


  constructor(controller: MenuController, target: unknown, options: ContextMenuOptions, internal: ContextMenuInternalOptions = {}) {
    this.surface = internal.surface;
    this.controller = controller;
    this.targets = normalizeTargets(target);
    this.options = normalizeOptions(options);
    this.parent = internal.parent ?? null;
    this.registeredWithController = internal.register ?? true;

    if (this.registeredWithController) {
      this.controller.register(this);
    }
    this.attachTargets();
  }

  requestOpen(input: OpenInput): void {
    if (this.destroyed) {
      return;
    }
    this.controller.requestOpen(this, input);
  }

  openNow(input: OpenInput): void {
    if (this.destroyed || !canUseDom()) {
      return;
    }

    const context = createMenuContext(input);
    const before = this.options.onBeforeOpen?.({ context });
    if (before === false) {
      if (this.registeredWithController) {
        this.controller.clearActive(this);
      }
      return;
    }

    const items = normalizeItems(resolveItems(this.options.items, context));
    if (!this.surface && !hasSelectableOrLabelContent(items)) {
      if (this.registeredWithController) {
        this.controller.clearActive(this);
      }
      return;
    }

    /**
     * Reopening the same instance must clear its old DOM and listeners first.
     * The controller may already have selected this menu as active, so this
     * close call intentionally does not unregister the instance.
     */
    this.close("reopen");
    if (this.registeredWithController) {
      this.controller.setActive(this);
    }
    this.previousFocus = document.activeElement;
    this.currentContext = context;
    if (this.surface) {
      this.root = this.surface.root;
      this.live = new LiveRenderer(this.surface);
      this.attachGlobalListeners();
      this.live.attach(this,input);
      return;
    }
    this.items = items;
    this.activeIndex = firstSelectableIndex(items);

    const root = createMenuRoot({
      ownerDocument: document,
      options: this.options,
      onKeyDown: (event) => this.onKeyDown(event),
      onPointerMove: (event) => this.onPointerMove(event),
      onClick: (event) => this.onClick(event)
    });
    applyTheme(root, this.options.theme);

    renderMenuItems(root, {
      items: this.items,
      context,
      options: this.options,
      onItemEnter: (index) => {
        if (isSelectable(this.items[index])) {
          this.activeIndex = index;
          this.updateActiveDom();
          if (this.items[index]?.type === "submenu") {
            this.openSubmenu(index);
          } else {
            this.closeChild("manual");
          }
        }
      }
    });

    const portal = this.options.portal === false ? document.body : this.options.portal ?? document.body;
    const initialVisibility = root.style.visibility;
    /**
     * Layout must be measured after insertion, but users should never see the
     * menu flash at the unpositioned origin.
     */
    root.style.visibility = "hidden";
    portal.append(root);
    this.positionRoot(root, input);
    root.style.visibility = initialVisibility;
    this.root = root;

    this.unsubscribeTheme = contextMenuTheme.subscribe(() => {
      if (this.root) {
        applyTheme(this.root, this.options.theme);
      }
    });

    this.attachGlobalListeners();
    root.focus({ preventScroll: true });
    this.updateActiveDom();
    this.options.onOpen?.({ context, root });
  }

  close(reason: CloseReason = "manual", nativeEvent?: Event): void {
    /** Closing a parent owns closing its descendant submenu branch. */
    this.controller.cancelRequest(this);
    this.closeChild(reason, nativeEvent);
    if (!this.root) {
      if (reason === "destroy" && this.registeredWithController) {
        this.controller.clearActive(this);
      }
      return;
    }

    const root = this.root;
    if (this.parent) this.currentContext?.target?.setAttribute("aria-expanded", "false");
    this.root = null;
    this.items = [];
    this.activeIndex = -1;
    this.currentContext = null;
    this.globalCleanups.splice(0).forEach((cleanup) => cleanup());
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = null;
    if (!this.surface) root.remove();
    this.live = undefined;

    if (this.previousFocus instanceof HTMLElement && !["outside-pointer","blur","reopen"].includes(reason)
      && (root.contains(root.ownerDocument.activeElement) || root.ownerDocument.activeElement === root.ownerDocument.body)) {
      this.previousFocus.focus({ preventScroll: true });
    }
    this.previousFocus = null;
    if (this.registeredWithController) {
      this.controller.clearActive(this);
    }
    this.options.onClose?.({ reason, nativeEvent });
  }

  update(options: Partial<ContextMenuOptions>): void {
    this.options = normalizeOptions({ ...this.options, ...options });
    this.childMenu?.live?.refresh(this.childMenu);
    if (this.live) this.live.refresh(this);
    else if (this.root) {
      applyTheme(this.root, this.options.theme);
    }
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.close("destroy");
    this.targetCleanups.splice(0).forEach((cleanup) => cleanup());
    if (this.registeredWithController) {
      this.controller.unregister(this);
    }
  }

  containsTarget(target: EventTarget | null): boolean {
    return this.targets.some((candidate) => containsEventTarget(candidate, target));
  }

  containsCurrentTarget(target: EventTarget | null): boolean {
    return Boolean(this.currentContext?.target && containsEventTarget(this.currentContext.target, target));
  }

  getTargetDepth(eventTarget: EventTarget | null): number {
    if (!eventTarget) {
      return -1;
    }
    if (this.targets.length === 0) {
      return 0;
    }

    let depth = 0;
    let current: EventTarget | null = eventTarget;
    while (current) {
      if (this.targets.includes(current)) {
        return depth;
      }
      current = current instanceof Node ? current.parentNode : null;
      depth += 1;
    }
    return -1;
  }

  hasTargets(): boolean {
    return this.targets.length > 0;
  }

  canOpenFromNativeEvent(event: Event): boolean {
    return this.hasTargets() && this.options.trigger === event.type;
  }

  getClosestTarget(eventTarget: EventTarget | null): Element | undefined {
    if (!eventTarget || this.targets.length === 0) {
      return undefined;
    }

    let current: EventTarget | null = eventTarget;
    while (current) {
      if (this.targets.includes(current) && current instanceof Element) {
        return current;
      }
      current = current instanceof Node ? current.parentNode : null;
    }

    return undefined;
  }

  positionRoot(root: HTMLElement, input: OpenInput): void {
    const ownerDocument = root.ownerDocument;
    const ownerWindow = ownerDocument.defaultView;
    const documentElement = ownerDocument.documentElement;
    const viewportWidth = documentElement.clientWidth || ownerWindow?.innerWidth || 0;
    const viewportHeight = documentElement.clientHeight || ownerWindow?.innerHeight || 0;
    const padding = Math.max(0, this.options.collisionPadding);
    const availableHeight = Math.max(0, viewportHeight - padding * 2);

    let rect = root.getBoundingClientRect();
    if (rect.height > availableHeight && this.options.maxHeight === undefined) {
      /**
       * Until full positioning constraints are configurable, long menus prefer
       * becoming scrollable over overflowing the viewport.
       */
      root.style.maxHeight = `${availableHeight}px`;
      root.style.overflowY = "auto";
      rect = root.getBoundingClientRect();
    }

    const preferred = this.getPreferredPosition(input, rect);
    const position = computeMenuPosition({
      preferredLeft: preferred.left,
      preferredTop: preferred.top,
      fallbackLeft: preferred.fallbackLeft,
      fallbackTop: preferred.fallbackTop,
      width: rect.width,
      height: rect.height,
      viewportWidth,
      viewportHeight,
      padding,
      strategy: this.options.strategy,
      scrollX: ownerWindow?.scrollX,
      scrollY: ownerWindow?.scrollY
    });

    root.style.left = `${position.left}px`;
    root.style.top = `${position.top}px`;
  }

  getPreferredPosition(input: OpenInput, rect: DOMRect): { left: number; top: number; fallbackLeft?: number; fallbackTop?: number } {
    if (this.options.placement !== "target" || !input.target) {
      return { left: input.x ?? 0, top: input.y ?? 0 };
    }

    const targetRect = input.target.getBoundingClientRect();
    const sideOffset = this.options.sideOffset;
    const alignOffset = this.options.alignOffset;
    const side = this.options.side;
    const align = this.options.align;
    const dir = this.options.dir ?? input.target.ownerDocument?.dir ?? "ltr";
    const resolvedAlign = dir === "rtl" && (align === "start" || align === "end") ? (align === "start" ? "end" : "start") : align;

    const crossStart = side === "left" || side === "right" ? targetRect.top : targetRect.left;
    const crossSize = side === "left" || side === "right" ? targetRect.height : targetRect.width;
    const menuCrossSize = side === "left" || side === "right" ? rect.height : rect.width;
    let cross = crossStart;
    if (resolvedAlign === "center") {
      cross += (crossSize - menuCrossSize) / 2;
    } else if (resolvedAlign === "end") {
      cross += crossSize - menuCrossSize;
    }
    cross += alignOffset;

    if (side === "top") {
      return {
        left: cross,
        top: targetRect.top - rect.height - sideOffset,
        fallbackTop: targetRect.bottom + sideOffset
      };
    }
    if (side === "right") {
      return {
        left: targetRect.right + sideOffset,
        top: cross,
        fallbackLeft: targetRect.left - rect.width - sideOffset
      };
    }
    if (side === "left") {
      return {
        left: targetRect.left - rect.width - sideOffset,
        top: cross,
        fallbackLeft: targetRect.right + sideOffset
      };
    }
    return {
      left: cross,
      top: targetRect.bottom + sideOffset,
      fallbackTop: targetRect.top - rect.height - sideOffset
    };
  }

  get isOpen(): boolean {
    return this.root !== null;
  }

  attachTargets(): void {
    if (this.options.trigger === "manual") {
      return;
    }
    for (const target of this.targets) {
      const type = this.options.trigger;
      const listener = (event: Event) => {
        if (type === "contextmenu") {
          event.preventDefault();
        }
        if (type === "click" && this.isOpen && this.containsCurrentTarget(event.currentTarget)) {
          this.close("manual", event);
          return;
        }
        const pointerEvent = event as MouseEvent;
        this.requestOpen({
          x: pointerEvent.clientX ?? 0,
          y: pointerEvent.clientY ?? 0,
          target: event.currentTarget instanceof Element ? event.currentTarget : undefined,
          triggerEvent: event,
          context: typeof this.options.context === "function" ? this.options.context(event) : this.options.context
        });
      };
      target.addEventListener(type, listener);
      this.targetCleanups.push(() => target.removeEventListener(type, listener));
    }
  }

  attachGlobalListeners(): void {
    if (!this.root) {
      return;
    }
    const root = this.root;
    const ownerDocument = root.ownerDocument;
    // Only the parent sees both portals. A second outside-pointer listener
    // would dismiss a submenu when moving back to its trigger.
    if (this.parent) {
      const leave = (event: FocusEvent) => {
        if (this.options.closeOnBlur && !this.parent?.containsRoot(event.relatedTarget))
          this.parent?.close("blur",event);
      };
      root.addEventListener("focusout",leave);
      this.globalCleanups.push(()=>root.removeEventListener("focusout",leave));
      return;
    }
    const pointerListener = (event: PointerEvent) => {
      /**
       * Browser clicks dispatch pointerdown before click. For click-triggered
       * menus, the trigger click owns the toggle close; treating the preceding
       * pointerdown as outside would close first and let click reopen.
       */
      if (this.options.trigger === "click" && this.containsTarget(event.target)) {
        return;
      }
      if (
        this.options.closeOnBlur &&
        this.root &&
        !this.root.contains(event.target as Node) &&
        !this.childMenu?.containsRoot(event.target)
      ) {
        this.close("outside-pointer", event);
      }
    };
    const blurListener = (event: FocusEvent) => {
      if (!this.options.closeOnBlur || !this.root) {
        return;
      }
      const next = event.relatedTarget;
      if (this.options.trigger === "click" && this.containsTarget(next)) {
        return;
      }
      if (next instanceof Node && (this.root.contains(next) || this.childMenu?.containsRoot(next))) {
        return;
      }
      this.close("blur", event);
    };
    const scrollListener = (event: Event) => {
      if (this.options.closeOnScroll && event.target instanceof Node && root.contains(event.target)) {
        this.closeChild("scroll",event);
      }
      // Internal scrolling leaves this menu's anchor intact, including portaled
      // descendants. Outside scrolling still invalidates its opening geometry.
      if (this.containsRoot(event.target)) {
        return;
      }
      if (this.options.closeOnScroll) {
        /**
         * Scroll invalidates the pointer/target geometry that opened the menu.
         * Closing is deliberately simpler and less surprising than chasing a
         * moving target across scroll containers.
         */
        this.close("scroll", event);
      }
    };
    const resizeListener = (event: Event) => {
      if (this.options.closeOnResize) {
        this.close("resize", event);
      }
    };

    ownerDocument.addEventListener("pointerdown", pointerListener, true);
    root.addEventListener("focusout", blurListener);
    ownerDocument.addEventListener("scroll", scrollListener, true);
    root.ownerDocument.defaultView?.addEventListener("resize", resizeListener);

    this.globalCleanups.push(() => ownerDocument.removeEventListener("pointerdown", pointerListener, true));
    this.globalCleanups.push(() => root.removeEventListener("focusout", blurListener));
    this.globalCleanups.push(() => ownerDocument.removeEventListener("scroll", scrollListener, true));
    this.globalCleanups.push(() => root.ownerDocument.defaultView?.removeEventListener("resize", resizeListener));
  }

  onPointerMove(event: PointerEvent): void {
    const index = this.eventIndex(event);
    if (isSelectable(this.items[index])) {
      this.activeIndex = index;
      this.updateActiveDom();
      if (this.items[index]?.type === "submenu") {
        this.openSubmenu(index);
      } else {
        this.closeChild("manual");
      }
    }
  }

  private eventIndex(event: Event) {
    if (this.live) return this.live.index(event.target);
    const row = (event.target as Element | null)?.closest?.<HTMLElement>("[data-popright-item]");
    return row && this.root?.contains(row) ? Number(row.dataset.index) : -1;
  }

  onClick(event: MouseEvent): void {
    this.selectIndex(this.eventIndex(event), event);
  }

  onKeyDown(event: KeyboardEvent): void {
    if (event.key === "Escape" && this.options.closeOnEscape) {
      event.preventDefault();
      if (this.parent) {
        this.parent.closeChild("escape",event);
        this.parent.root?.focus({preventScroll:true});
      } else this.close("escape", event);
      return;
    }
    if (this.live && event.target !== this.root && this.eventIndex(event) === -1) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      this.moveActive(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      this.moveActive(-1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      this.activeIndex = firstSelectableIndex(this.items);
      this.updateActiveDom();
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      this.activeIndex = lastSelectableIndex(this.items);
      this.updateActiveDom();
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (this.live) {
        const row = this.live.rows[this.activeIndex];
        if (row && !row.disabled) row.element.click();
      }
      else this.selectIndex(this.activeIndex, event);
      return;
    }
    const dir = this.options.dir ?? this.root?.dir ?? "ltr";
    const openSubmenuKey = dir === "rtl" ? "ArrowLeft" : "ArrowRight";
    const closeSubmenuKey = dir === "rtl" ? "ArrowRight" : "ArrowLeft";

    if (event.key === openSubmenuKey) {
      event.preventDefault();
      this.openSubmenu(this.activeIndex);
      return;
    }
    if (event.key === closeSubmenuKey && this.parent) {
      event.preventDefault();
      this.parent.closeChild("manual", event);
      this.parent.root?.focus({ preventScroll: true });
    }
  }

  moveActive(delta: number): void {
    const selectable = selectableIndexes(this.items);
    if (selectable.length === 0) {
      this.activeIndex = -1;
      this.updateActiveDom();
      return;
    }
    const currentPosition = selectable.indexOf(this.activeIndex);
    const nextPosition =
      currentPosition === -1
        ? delta > 0
          ? 0
          : selectable.length - 1
        : (currentPosition + delta + selectable.length) % selectable.length;
    this.closeChild();
    this.activeIndex = selectable[nextPosition];
    this.updateActiveDom();
  }

  selectIndex(index: number, nativeEvent: Event): void {
    const item = this.items[index];
    if (!isSelectable(item)) {
      return;
    }

    if (item.type === "submenu") {
      this.openSubmenu(index);
      return;
    }

    let closePrevented = false;
    const event: MenuSelectEvent = {
      id: item.id,
      item,
      nativeEvent,
      context: this.currentContext ?? createMenuContext({ triggerEvent: nativeEvent }),
      close: () => this.close("select", nativeEvent),
      preventClose: () => {
        closePrevented = true;
      }
    };

    if ("onSelect" in item) {
      item.onSelect?.(event);
    }
    this.options.onSelect?.(event);

    const auto = "closeOnSelect" in item ? item.closeOnSelect : undefined;
    if ((auto ?? this.options.closeOnSelect) && !closePrevented) {
      (this.parent ?? this).close("select", nativeEvent);
    }
  }

  updateActiveDom(): void {
    if (!this.root) {
      return;
    }
    if (this.live) this.surface?.onActiveChange?.(this.live.rows[this.activeIndex] ?? null);
    else updateActiveDom(this.root, this.items, this.activeIndex, this.options);
  }

  containsRoot(target: EventTarget | null): boolean {
    return (
      !!this.root &&
      target instanceof Node &&
      (this.root.contains(target) || Boolean(this.childMenu?.containsRoot(target)))
    );
  }

  openSubmenu(index: number): void {
    if (!this.root || !canUseDom()) {
      return;
    }
    const item = this.items[index];
    if (!item || item.type !== "submenu" || item.disabled) {
      return;
    }

    const liveRow = this.live?.rows[index];
    const trigger = liveRow?.element ?? this.root.querySelector<HTMLElement>(`[data-popright-item][data-index="${index}"]`);
    if (!trigger) {
      return;
    }
    if (this.childMenu?.isOpen && this.childMenu.currentContext?.target === trigger) {
      return;
    }

    /** Sibling submenus are mutually exclusive within one menu level. */
    this.closeChild("manual");
    const childItems = normalizeItems(resolveItems(item.items, this.currentContext ?? createMenuContext({}))).filter(
      isChildMenuItem
    );
    if (this.parent || (!liveRow?.submenu && !hasSelectableOrLabelContent(childItems))) {
      return;
    }

    const childMenu = new ContextMenu(
      this.controller,
      null,
      {
        ...this.options,
        trigger: "manual",
        placement: "target",
        side: (this.options.dir ?? this.root?.dir) === "rtl" ? "left" : "right",
        align: "start",
        sideOffset: -2,
        items: childItems,
        onBeforeOpen: undefined,
        onOpen: undefined,
        onClose: undefined,
        onSelect: (event) => this.options.onSelect?.(event)
      },
      { parent: this, register: false, surface: liveRow?.submenu }
    );

    this.childMenu = childMenu;

    childMenu.openNow({
      target: trigger,
      triggerEvent: this.currentContext?.triggerEvent,
      context: this.currentContext?.data
    });
    trigger.setAttribute("aria-expanded", String(childMenu.isOpen));
    if (childMenu.root && !liveRow) {
      childMenu.root.dataset.poprightSubmenu = "";
      childMenu.root.classList.add("popright-submenu", ...splitClasses(this.options.classes?.submenu ?? ""));
      childMenu.root.focus({ preventScroll: true });
    }
  }

  closeChild(reason: CloseReason = "manual", nativeEvent?: Event): void {
    const child = this.childMenu;
    if (!child) {
      return;
    }
    this.childMenu = null;
    child.close(reason, nativeEvent);
    child.destroy();
    const trigger = this.root?.querySelector<HTMLElement>("[data-popright-submenu-trigger][aria-expanded='true']");
    trigger?.setAttribute("aria-expanded", "false");
  }
}
