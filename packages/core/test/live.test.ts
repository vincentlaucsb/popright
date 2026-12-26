// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  createHeadlessMenu,
  createDropdownMenu,
  type LiveRow,
} from "../src/index.js";

const destroyers: (() => void)[] = [];
afterEach(() => {
  destroyers.splice(0).forEach((fn) => fn());
  document.body.replaceChildren();
});
function setup(reveal?: () => Promise<void>) {
  const root = document.createElement("div");
  root.tabIndex = -1;
  const input = document.createElement("input");
  const rows: LiveRow[] = ["A", "B", "C"].map((id) => ({
    id,
    element: document.createElement("button"),
    disabled: id === "B",
  }));
  root.append(...rows.map((r) => r.element), input);
  document.body.append(root);
  const active = vi.fn();
  const menu = createHeadlessMenu({
    root,
    getItems: () => rows,
    onActiveChange: active,
    onOpenChange: (open) => (open ? reveal?.() : undefined),
  });
  destroyers.push(menu.destroy);
  const key = (key: string, el: HTMLElement = root) =>
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  return { root, input, rows, menu, key, active };
}
it("borrows nodes and leaves input keyboard events alone", () => {
  const { root, input, menu, key, active, rows } = setup();
  const click = vi.fn();
  rows[2].element.onclick = click;
  rows[2].closeOnSelect = false;
  for (let i = 0; i < 3; i++) {
    menu.open();
    menu.close();
  }
  menu.open();
  key("ArrowDown");
  expect(active).toHaveBeenLastCalledWith(rows[2]);
  key("Enter");
  expect(click).toHaveBeenCalledTimes(1);
  input.focus();
  for (const k of ["ArrowDown", " ", "Tab", "Home"])
    expect(key(k, input)).toBe(true);
  expect(menu.isOpen).toBe(true);
  menu.destroy();
  menu.destroy();
  expect(root.isConnected).toBe(true);
  expect(root.style.position).toBe("");
  expect(key("ArrowDown")).toBe(true);
});
it("tracks keys across reorder and removal", () => {
  const { menu, rows, key, active } = setup();
  menu.open();
  key("End");
  rows.reverse();
  menu.refresh();
  expect(active).toHaveBeenLastCalledWith(rows[0]);
  rows.shift();
  menu.refresh();
  expect(active).toHaveBeenLastCalledWith(rows[1]);
});
it("cancels queued native events and async reveals", async () => {
  const pending: (() => void)[] = [];
  const { menu, root } = setup(
    () => new Promise<void>((done) => pending.push(done)),
  );
  menu.open({ triggerEvent: new Event("contextmenu") });
  menu.close();
  await Promise.resolve();
  expect(menu.isOpen).toBe(false);
  menu.open();
  menu.open();
  pending[0]();
  await Promise.resolve();
  expect(document.activeElement).not.toBe(root);
  const vanilla = createDropdownMenu({
    items: [{ id: "other", label: "Other" }],
  });
  destroyers.push(vanilla.destroy);
  vanilla.open();
  pending[1]();
  await Promise.resolve();
  expect(document.activeElement).toBe(vanilla.root);
  menu.open();
  expect(vanilla.isOpen).toBe(false);
  menu.destroy();
  pending[2]();
  await Promise.resolve();
  expect(document.activeElement).not.toBe(root);
});
it("preserves an outside input's focus and lets a command override the default", () => {
  const { menu, rows } = setup();
  menu.update({ closeOnSelect: false });
  rows[0].closeOnSelect = true;
  menu.open();
  rows[0].element.click();
  expect(menu.isOpen).toBe(false);
  const outside = document.createElement("input");
  document.body.append(outside);
  menu.open();
  outside.focus();
  expect(menu.isOpen).toBe(false);
  expect(document.activeElement).toBe(outside);
});
it("opens a child surface and returns focus to the parent", () => {
  const { menu, rows, key, root } = setup();
  const child = setup();
  rows[0].submenu = { root: child.root, getItems: () => child.rows };
  menu.open();
  key("ArrowRight");
  expect(document.activeElement).toBe(child.root);
  child.key("ArrowLeft");
  expect(document.activeElement).toBe(root);
  key("ArrowRight");
  child.key("Enter");
  expect(menu.isOpen).toBe(false);
});
