import assert from "node:assert/strict";
import test from "node:test";

const { createTouchTapGuard } = await import("./touch-tap-guard.ts");

test("suppresses synthesized click after touch drag >10px and permits small taps", () => {
  const guard = createTouchTapGuard();

  // Normal mouse click with no preceding touch
  assert.equal(guard.consumeSuppressedClick(), false);

  // Small jitter <= 10px permits click
  guard.onTouchStart(100, 100);
  guard.onTouchMove(105, 106); // hypot ~7.81px <= 10px
  assert.equal(guard.consumeSuppressedClick(), false);

  // Drag > 10px suppresses exactly the next click
  guard.onTouchStart(100, 100);
  guard.onTouchMove(100, 114); // 14px > 10px
  assert.equal(guard.consumeSuppressedClick(), true);
  assert.equal(guard.consumeSuppressedClick(), false);

  // touchCancel without moving past slop does not suppress subsequent clicks
  guard.onTouchStart(50, 50);
  guard.onTouchMove(53, 53);
  guard.onTouchCancel();
  assert.equal(guard.consumeSuppressedClick(), false);
});
