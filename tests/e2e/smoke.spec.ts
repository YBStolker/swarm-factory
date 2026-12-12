import { expect, test, type Page } from "@playwright/test";

/** Box-selects the idle starting robots in the middle of the canvas. */
async function selectStartingRobots(page: Page): Promise<void> {
  await expect
    .poll(async () => Number(await page.getByTestId("tick").textContent()), {
      timeout: 10_000,
    })
    .toBeGreaterThan(5);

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
  await expect(page.getByTestId("info-view")).toContainText(/\d+ robots selected/);
  await expect(page.getByTestId("world-panel")).toBeHidden();
}

/** Selects exactly one starting robot by narrowing a box selection. */
async function selectSingleStartingRobot(page: Page): Promise<void> {
  await selectStartingRobots(page);
  await expect(page.getByTestId("info-view")).toContainText("3 robots selected");
  await expect(page.getByTestId("robot-list")).toContainText("Alice");
  await expect(page.getByTestId("script-panel")).toBeHidden();

  await page.mouse.click(665, 129);
  await expect(page.getByTestId("world-panel")).toBeHidden();
  await expect(page.getByTestId("robot-list")).toBeHidden();
  await expect(page.getByTestId("script-panel")).toBeVisible();
}

/** Middle-drags the map sideways from a point clear of the HUD and inspector. */
async function panMap(page: Page, distance = 300): Promise<void> {
  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  const y = box.y + box.height / 2;
  const startX = box.x + box.width * 0.75;
  await page.mouse.move(startX, y);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(startX - distance, y, { steps: 10 });
  await page.mouse.up({ button: "middle" });
}

test("boots, ticks at 20 UPS, and pauses", async ({ page }) => {
  await page.goto("/");

  const canvas = page.locator("canvas").first();
  await expect(canvas).toBeVisible();
  await expect(page.getByTestId("entities")).toHaveText("3");
  await expect(page.getByTestId("hash")).toHaveText(/^[0-9a-f]{8}$/);
  await expect(page.getByLabel("minimap")).toBeVisible();
  await expect(page.getByRole("group", { name: "tools" })).toHaveCount(0);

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

test("selecting any hex of the hub selects the whole structure", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("entities")).toHaveText("3");

  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  // Inside the hub's single larger hexagon, outside its centre tile.
  await page.mouse.click(
    box.x + box.width / 2 + 65,
    box.y + box.height / 2 - 11
  );
  await expect(page.getByTestId("target")).toContainText("hub");
  await expect(page.getByTestId("target")).toContainText("tile 64, 64");
});

test("robots craft from storage in range and hold the product", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("entities")).toHaveText("3");
  await selectSingleStartingRobot(page);

  await page.getByRole("button", { name: "example: crafter" }).click();
  await page.getByTestId("script-run").click();
  await expect(page.getByTestId("script-state")).toHaveAttribute(
    "data-status",
    "running"
  );

  await page.mouse.click(665, 129);
  await expect(page.getByTestId("robot-holding")).toHaveText("iron_plate", {
    timeout: 10_000,
  });
  await expect(page.getByTestId("robot-inventory")).toContainText("empty (0/0)");
});

test("keeps the info view docked and runs or stops a script", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("entities")).toHaveText("3");

  const panel = page.getByTestId("script-panel");
  await expect(page.getByTestId("info-view")).toBeVisible();
  await expect(
    page.getByTestId("info-view").getByTestId("missions")
  ).toBeVisible();
  await expect(panel).toBeHidden();

  await selectSingleStartingRobot(page);
  await expect(page.getByTestId("missions")).toBeHidden();
  await expect(panel).toBeVisible();
  await expect(panel.getByText("outline")).toBeVisible();
  await expect(panel.getByText("clean")).toBeVisible({ timeout: 15_000 });

  const state = page.getByTestId("script-state");
  const run = page.getByTestId("script-run");
  await expect(page.getByTestId("script-file")).toHaveText(/\.ts$/);
  await expect(state).toHaveAttribute("data-status", "stopped");
  await expect(state).toContainText("Stopped");
  await expect(run).toHaveText("Run");

  await run.click();
  await expect(state).toHaveAttribute("data-status", "running");
  await expect(state).toContainText("Running");
  await expect(run).toHaveText("Stop");
  await expect(page.getByTestId("script-status")).toContainText("Running");

  // Editing the buffer stops the running script immediately.
  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.type(" ");
  await expect(state).toHaveAttribute("data-status", "stopped");
  await expect(state).toContainText("Stopped");
  await expect(run).toHaveText("Run");

  await run.click();
  await expect(state).toHaveAttribute("data-status", "running");
  await run.click();
  await expect(state).toHaveAttribute("data-status", "stopped");
  await expect(state).toContainText("Stopped");
  await expect(run).toHaveText("Run");
});

test("gives each robot its own editable script file", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await selectSingleStartingRobot(page);

  const editor = page.locator(".cm-content");
  await expect(page.getByTestId("script-file")).toHaveText("Alice.ts");
  await page.getByRole("button", { name: "example: crafter" }).click();
  await expect(editor).toContainText("ctx.craft");

  await page.mouse.click(745, 227);
  await expect(page.getByTestId("world-panel")).toBeHidden();
  await expect(page.getByTestId("script-file")).toHaveText("Adam.ts");
  await expect(editor).toContainText("return null");
  await expect(editor).not.toContainText("ctx.craft");

  await page.mouse.click(665, 129);
  await expect(page.getByTestId("script-file")).toHaveText("Alice.ts");
  await expect(editor).toContainText("ctx.craft");
});

test("inserts a tab character in the editor instead of moving focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await selectSingleStartingRobot(page);

  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("a");
  await page.keyboard.press("Tab");
  await page.keyboard.type("b");

  await expect(editor).toBeFocused();
  const text = await editor.evaluate((element) => element.textContent ?? "");
  expect(text).toContain("a\tb");
});

test("formats the script from the editor header", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await selectSingleStartingRobot(page);

  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type(
    "export function main(ctx:RobotContext):Intent|null{return null}"
  );

  const format = page.getByTestId("script-format");
  await expect(format).toBeVisible();
  await format.click();

  await expect
    .poll(async () => await editor.evaluate((element) => element.textContent ?? ""))
    .toContain("ctx: RobotContext");

  const text = await editor.evaluate((element) => element.textContent ?? "");
  expect(text).toContain("ctx: RobotContext");
  expect(text).toContain("Intent | null");
});

test("autocompletes ctx members after a dot", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await selectSingleStartingRobot(page);

  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type(
    "export function main(ctx: RobotContext): Intent | null {\n  ctx."
  );

  const tooltip = page.locator(".cm-tooltip-autocomplete");
  await expect(tooltip).toBeVisible({ timeout: 10_000 });
  await expect(tooltip).toContainText("scan");
  await expect(tooltip).toContainText("moveTo");

  // The active option uses the brighter panel accent, not one-dark's dim row.
  await expect(tooltip.locator('li[aria-selected="true"]').first()).toHaveCSS(
    "background-color",
    "rgb(47, 110, 168)"
  );

  // Tab accepts the active completion instead of inserting a tab.
  const selectedLabel = (
    await tooltip.locator('li[aria-selected="true"]').first().innerText()
  )
    .trim()
    .split(/\s+/)[0];
  await page.keyboard.press("Tab");
  await expect(tooltip).toBeHidden();
  const text = await editor.evaluate((element) => element.textContent ?? "");
  expect(text).toContain(`ctx.${selectedLabel}`);
});

test("marks a manual order as controlled until it finishes", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await selectSingleStartingRobot(page);

  const state = page.getByTestId("script-state");
  const run = page.getByTestId("script-run");
  await run.click();
  await expect(state).toHaveAttribute("data-status", "running");

  // The world panel is hidden while a robot is selected; clear the selection
  // to reach the pause control.
  await page.mouse.click(400, 300);
  await expect(page.getByTestId("world-panel")).toBeVisible();
  await page.getByRole("button", { name: "pause" }).click();

  // Select Alice again and issue a manual order while paused.
  await page.mouse.click(665, 129);
  await page.mouse.click(750, 250, { button: "right" });
  await expect(state).toHaveAttribute("data-status", "controlled");
  await expect(state).toContainText("Controlled");
  await expect(run).toHaveText("Run");

  // Clear the selection to reach the speed control, then let the order finish.
  await page.mouse.click(400, 300);
  await expect(page.getByTestId("world-panel")).toBeVisible();
  await page.getByRole("button", { name: "1×" }).click();
  await expect(state).toHaveAttribute("data-status", "stopped", {
    timeout: 15_000,
  });
  await expect(state).toContainText("Stopped");
});

test("right-click ore walks there and mines", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await selectSingleStartingRobot(page);

  const holding = page.getByTestId("robot-holding");
  await expect(holding).toHaveText("empty");
  await panMap(page);
  await page.mouse.click(990, 160, { button: "right" });
  await expect(holding).not.toHaveText("empty", { timeout: 15_000 });
  await expect(page.getByTestId("script-state")).toHaveAttribute(
    "data-status",
    "stopped",
    { timeout: 15_000 }
  );
});

test("right-click storage takes all it can and then puts it back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await selectSingleStartingRobot(page);

  const holding = page.getByTestId("robot-holding");
  await expect(holding).toHaveText("empty");

  await page.mouse.click(640, 220, { button: "right" });
  await expect(holding).not.toHaveText("empty", { timeout: 10_000 });
  await expect(page.getByTestId("script-state")).toHaveAttribute(
    "data-status",
    "stopped",
    { timeout: 10_000 }
  );

  await page.mouse.click(640, 220, { button: "right" });
  await expect(holding).toHaveText("empty", { timeout: 10_000 });
});

test("switches the split orientation and resizes the info view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await selectSingleStartingRobot(page);

  const workspace = page.getByTestId("workspace");
  const worldView = page.getByTestId("world-view");
  const infoView = page.getByTestId("info-view");
  const panel = page.getByTestId("script-panel");
  const bar = page.getByTestId("split-bar");
  await expect(worldView).toBeVisible();
  await expect(infoView).toBeVisible();
  await expect(panel).toBeVisible();
  await expect(workspace).toHaveClass(/horizontal/);
  await expect(bar).toHaveAttribute("aria-orientation", "horizontal");
  await expect(bar).toHaveAttribute("aria-label", "resize views");

  const stacked = await infoView.boundingBox();
  expect(stacked).not.toBeNull();
  expect(stacked!.width).toBeGreaterThan(1200);
  expect(stacked!.height).toBeLessThan(400);

  await page.getByTestId("split-vertical").click();
  await expect(workspace).toHaveClass(/vertical/);
  await expect(bar).toHaveAttribute("aria-orientation", "vertical");
  await expect(page.getByTestId("split-vertical")).toHaveAttribute(
    "aria-pressed",
    "true"
  );

  const beside = await infoView.boundingBox();
  expect(beside).not.toBeNull();
  expect(beside!.width).toBeLessThan(700);
  expect(beside!.height).toBeGreaterThan(700);

  const barBox = await bar.boundingBox();
  if (barBox === null) {
    throw new Error("split bar has no bounding box");
  }
  await page.mouse.move(barBox.x + barBox.width / 2, barBox.y + 300);
  await page.mouse.down();
  await page.mouse.move(barBox.x - 70, barBox.y + 300, { steps: 8 });
  await page.mouse.up();

  const wider = await infoView.boundingBox();
  expect(wider).not.toBeNull();
  expect(wider!.width).toBeGreaterThan(beside!.width + 30);

  await page.getByTestId("split-horizontal").click();
  await expect(bar).toHaveAttribute("aria-orientation", "horizontal");
  const restacked = await infoView.boundingBox();
  expect(restacked).not.toBeNull();
  expect(restacked!.width).toBeGreaterThan(1200);
  expect(restacked!.height).toBeLessThan(400);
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

test("default robots hold one item each", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("entities")).toHaveText("3");
  await selectStartingRobots(page);
  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByTestId("target")).toContainText("hub");

  await page.getByTestId("withdraw-iron_plate").click();
  await page.getByTestId("withdraw-coal").click();
  await expect(page.getByTestId("notice")).toContainText("Nothing to collect");

  // Selecting the robot clears the hub target and shows its held item.
  await page.mouse.click(665, 129);
  await expect(page.getByTestId("target")).toBeHidden();
  await expect(page.getByTestId("robot-holding")).toHaveText("iron_plate");
  await expect(page.getByTestId("robot-inventory")).toContainText("empty (0/0)");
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
  await expect(
    page.getByTestId("info-view").getByTestId("missions")
  ).toContainText("Power the drill");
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
  await selectStartingRobots(page);
  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByTestId("target")).toContainText("hub");
  await page.getByTestId("withdraw-iron_plate").click();
  await expect(page.getByTestId("notice")).toContainText("Collected storage");

  // Clear the hub target so the world panel with the build tools is visible.
  await page.mouse.click(400, 300);
  await expect(page.getByTestId("world-panel")).toBeVisible();

  // Pan the iron patch into the clickable area with a middle-button drag.
  await panMap(page);

  await page.getByTestId("build-drill").click();
  await page.mouse.click(990, 160);
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape");
  await page.mouse.click(990, 160);
  await expect(page.getByTestId("target")).toContainText("drill plan");
  await page.getByTestId("deposit-iron_plate").click();
  for (let trip = 0; trip < 2; trip += 1) {
    await page.mouse.click(370, 220);
    await expect(page.getByTestId("target")).toContainText("hub");
    await page.getByTestId("withdraw-iron_plate").click();
    await expect(page.getByTestId("notice")).toContainText("Collected storage");
    await page.mouse.click(990, 160);
    await expect(page.getByTestId("target")).toContainText("drill plan");
    await page.getByTestId("deposit-iron_plate").click();
  }
  // Clear the plan target so the speed control is visible.
  await page.mouse.click(400, 300);
  await expect(page.getByTestId("world-panel")).toBeVisible();
  await page.getByRole("button", { name: /^4/ }).click();

  // Fetch coal before the crew moves, while the hub is still easy to click.
  await page.mouse.click(370, 220);
  await expect(page.getByTestId("target")).toContainText("hub");
  await page.getByTestId("withdraw-coal").click();
  await expect(page.getByTestId("notice")).toContainText("Collected storage");
  await page.mouse.click(990, 160);
  await expect(page.getByTestId("target")).toContainText("drill plan");

  await page.mouse.click(990, 160, { button: "right" });
  await page.waitForTimeout(2500);
  await page.getByTestId("construct-plan").click();
  await expect(page.getByTestId("target")).toContainText("drill #", {
    timeout: 15_000,
  });
  await page.getByTestId("deposit-coal").click();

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

  await expect(page.getByTestId("info-view")).toContainText(/\d+ robots selected/);
  await expect(page.getByTestId("world-panel")).toBeHidden();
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
  // Clear the selection to reach the world panel and resume the simulation.
  await page.mouse.click(
    box.x + box.width * 0.2,
    box.y + box.height * 0.5
  );
  await expect(page.getByTestId("world-panel")).toBeVisible();
  await page.getByRole("button", { name: "1×" }).click();
  await page.waitForTimeout(500);
  await expect(page.getByTestId("tick")).not.toHaveText(/^0$/);
});

