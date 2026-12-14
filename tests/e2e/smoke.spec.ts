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

/** Clicks the starting robot two squares above the hub centre. */
async function clickAlice(page: Page): Promise<void> {
  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  await page.mouse.click(
    box.x + box.width / 2 + 14,
    box.y + box.height / 2 - 43
  );
}

/** Clicks the starting robot two squares right of the hub centre. */
async function clickAdam(page: Page): Promise<void> {
  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  await page.mouse.click(
    box.x + box.width / 2 + 72,
    box.y + box.height / 2 + 14
  );
}

/** Selects exactly one starting robot by narrowing a box selection. */
async function selectSingleStartingRobot(page: Page): Promise<void> {
  await selectStartingRobots(page);
  await expect(page.getByTestId("info-view")).toContainText("3 robots selected");
  await expect(page.getByTestId("robot-list")).toContainText("Alice");
  await expect(page.getByTestId("script-panel")).toBeHidden();

  await clickAlice(page);
  await expect(page.getByTestId("world-panel")).toBeHidden();
  await expect(page.getByTestId("robot-list")).toBeHidden();
  await expect(page.getByTestId("script-panel")).toBeVisible();
}

/** Enters the world through the opening menu as a fresh game. */
async function startNewGame(page: Page): Promise<void> {
  await expect(page.getByTestId("opening-menu")).toBeVisible();
  await page.getByTestId("new-game").click();
  await expect(page.getByTestId("opening-menu")).toBeHidden();
}

interface TestStack {
  item: string;
  count: number;
}

interface AutosavePatch {
  hubItems?: TestStack[];
  chestTiles?: Array<{ x: number; y: number }>;
  workbenchTiles?: Array<{ x: number; y: number }>;
}

/** Patches the local autosave and loads it back into the running game. */
async function patchAutosave(
  page: Page,
  patch: AutosavePatch
): Promise<void> {
  await expect(page.getByTestId("entities")).toHaveText("3");
  await page.getByTestId("save-game").click();
  await expect(page.getByTestId("save-status")).toContainText(
    /saved at tick \d+/
  );
  await page.evaluate(async (mutation) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("swarm-factory", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = await new Promise<{
      savedAt: number;
      save: {
        structures: Array<{
          id: number;
          kind: string;
          x: number;
          y: number;
          rotation: number;
          input: Array<{ item: string; count: number }>;
          output: Array<{ item: string; count: number }>;
          fuel: number;
          progress: number;
          recipe: string | null;
          plan: boolean;
          tiles: Array<{ x: number; y: number }>;
        }>;
        nextStructureId: number;
      };
    }>((resolve, reject) => {
      const transaction = db.transaction("saves", "readonly");
      const request = transaction.objectStore("saves").get("autosave");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const hub = record.save.structures.find(
      (structure) => structure.kind === "hub"
    );
    if (hub === undefined) {
      throw new Error("autosave has no hub");
    }
    if (mutation.hubItems !== undefined) {
      hub.input = mutation.hubItems;
    }
    if (
      mutation.chestTiles !== undefined ||
      mutation.workbenchTiles !== undefined
    ) {
      const baseId = 100;
      const placements = [
        ...(mutation.chestTiles ?? []).map((tile) => ({
          tile,
          kind: "chest",
        })),
        ...(mutation.workbenchTiles ?? []).map((tile) => ({
          tile,
          kind: "workbench",
        })),
      ];
      record.save.structures = [
        hub,
        ...placements.map(({ tile, kind }, index) => ({
          id: baseId + index,
          kind,
          x: tile.x,
          y: tile.y,
          rotation: 0,
          input: [],
          output: [],
          fuel: 0,
          progress: 0,
          recipe: null,
          plan: false,
          tiles: [{ x: tile.x, y: tile.y }],
        })),
      ];
      record.save.nextStructureId = baseId + placements.length;
    }
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("saves", "readwrite");
      transaction.objectStore("saves").put(record, "autosave");
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    db.close();
  }, patch);
  await page.getByTestId("load-game").click();
  await expect(page.getByTestId("save-status")).toContainText(
    /loaded tick \d+/
  );
}

/** Seeds the hub with test stock and loads the patched save. */
async function stockHub(page: Page, stacks: TestStack[]): Promise<void> {
  await patchAutosave(page, { hubItems: stacks });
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

test("opens with a menu and starts a new game", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("opening-menu")).toBeVisible();
  await expect(page.getByTestId("menu-save")).toContainText("no local save");
  await expect(page.getByTestId("load-game-menu")).toBeDisabled();

  await startNewGame(page);
  await expect(page.getByTestId("entities")).toHaveText("3");
});

test("boots, ticks at 20 UPS, and pauses", async ({ page }) => {
  await page.goto("/");
  await startNewGame(page);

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
  await startNewGame(page);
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

test("selecting any tile of the hub selects the whole structure", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await expect(page.getByTestId("entities")).toHaveText("3");

  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  // Inside the hub's right-middle square, outside its centre square.
  await page.mouse.click(
    box.x + box.width / 2 + 45,
    box.y + box.height / 2
  );
  await expect(page.getByTestId("target")).toContainText("hub");
  await expect(page.getByTestId("target")).toContainText("tile 64, 64");
});

test("names the selection view for the current selection", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await expect(page.getByTestId("entities")).toHaveText("3");
  const label = page.getByTestId("selection-view-label");
  await expect(label).toHaveText("no selection view");

  await selectStartingRobots(page);
  await expect(label).toHaveText("multiple robots selection view");

  await clickAlice(page);
  await expect(label).toHaveText("robot selection view");

  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(label).toHaveText("hub selection view");
});

test("robot chips narrow the selection and centre the camera", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await expect
    .poll(async () => Number(await page.getByTestId("tick").textContent()), {
      timeout: 10_000,
    })
    .toBeGreaterThan(5);
  await page.getByRole("button", { name: "pause" }).click();
  await selectStartingRobots(page);

  const label = page.getByTestId("selection-view-label");
  await expect(label).toHaveText("multiple robots selection view");
  const chips = page.getByTestId("robot-list").getByRole("button");
  await expect(chips).toHaveCount(3);
  await page.getByTestId("robot-chip-1").click({ button: "right" });
  await expect(chips).toHaveCount(2);
  await expect(page.getByTestId("info-view")).toContainText("2 robots selected");
  await expect(page.getByTestId("robot-chip-1")).toBeHidden();

  await page
    .getByTestId("robot-list")
    .getByRole("button", { name: /Alice/ })
    .click();
  await expect(label).toHaveText("robot selection view");

  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  await page.mouse.click(
    box.x + box.width * 0.9,
    box.y + box.height * 0.1
  );
  await expect(label).toHaveText("no selection view");

  // The camera centred on Alice, so the screen centre selects her again.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(label).toHaveText("robot selection view");
});

test("target chips narrow the selection and centre the camera", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);

  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await patchAutosave(page, {
    chestTiles: [
      { x: 67, y: 64 },
      { x: 69, y: 64 },
      { x: 71, y: 64 },
    ],
  });

  await page.mouse.move(cx + 80, cy - 30);
  await page.mouse.down();
  await page.mouse.move(cx + 250, cy + 30, { steps: 8 });
  await page.mouse.up();

  const label = page.getByTestId("selection-view-label");
  await expect(label).toHaveText("multiple structures selection view");
  const chips = page.getByTestId("target-list").getByRole("button");
  await expect(chips).toHaveCount(3);
  await chips.first().click({ button: "right" });
  await expect(chips).toHaveCount(2);
  await expect(page.getByTestId("info-view")).toContainText("2 selected");

  await chips.first().click();
  await expect(label).toHaveText("chest selection view");
  await expect(page.getByTestId("target")).toContainText(/chest #\d+/);

  await page.mouse.click(
    box.x + box.width * 0.9,
    box.y + box.height * 0.1
  );
  await expect(label).toHaveText("no selection view");
  await page.mouse.click(cx, cy);
  await expect(label).toHaveText("chest selection view");
});

test("robots craft from storage in range and hold the product", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await expect(page.getByTestId("entities")).toHaveText("3");
  await stockHub(page, [{ item: "iron_ore", count: 4 }]);
  await selectSingleStartingRobot(page);

  await page.getByRole("button", { name: "example: crafter" }).click();
  await page.getByTestId("script-run").click();
  await expect(page.getByTestId("script-state")).toHaveAttribute(
    "data-status",
    "running"
  );

  await clickAlice(page);
  await expect(page.getByTestId("robot-holding")).toHaveText("iron_plate", {
    timeout: 10_000,
  });
  await expect(page.getByTestId("robot-inventory")).toContainText("empty (0/0)");
});

test("keeps the information view docked and runs or stops a script", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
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

test("shows ctx.log and returned intents in the log section", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await selectSingleStartingRobot(page);

  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText(
    `export function main(ctx: RobotContext): Intent | null {
  ctx.memory.n = (ctx.memory.n ?? 0) + 1;
  ctx.log("line " + ctx.memory.n);
  return ctx.doWait(100);
}`
  );
  await page.getByTestId("script-run").click();

  const output = page.getByTestId("log-output");
  const keep = page.getByLabel("Keep only most recent");
  const intents = page.getByLabel("Log intent");
  await expect(keep).toBeChecked();
  await expect(intents).toBeChecked();
  await expect(output).toHaveValue(/\[\d+\.\d+s\] line \d+/);
  await expect(output).toHaveValue(/\[\d+\.\d+s\] Intent\(wait 100ms\)/);

  const lineCount = async (): Promise<number> =>
    ((await output.inputValue()).match(/line \d+/g) ?? []).length;

  // By default each main call replaces the previous call's log.
  await expect.poll(lineCount).toBe(1);

  await keep.uncheck();
  await expect.poll(lineCount).toBeGreaterThan(1);

  // Intent logging can be disabled independently; Clear empties the log.
  await intents.uncheck();
  await page.getByRole("button", { name: "Clear" }).click();
  await expect.poll(async () => (await output.inputValue()).includes("line ")).toBe(
    true
  );
  await expect.poll(async () => (await output.inputValue()).includes("Intent(")).toBe(
    false
  );

  // The old per-robot log displays are gone.
  await expect(page.getByTestId("robot-log")).toHaveCount(0);
  await expect(page.locator(".script-log")).toHaveCount(0);

  await page.getByTestId("script-run").click();
  await expect(page.getByTestId("script-state")).toHaveAttribute(
    "data-status",
    "stopped"
  );
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(output).toHaveValue("");
});

test("gives each robot its own editable script file", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await selectSingleStartingRobot(page);

  const editor = page.locator(".cm-content");
  await expect(page.getByTestId("script-file")).toHaveText("Alice.ts");
  await page.getByRole("button", { name: "example: crafter" }).click();
  await expect(editor).toContainText("ctx.doCraft");

  await clickAdam(page);
  await expect(page.getByTestId("world-panel")).toBeHidden();
  await expect(page.getByTestId("script-file")).toHaveText("Adam.ts");
  await expect(editor).toContainText("return null");
  await expect(editor).not.toContainText("ctx.doCraft");

  await clickAlice(page);
  await expect(page.getByTestId("script-file")).toHaveText("Alice.ts");
  await expect(editor).toContainText("ctx.doCraft");
});

test("inserts a tab character in the editor instead of moving focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await selectSingleStartingRobot(page);

  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("a");
  await page.keyboard.press("Tab");
  await page.keyboard.type("b");

  await expect(editor).toBeFocused();
  await expect(editor).toHaveCSS("tab-size", "2");
  const text = await editor.evaluate((element) => element.textContent ?? "");
  expect(text).toContain("a\tb");
});

test("formats the script from the editor header", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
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

test("formats the script with Alt+Shift+F while focused", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await selectSingleStartingRobot(page);

  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type(
    "export function main(ctx:RobotContext):Intent|null{return null}"
  );
  await page.keyboard.press("Alt+Shift+KeyF");

  await expect
    .poll(async () => await editor.evaluate((element) => element.textContent ?? ""))
    .toContain("ctx: RobotContext");
  await expect(editor).toBeFocused();
});

/** Moves the mouse over the first occurrence of text inside the editor. */
async function hoverEditorText(page: Page, needle: string): Promise<void> {
  const point = await page.evaluate((text) => {
    const root = document.querySelector(".cm-content");
    if (root === null) {
      return null;
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Array<{ node: Text; start: number }> = [];
    let combined = "";
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      nodes.push({ node, start: combined.length });
      combined += node.textContent ?? "";
    }
    const index = combined.indexOf(text);
    if (index < 0) {
      return null;
    }
    let current = nodes[0];
    for (const entry of nodes) {
      if (entry.start <= index) {
        current = entry;
      }
    }
    const range = document.createRange();
    const offset = index - current.start;
    range.setStart(current.node, offset);
    range.setEnd(current.node, offset + 1);
    const rect = range.getBoundingClientRect();
    return { x: rect.x + 2, y: rect.y + rect.height / 2 };
  }, needle);
  if (point === null) {
    throw new Error(`no editor text ${needle}`);
  }
  await page.mouse.move(Math.max(0, point.x - 40), point.y);
  await page.mouse.move(point.x, point.y, { steps: 4 });
}

test("shows TypeScript docs when hovering a ctx member", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await selectSingleStartingRobot(page);

  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type(
    "export function main(ctx: RobotContext): Intent | null {\n  ctx.scan;\n  return null;\n}"
  );

  // A completed lint check means the language worker is ready to answer.
  await expect(page.getByTestId("script-panel").getByText("clean")).toBeVisible({
    timeout: 15_000,
  });
  await hoverEditorText(page, "scan");

  const tooltip = page.locator(".cm-script-hover");
  await expect(tooltip).toBeVisible({ timeout: 10_000 });
  await expect(tooltip).toContainText("Every object of the given kind");
});

test("autocompletes ctx members after a dot", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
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
  await expect(tooltip).toContainText("doMoveTo");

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
  // Let a pending asynchronous completion query settle before accepting.
  await page.waitForTimeout(150);
  await page.keyboard.press("Tab");
  await expect(tooltip).toBeHidden();
  const text = await editor.evaluate((element) => element.textContent ?? "");
  expect(text).toContain(`ctx.${selectedLabel}`);
});

test("lists errored robots on the hub and centres the camera", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await expect
    .poll(async () => Number(await page.getByTestId("tick").textContent()), {
      timeout: 10_000,
    })
    .toBeGreaterThan(5);
  await page.getByRole("button", { name: "pause" }).click();
  await selectSingleStartingRobot(page);

  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText(
    "export function main(ctx: RobotContext): Intent | null {\n  ctx.error(\"Broken drive\");\n  return null;\n}"
  );
  await page.getByTestId("script-run").click();
  await expect(page.getByTestId("script-state")).toHaveAttribute(
    "data-status",
    "stopped"
  );
  await expect(page.getByTestId("script-panel")).toContainText("Broken drive");

  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByTestId("target")).toContainText("hub");
  const errors = page.getByTestId("error-robots");
  await expect(errors).toContainText("Alice");
  await expect(errors).toContainText("Broken drive");

  await panMap(page);
  const clip = { x: 400, y: 100, width: 400, height: 300 };
  await page.mouse.move(400, 100);
  await page.waitForTimeout(150);
  const before = await page.screenshot({ clip });
  await errors
    .getByRole("button", { name: "Center camera on Alice" })
    .click();
  await page.mouse.move(400, 100);
  await page.waitForTimeout(200);
  const after = await page.screenshot({ clip });
  expect(after.equals(before)).toBe(false);
});

test("marks a manual order as controlled until it finishes", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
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
  await clickAlice(page);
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

test("shows a transient target indicator on right-click", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await expect
    .poll(async () => Number(await page.getByTestId("tick").textContent()), {
      timeout: 10_000,
    })
    .toBeGreaterThan(5);
  await page.getByRole("button", { name: "pause" }).click();
  await selectSingleStartingRobot(page);

  const targetX = 750;
  const targetY = 250;
  const clip = { x: targetX - 32, y: targetY - 32, width: 64, height: 64 };
  await page.mouse.move(400, 300);
  await page.waitForTimeout(150);
  const before = await page.screenshot({ clip });

  await page.mouse.click(targetX, targetY, { button: "right" });
  await page.waitForTimeout(50);
  const during = await page.screenshot({ clip });
  expect(during.equals(before)).toBe(false);

  await page.waitForTimeout(1100);
  const after = await page.screenshot({ clip });
  expect(after.equals(before)).toBe(true);
});

test("right-click ore walks there and mines", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await selectSingleStartingRobot(page);

  const holding = page.getByTestId("robot-holding");
  await expect(holding).toHaveText("empty");
  await panMap(page);
  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  // The stable iron node sits 15 tiles right and 2 tiles up from the hub.
  // panMap moves the camera 300 screen pixels right, so aim with those offsets.
  await page.mouse.click(
    box.x + box.width / 2 + 146,
    box.y + box.height / 2 - 43,
    { button: "right" }
  );
  await expect(holding).not.toHaveText("empty", { timeout: 15_000 });
  await expect(page.getByTestId("script-state")).toHaveAttribute(
    "data-status",
    "stopped",
    { timeout: 15_000 }
  );
});

test("right-click storage opens the take interaction view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await stockHub(page, [{ item: "iron_plate", count: 2 }]);
  await selectSingleStartingRobot(page);

  const holding = page.getByTestId("robot-holding");
  await expect(holding).toHaveText("empty");

  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  const hubX = box.x + box.width / 2;
  const hubY = box.y + box.height / 2;
  await page.mouse.click(hubX, hubY, { button: "right" });

  const takeView = page.getByTestId("take-interaction");
  await expect(takeView).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("selection-view-label")).toHaveText(
    "take interaction view"
  );
  const table = takeView.getByRole("table");
  await expect(
    table.getByRole("columnheader", { name: "count" })
  ).toBeVisible();
  await expect(
    table.getByRole("columnheader", { name: "item" })
  ).toBeVisible();
  await expect(
    table.getByRole("columnheader", { name: "action" })
  ).toBeVisible();
  await expect(page.getByTestId("take-iron_plate")).toHaveText("Take");
  await page.getByTestId("take-iron_plate").click();

  await expect(holding).toHaveText("iron_plate", { timeout: 10_000 });
  await expect(takeView).toBeHidden({ timeout: 10_000 });
  await expect(page.getByTestId("selection-view-label")).toHaveText(
    "robot selection view"
  );

  // Carrying the plate, the next right-click unloads it.
  await page.mouse.click(hubX, hubY, { button: "right" });
  await expect(holding).toHaveText("empty", { timeout: 10_000 });
});

test("switches the split orientation and resizes the information view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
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
  await startNewGame(page);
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

test("starts with an empty hub and empty robots", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await expect(page.getByTestId("entities")).toHaveText("3");
  await selectStartingRobots(page);
  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByTestId("target")).toContainText("hub");
  await expect(page.getByTestId("target")).toContainText("contents");
  await expect(page.getByTestId("target")).toContainText("empty");

  // Selecting the robot clears the hub target and shows its empty hands.
  await clickAlice(page);
  await expect(page.getByTestId("target")).toBeHidden();
  await expect(page.getByTestId("robot-holding")).toHaveText("empty");
  await expect(page.getByTestId("robot-inventory")).toContainText("empty (0/0)");
});

test("places building plans from the no selection view", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await expect(page.getByTestId("entities")).toHaveText("3");
  await expect(page.getByTestId("selection-view-label")).toHaveText(
    "no selection view"
  );

  await expect(page.getByTestId("plan-furnace")).toBeVisible();
  await expect(page.getByTestId("plan-assembler")).toBeVisible();
  await expect(page.getByTestId("plan-workbench")).toBeVisible();
  await expect(page.getByTestId("plan-chest")).toBeVisible();

  await page.getByTestId("plan-assembler").click();
  await expect(page.getByTestId("plan-recipe")).toHaveValue("iron_gear");
  await page.getByTestId("plan-furnace").click();
  await expect(page.getByTestId("plan-recipe")).toBeHidden();
  await expect(page.getByTestId("plan-hint")).toContainText("furnace");

  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  await page.mouse.click(box.x + box.width / 2 + 160, box.y + box.height / 2);
  await expect(page.getByTestId("notice")).toContainText(
    "furnace plan placed",
    { timeout: 5000 }
  );
  await expect(page.getByTestId("selection-view-label")).toHaveText(
    "no selection view"
  );

  await page.getByTestId("cancel-plan").click();
  await expect(page.getByTestId("plan-options")).toBeHidden();
});

test("sets a workbench pattern from its selection view", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await startNewGame(page);
  await patchAutosave(page, { workbenchTiles: [{ x: 67, y: 64 }] });

  const box = await page.locator("canvas").first().boundingBox();
  if (box === null) {
    throw new Error("canvas has no bounding box");
  }
  await page.mouse.click(
    box.x + box.width / 2 + 96,
    box.y + box.height / 2
  );

  await expect(page.getByTestId("selection-view-label")).toHaveText(
    "workbench selection view"
  );
  const pattern = page.getByTestId("workbench-pattern");
  await expect(pattern).toHaveValue("");
  await pattern.selectOption("iron_gear");
  await expect(pattern).toHaveValue("iron_gear");
  await expect(page.getByTestId("workbench-required")).toContainText(
    "iron_ore ×2"
  );
  await expect(page.getByTestId("workbench-current")).toContainText("empty");
});

test("saves and loads the world through the autosave slot", async ({ page }) => {
  await page.goto("/");
  await startNewGame(page);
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

  // A page reload opens the menu with the saved world's summary.
  await page.reload();
  await expect(page.getByTestId("opening-menu")).toBeVisible();
  await expect(page.getByTestId("menu-world-time")).toHaveText(/\d+[hms]/);
  await expect(page.getByTestId("menu-saved-at")).not.toHaveText("unknown");
  expect(Number(await page.getByTestId("menu-tick").textContent())).toBe(saved);

  await page.getByTestId("load-game-menu").click();
  await expect(page.getByTestId("opening-menu")).toBeHidden();
  await expect
    .poll(async () => Number(await page.getByTestId("tick").textContent()), {
      timeout: 10_000,
    })
    .toBeGreaterThanOrEqual(saved);
  const menuLoaded = Number(await page.getByTestId("tick").textContent());
  expect(menuLoaded).toBeLessThan(saved + 40);
});

test("shows missions and settings", async ({ page }) => {
  await page.goto("/");
  await startNewGame(page);
  await expect(
    page.getByTestId("info-view").getByTestId("missions")
  ).toContainText("Build a furnace");
  await page.getByTestId("missions").getByRole("button", { name: "hint" }).click();
  await expect(page.getByTestId("missions")).toContainText("ctx.doBuild");

  await page.getByRole("button", { name: "settings" }).click();
  const dialog = page.getByRole("dialog", { name: "settings" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("colorblind-safe robot palette").check();
  await dialog.getByRole("button", { name: "close" }).click();
  await expect(dialog).toBeHidden();
});

test("box select fills the inspector and right-click moves the selection", async ({
  page,
}) => {
  await page.goto("/");
  await startNewGame(page);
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

