<p align="center">
  <img src="assets/popright-logo.png" alt="Popright logo" width="720">
</p>

# Popright

Popright is a tiny, typed, data-driven menu primitive for modern web apps.

Popright supports context menus and dropdown/action menus because those are the same interaction once they are open: a transient command surface with positioning, keyboard navigation, focus ownership, outside-click dismissal, submenus, and cleanup. The only meaningful difference is how the menu is triggered and anchored. Context menus usually open from pointer coordinates; dropdowns usually open from a trigger element.

That shared runtime is intentional. Popright uses one controller for all root menus, so only one dropdown or context menu can be visible at a time. Opening a dropdown closes an open context menu, and opening a context menu closes an open dropdown.

This repository is in early implementation. The current build includes the framework-agnostic core package and a React adapter package.

## Packages

- `popright`
- `@popright/react`

## Basic Usage

```ts
import { createContextMenu, createDropdownMenu } from "popright";
import "popright/styles.css";

const menu = createContextMenu(document.querySelector("#file-row")!, {
  items: [
    { id: "open", label: "Open" },
    { id: "rename", label: "Rename", shortcut: "F2" },
    { type: "separator" },
    { id: "delete", label: "Delete", variant: "danger" }
  ],
  onSelect({ id }) {
    console.log(id);
  }
});

menu.destroy();
```

```ts
const dropdown = createDropdownMenu(document.querySelector("#file-button")!, {
  items: [
    { id: "new", label: "New" },
    { id: "open", label: "Open" },
    { type: "separator" },
    { id: "print", label: "Print" }
  ]
});

dropdown.destroy();
```

For a complete vanilla example with dynamic items, submenus, and shared context/dropdown behavior, see [the live demo](https://vincentlaucsb.github.io/popright/) or [examples/vanilla/demo.js](examples/vanilla/demo.js).

## React Usage

```tsx
import { useContextMenu } from "@popright/react";

function AlbumRow({ album }) {
  const menu = useContextMenu<HTMLDivElement>({
    items: album.songs.map((song) => ({ id: song, label: song })),
    onSelect({ id }) {
      console.log(id);
    }
  });

  return <div ref={menu.ref}>{album.title}</div>;
}
```

```tsx
import { ContextMenu, DropdownMenu } from "@popright/react";

<ContextMenu items={[{ id: "play", label: "Play" }]}>
  <button type="button">Actions</button>
</ContextMenu>;

<DropdownMenu items={[{ id: "new", label: "New" }]}>
  <button type="button">File</button>
</DropdownMenu>;
```

The [React 19 live demo](https://vincentlaucsb.github.io/popright/react/) runs simple mode and a forwarded-ref trigger under `StrictMode`.

## Design Goals

- Context menus and dropdowns share one controller and one active-menu invariant.
- Menus are data-first and can be generated from application state.
- The core works without React; React is an adapter.
- Menus appear immediately. Popright does not ship built-in animations.
- Styling uses CSS variables, classes, and data attributes without design-system lock-in.

## Scripts

```sh
npm run build
npm run check
npm run test
npm run test:visual
npm run test:visual:update-screenshots
npm run build:demo
npm run serve:demo
```

`npm run serve:demo` rebuilds stale package and demo output before serving the vanilla demo at `http://localhost:4173` and the React demo at `http://localhost:4173/react/`. `npm run build:demo` is still available for CI and publishing workflows that only need the static files.

The workspace is intentionally dependency-light while the core API settles.


## Framework-owned DOM (0.2)

Run `npm run build:demo` and serve `dist-demo/live.html` for a working input and action alongside a data menu.

The default controller arbitrates between vanilla, React and framework-owned roots.
Use the same copy of `popright` in the bundle. This example expects a connected
hidden element with tabindex="-1", role="menu", and buttons with role="menuitem",
unique IDs and tabindex="-1".

```ts
import { createHeadlessMenu } from "popright";
const menu = createHeadlessMenu({
  root,
  getItems: () => Array.from(root.querySelectorAll("button"), element => ({
    id: element.id, element, disabled: element.disabled
  })),
  onOpenChange(open) { root.hidden = !open },
  onActiveChange(row) {
    if (row) root.setAttribute("aria-activedescendant", row.element.id);
    else root.removeAttribute("aria-activedescendant");
  }
});
trigger.oncontextmenu = event => {
  event.preventDefault();
  menu.open({ target: trigger, x: event.clientX, y: event.clientY, triggerEvent: event });
};
```

Supply only commands in live DOM order. Omit labels, dividers and form fields.
Return a render promise from onOpenChange(true) for asynchronous frameworks.
Core measures after it resolves. Close, replacement and destroy invalidate old
renders. Call refresh() after keyed updates, update({closeOnScroll:false}) for
options, close() to dismiss and destroy() when unmounting. For a dropdown pass
placement "target" and an open target. A row can provide one child LiveSurface
via submenu. closeOnSelect on a row overrides the root. Enter and Space trigger
the actual element click. Native controls outside registered rows keep their keys.

The framework owns the portal, children, classes, accessible names, active state
and hiding on close. Use a named dialog for mixed controls. Core temporarily
sets visibility, position, left, top, max-height, overflow-y and z-index.
It manages aria-expanded on submenu triggers (initialize false), listens for
click, pointer movement, keyboard, focus, outside pointer, scroll and resize,
and releases listeners and borrowed styles on close. It never removes a borrowed root.
