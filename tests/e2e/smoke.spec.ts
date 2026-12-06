import { expect, test, type Page } from "@playwright/test";

/** Box-selects the idle starting robots in the middle of the canvas. */
async function selectStartingRobots(page: Page): Promise<void> {
  const canvas = page.locator("canvas").first();
  const box = await canvas.boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  // Stay right of the fixed-width HUD and left of the inspector.
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.22);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.78, {
    steps: 8,
  });
  await page.mouse.up();
  await expect
    .poll(async () => Number(await page.getByTestId("selection-count").textContent()))
    .toBeGreaterThan(0);
}

/** Reads one item count from the inspector's selected-cargo summary. */
function cargoCount(text: string, item: string): number {
  const match = new RegExp(`${item} ×(\\d+)`).exec(text);
  return match === null ? 0 : Number(match[1]);
}

/** Selects the starting robots and collects the hub's starting kit. */
async function claimStartingKit(page: Page): Promise<void> {
  await selectStartingRobots(page);
  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByTestId("target")).toContainText("hub");
  await expect(page.getByTestId("target")).toContainText("600");
  await page.getByRole("button", { name: "Collect storage" }).click();
  await expect(page.getByTestId("notice")).toContainText("Collected storage");
}

test("boots, ticks at 20 UPS, and pauses", async ({ page }) => {
  await page.goto("/");

  const canvas = page.locator("canvas").first();
  await expect(canvas).toBeVisible();
  await expect(page.getByTestId("entities")).toHaveText("3");
  await expect(page.getByTestId("hash")).toHaveText(/^[0-9a-f]{8}$/);
  await expect(page.getByLabel("minimap")).toBeVisible();

  const tick = page.getByTestId("tick");
  await expect
    .poll(async () => Number(await tick.textContent()), { timeout: 10_000 })
    .toBeGreaterThan(5);

  // Roughly 20 ticks per second, so ~1 second should add about 20.
  const before = Number(await tick.textContent());
  await page.waitForTimeout(1000);
  const after = Number(await tick.textContent());
  expect(after - before).toBeGreaterThan(10);
  expect(after - before).toBeLessThan(30);

  await page.getByRole("button", { name: "pause" }).click();
  // Let any tick already in flight land before sampling the paused value.
  await page.waitForTimeout(150);
  const paused = Number(await tick.textContent());
  await page.waitForTimeout(500);
  expect(Number(await tick.textContent()) - paused).toBeLessThanOrEqual(2);
});

test("4x advances four times as fast", async ({ page }) => {
  await page.goto("/");
  const tick = page.getByTestId("tick");

  await expect
    .poll(async () => Number(await tick.textContent()), { timeout: 10_000 })
    .toBeGreaterThan(2);

  await page.getByRole("button", { name: "4×" }).click();
  const before = Number(await tick.textContent());
  await page.waitForTimeout(1000);
  const after = Number(await tick.textContent());

  // 4x is 80 ticks per second; allow for a slow CI machine.
  expect(after - before).toBeGreaterThan(40);
});

test("hand-crafts from selected robot cargo", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("entities")).toHaveText("3");
  await claimStartingKit(page);
  const cargo = page.getByTestId("selection-cargo");
  const before = cargoCount(await cargo.innerText(), "iron_plate");
  await page.getByTestId("craft-iron_plate").click();

  await expect
    .poll(async () => cargoCount(await cargo.innerText(), "iron_plate"), {
      timeout: 5_000,
    })
    .toBe(before + 1);
});

test("opens the editor, type-checks, and deploys a program", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("entities")).toHaveText("3");

  await page.getByTestId("script-open").click();
  const dialog = page.getByRole("dialog", { name: "robot program" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("outline")).toBeVisible();
  await expect(dialog.getByText("clean")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "close" }).click();

  const canvas = page.locator("canvas").first();
  const box = await canvas.boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  await page.getByRole("button", { name: "pause" }).click();
  // Stay right of the fixed-width HUD and left of the inspector.
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.22);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.78, {
    steps: 8,
  });
  await page.mouse.up();
  await expect
    .poll(async () => Number(await page.getByTestId("selection-count").textContent()))
    .toBeGreaterThan(0);

  await page.getByTestId("script-open").click();
  await page.getByTestId("script-deploy").click();
  await expect(page.getByTestId("deploy-result")).toContainText(
    /deployed miner to \d+ robot/
  );
  await expect(page.getByTestId("script-status")).toContainText("miner");
  await expect(page.getByTestId("script-status")).toContainText("running");
});

test("middle-drag pans and right-drag does not", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("entities")).toHaveText("3");
  await page.getByRole("button", { name: "pause" }).click();
  await page.waitForTimeout(250);

  const clip = { x: 400, y: 100, width: 400, height: 300 };
  await page.mouse.move(400, 100);
  await page.waitForTimeout(150);
  const before = await page.screenshot({ clip });

  await page.mouse.move(900, 400);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(700, 280, { steps: 8 });
  await page.mouse.up({ button: "right" });
  await page.mouse.move(400, 100);
  await page.waitForTimeout(200);
  expect((await page.screenshot({ clip })).equals(before)).toBe(true);

  await page.mouse.move(900, 400);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(650, 300, { steps: 8 });
  await page.mouse.up({ button: "middle" });
  await page.mouse.move(400, 100);
  await page.waitForTimeout(200);
  expect((await page.screenshot({ clip })).equals(before)).toBe(false);
});

test("builds another robot from selected cargo", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("entities")).toHaveText("3");
  await claimStartingKit(page);

  // Pan the known free ore hex into the clickable area, then place one robot.
  await page.mouse.move(900, 400);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(600, 400, { steps: 10 });
  await page.mouse.up({ button: "middle" });
  await page.getByTestId("build-robot").click();
  await page.mouse.click(990, 160);
  await expect(page.getByTestId("notice")).toContainText("robot built");
  await expect(page.getByTestId("entities")).toHaveText("4");
});

test("saves and loads the world through the autosave slot", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("entities")).toHaveText("3");

  await page.getByTestId("save-game").click();
  await expect(page.getByTestId("save-status")).toContainText(/saved at tick \d+/);
  const saveStatus = await page.getByTestId("save-status").innerText();
  const saved = Number(/saved at tick (\d+)/.exec(saveStatus)?.[1] ?? "0");
  await page.waitForTimeout(300);

  await page.getByTestId("load-game").click();
  await expect(page.getByTestId("save-status")).toContainText(/loaded tick \d+/);
  const loaded = Number(await page.getByTestId("tick").textContent());
  expect(loaded).toBeGreaterThanOrEqual(saved);
  expect(loaded).toBeLessThan(saved + 20);
});

test("shows missions and settings", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("missions")).toContainText("Power the drill");
  await page.getByTestId("missions").getByRole("button", { name: "hint" }).click();
  await expect(page.getByTestId("missions")).toContainText("build → drill");

  await page.getByRole("button", { name: "settings" }).click();
  const dialog = page.getByRole("dialog", { name: "settings" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("colorblind-safe robot palette").check();
  await dialog.getByRole("button", { name: "close" }).click();
  await expect(dialog).toBeHidden();
});

test("builds a drill on ore, fuels it, and collects output", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("entities")).toHaveText("3");
  await claimStartingKit(page);

  // Pan the iron patch into the clickable area with a middle-button drag.
  await page.mouse.move(900, 400);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(600, 400, { steps: 10 });
  await page.mouse.up({ button: "middle" });

  await page.getByTestId("build-drill").click();
  await page.mouse.click(990, 160);
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: "select", exact: true }).click();
  await page.mouse.click(990, 160);

  await expect(page.getByTestId("target")).toContainText("drill");
  await page.getByRole("button", { name: /^coal .10$/ }).click();
  await page.getByRole("button", { name: /^4/ }).click();

  await expect(page.getByTestId("target")).toContainText("iron_ore", {
    timeout: 10_000,
  });

  await page.getByRole("button", { name: "Collect output" }).click();
  await expect(page.getByTestId("notice")).toContainText("Collected output");
});

test("box select fills the inspector and right-click moves the selection", async ({
  page,
}) => {
  await page.goto("/");
  await expect
    .poll(async () => Number(await page.getByTestId("tick").textContent()), {
      timeout: 10_000,
    })
    .toBeGreaterThan(5);

  await page.getByRole("button", { name: "pause" }).click();

  const canvas = page.locator("canvas").first();
  const box = await canvas.boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }

  const startX = box.x + box.width * 0.4;
  const startY = box.y + box.height * 0.4;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.78, box.y + box.height * 0.8, {
    steps: 8,
  });
  await page.mouse.up();

  await expect
    .poll(async () => Number(await page.getByTestId("selection-count").textContent()))
    .toBeGreaterThan(0);
  await expect(page.getByTestId("inspector")).toBeVisible();

  // Editor commands apply while paused, so the inspector updates immediately.
  await page.getByRole("button", { name: "Pin as working" }).click();
  await expect(
    page.getByRole("button", { name: "Resume work" })
  ).toBeVisible({ timeout: 5_000 });
  await page.getByRole("button", { name: "Resume work" }).click();

  // Right-click is a move order; it is queued while paused and must not throw.
  await page.mouse.click(
    box.x + box.width * 0.6,
    box.y + box.height * 0.5,
    { button: "right" }
  );
  await page.getByRole("button", { name: "1×" }).click();
  await page.waitForTimeout(500);
  await expect(page.getByTestId("tick")).not.toHaveText(/^0$/);
});

