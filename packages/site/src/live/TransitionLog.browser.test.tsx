import "../styles/global.css";
import "@mark1russell7/site-pages/scroll-cue.css";
import type { LifecycleState } from "page-lifecycle-tracker";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TransitionLog } from "./TransitionLog.tsx";
import type { VisitEvent } from "./visit.ts";

// The box of the table on the home page at 360 px, and the wide fonts of the site check: Verdana, else DejaVu Sans
const PHONE_BOX = 286;
const WIDE_FONT = 'Verdana, "DejaVu Sans", "Bitstream Vera Sans", sans-serif';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  container.style.width = `${PHONE_BOX}px`;
  container.style.fontFamily = WIDE_FONT;
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  root.unmount();
  container.remove();
});

/** This function renders the table of a visit and gives its scroll region. */
function region(events: readonly VisitEvent[]): HTMLElement {
  flushSync(() => root.render(<TransitionLog events={events} />));
  const found = container.querySelector<HTMLElement>('[role="region"]');
  if (!found) throw new Error("No region");
  return found;
}

const load = (state: LifecycleState): VisitEvent => ({ kind: "load", at: 0, state, navigation: "navigate" });

describe("TransitionLog on a phone, in a wide font", () => {
  it.each(["active", "passive", "hidden"] as const)("fits the row of a page load in the state %s", (state) => {
    const box = region([load(state)]);
    expect(box.clientWidth).toBe(PHONE_BOX);
    expect(box.scrollWidth).toBeLessThanOrEqual(PHONE_BOX);
  });

  it("shows the scroll cue when a long event name makes the table wider than the box", () => {
    const box = region([load("passive"), { kind: "transition", at: 1200, from: "passive", to: "terminated", trigger: "visibilitychange" }]);
    expect(box.scrollWidth).toBeGreaterThan(box.clientWidth);
    expect(box.classList.contains("scroll-cue")).toBe(true);
    expect(getComputedStyle(box).animationName).toBe("scroll-cue-fades");
  });
});
