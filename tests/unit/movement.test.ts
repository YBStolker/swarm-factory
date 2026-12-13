import { describe, expect, it } from "vitest";
import { createWorld, queueOrder, step } from "../../src/sim/world";
import { hexCenter, hexTileAt } from "../../src/sim/hex";

/** Samples a segment and reports whether it crosses a blocked tile. */
function clearLine(
  world: ReturnType<typeof createWorld>,
  ax: number,
  ay: number,
  bx: number,
  by: number
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * 8);
  for (let step = 1; step <= steps; step += 1) {
    const t = step / steps;
    if (world.terrain.isBlockedAt(ax + dx * t, ay + dy * t)) {
      return false;
    }
  }
  return true;
}

describe("direct movement", () => {
  it("steers straight at a clear target instead of following tile waypoints", () => {
    const world = createWorld(501, 1);
    const startX = world.robots.x[0];
    const startY = world.robots.y[0];
    const startTile = hexTileAt(startX, startY);
    let goal: { x: number; y: number } | null = null;
    for (let radius = 4; radius <= 10 && goal === null; radius += 1) {
      for (let dy = -radius; dy <= radius && goal === null; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          if (dx * dx + dy * dy < radius * radius) {
            continue;
          }
          const x = startTile.x + dx;
          const y = startTile.y + dy;
          if (world.terrain.isBlocked(x, y)) {
            continue;
          }
          const center = hexCenter(x, y);
          if (clearLine(world, startX, startY, center.x, center.y)) {
            goal = { x, y };
            break;
          }
        }
      }
    }
    expect(goal).not.toBeNull();
    const target = goal as { x: number; y: number };
    const goalCenter = hexCenter(target.x, target.y);
    queueOrder(world, {
      kind: "move",
      ids: [0],
      x: goalCenter.x,
      y: goalCenter.y,
    });

    const endX = goalCenter.x;
    const endY = goalCenter.y;
    const lineX = endX - startX;
    const lineY = endY - startY;
    const lineLength = Math.sqrt(lineX * lineX + lineY * lineY);
    let moved = false;
    let maxDrift = 0;

    for (let tick = 0; tick < 120; tick += 1) {
      step(world);
      const x = world.robots.x[0];
      const y = world.robots.y[0];
      if (Math.abs(x - startX) + Math.abs(y - startY) < 0.01) {
        continue;
      }
      moved = true;
      const cross = Math.abs((x - startX) * lineY - (y - startY) * lineX);
      maxDrift = Math.max(maxDrift, cross / lineLength);
      if (Math.sqrt((endX - x) ** 2 + (endY - y) ** 2) < 0.05) {
        break;
      }
    }

    expect(moved).toBe(true);
    expect(maxDrift).toBeLessThan(0.05);
    expect(
      Math.sqrt(
        (world.robots.x[0] - endX) ** 2 + (world.robots.y[0] - endY) ** 2
      )
    ).toBeLessThan(0.1);
  });

  it("stops at an exact point instead of snapping to the square centre", () => {
    const world = createWorld(502, 1);
    const start = { x: world.robots.x[0], y: world.robots.y[0] };
    const target = { x: start.x + 0.13, y: start.y - 0.09 };

    queueOrder(world, {
      kind: "move",
      ids: [0],
      x: target.x,
      y: target.y,
    });
    for (let tick = 0; tick < 200; tick += 1) {
      step(world);
      if (world.robots.destActive[0] === 0) {
        break;
      }
    }

    expect(world.robots.x[0]).toBeCloseTo(target.x, 6);
    expect(world.robots.y[0]).toBeCloseTo(target.y, 6);
  });
});
