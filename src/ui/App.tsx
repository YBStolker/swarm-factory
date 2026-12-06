import { useEffect, useRef, useState } from "react";
import { createClient, type Client, type Stats } from "../client";
import { createLangClient, type LangClient } from "../lang/client";
import { ScriptPanel } from "./ScriptPanel";
import {
  BUILD_KINDS,
  ITEM_INDEX,
  ITEM_KINDS,
  RECIPES,
  RECIPES_BY_ID,
  STRUCTURE_DEFS_BY_KIND,
  buildCost,
  canAfford,
  itemCount,
  type BuildKind,
  type ItemKind,
  type RecipeId,
} from "../content";
import type { ScriptRobotState, StructureState } from "../sim/protocol";
import {
  PHASE_APPROACH,
  PHASE_FAILED,
  PHASE_WORK,
  STATE_MOVING,
  STATE_WORKING,
  actionLabel,
  reasonLabel,
  type Speed,
} from "../sim/protocol";
import type { RobotView, SceneTool } from "../render/scene";

const SPEEDS: readonly Speed[] = [0, 1, 2, 4];
const ASSEMBLER_RECIPES = RECIPES.filter(
  (recipe) => recipe.station === "assembler"
);
const EMPTY_STATS: Stats = {
  tick: 0,
  time: 0,
  speed: 1,
  fps: 0,
  entities: 0,
  hash: 0,
  selection: [],
  world: null,
  target: null,
  scripts: {},
  deploy: null,
};

/** Composes the HUD, canvas host, inspector, target panel, and editor. */
export function App() {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const clientRef = useRef<Client | null>(null);

  const [speed, setSpeed] = useState<Speed>(1);
  const [stats, setStats] = useState<Stats>(EMPTY_STATS);
  const [client, setClient] = useState<Client | null>(null);
  const [lang, setLang] = useState<LangClient | null>(null);
  const [programOpen, setProgramOpen] = useState(false);
  const [tool, setTool] = useState<SceneTool>("select");
  const [buildKind, setBuildKind] = useState<BuildKind>("drill");
  const [buildRecipe, setBuildRecipe] = useState<RecipeId>("iron_gear");
  const [rotation, setRotation] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    const minimap = minimapRef.current;
    const host = hostRef.current;
    if (canvas === null || minimap === null || host === null) {
      return;
    }

    let alive = true;
    let client: Client | null = null;
    const langClient = createLangClient();

    void createClient(
      canvas,
      minimap,
      host,
      setStats,
      (nextTool): void => setTool(nextTool)
    ).then((created) => {
      if (!alive) {
        created.destroy();
        return;
      }
      client = created;
      clientRef.current = created;
      setClient(created);
      setLang(langClient);
      created.setSpeed(1);
    });

    return () => {
      alive = false;
      client?.destroy();
      clientRef.current = null;
      langClient.destroy();
    };
  }, []);

  const changeSpeed = (next: Speed): void => {
    setSpeed(next);
    clientRef.current?.setSpeed(next);
  };

  const chooseTool = (next: SceneTool): void => {
    setTool(next);
    clientRef.current?.setTool(next);
  };

  const applyBuild = (
    kind: BuildKind,
    recipe: RecipeId,
    nextRotation: number
  ): void => {
    clientRef.current?.setTool("build", {
      kind,
      recipe: kind === "assembler" ? recipe : null,
      rotation: nextRotation,
    });
  };

  const chooseBuild = (kind: BuildKind): void => {
    setBuildKind(kind);
    setTool("build");
    applyBuild(kind, buildRecipe, rotation);
  };

  const rotateBuild = (): void => {
    if (tool !== "build") {
      return;
    }
    const next = clientRef.current?.rotateBuild() ?? rotation;
    setRotation(next);
  };

  const changeBuildRecipe = (recipe: RecipeId): void => {
    setBuildRecipe(recipe);
    if (tool === "build" && buildKind === "assembler") {
      applyBuild(buildKind, recipe, rotation);
    }
  };

  const selection = stats.selection;
  const selectedIds = selection.map((robot) => robot.id);
  const allWorking =
    selection.length > 0 && selection.every((robot) => robot.working);
  const allWandering =
    selection.length > 0 && selection.every((robot) => robot.wandering);
  const world = stats.world;
  const inventory = world?.inventory ?? [];
  const notice =
    world !== null &&
    world.notice !== "" &&
    stats.tick - world.noticeTick < 80
      ? world.notice
      : null;

  return (
    <div className="app">
      <div className="stage" ref={hostRef}>
        <canvas ref={canvasRef} />
      </div>

      <div className="left-stack">
        <header className="hud">
          <h1>
            swarm factory <span>M4 language &amp; editor</span>
          </h1>

          <div className="speeds" role="group" aria-label="simulation speed">
            {SPEEDS.map((value) => (
              <button
                key={value}
                type="button"
                className={value === speed ? "on" : ""}
                onClick={() => changeSpeed(value)}
              >
                {value === 0 ? "pause" : `${value}×`}
              </button>
            ))}
          </div>

          <dl>
            <dt>tick</dt>
            <dd data-testid="tick">{stats.tick}</dd>
            <dt>time</dt>
            <dd data-testid="time">{(stats.time / 1000).toFixed(1)}s</dd>
            <dt>fps</dt>
            <dd data-testid="fps">{stats.fps}</dd>
            <dt>robots</dt>
            <dd data-testid="entities">{stats.entities}</dd>
            <dt>selected</dt>
            <dd data-testid="selection-count">{selection.length}</dd>
            <dt>hash</dt>
            <dd data-testid="hash">
              {stats.hash.toString(16).padStart(8, "0")}
            </dd>
          </dl>

          <div className="tools" role="group" aria-label="tools">
            <button
              type="button"
              className={tool === "select" ? "on" : ""}
              onClick={() => chooseTool("select")}
            >
              select
            </button>
            <button
              type="button"
              className={tool === "mine" ? "on" : ""}
              onClick={() => chooseTool("mine")}
            >
              mine
            </button>
            <button
              type="button"
              className={tool === "take" ? "on" : ""}
              onClick={() => chooseTool("take")}
            >
              take
            </button>
            <button
              type="button"
              className={tool === "put" ? "on" : ""}
              onClick={() => chooseTool("put")}
            >
              put
            </button>
            <button
              type="button"
              className={tool === "deconstruct" ? "on" : ""}
              onClick={() => chooseTool("deconstruct")}
            >
              deconstruct
            </button>
            <button
              type="button"
              data-testid="script-open"
              className={programOpen ? "on" : ""}
              onClick={() => setProgramOpen(true)}
            >
              program
            </button>
          </div>

          <div className="builds" role="group" aria-label="build">
            {BUILD_KINDS.map((kind) => (
              <button
                key={kind}
                type="button"
                data-testid={`build-${kind}`}
                className={tool === "build" && buildKind === kind ? "on" : ""}
                onClick={() => chooseBuild(kind)}
              >
                {kind} <small>{formatCost(buildCost(kind))}</small>
              </button>
            ))}
          </div>

          {tool === "build" && (
            <div className="build-options">
              {buildKind === "assembler" && (
                <label>
                  recipe{" "}
                  <select
                    value={buildRecipe}
                    onChange={(event) =>
                      changeBuildRecipe(event.target.value as RecipeId)
                    }
                  >
                    {ASSEMBLER_RECIPES.map((recipe) => (
                      <option key={recipe.id} value={recipe.id}>
                        {recipe.id}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button type="button" onClick={rotateBuild}>
                rotate ({rotation})
              </button>
              <button type="button" onClick={() => chooseTool("select")}>
                cancel
              </button>
            </div>
          )}

          <p className="hint">
            select with left click · right-drag pan · right-click move · wheel
            zoom · R rotate ghost · program opens the script editor
          </p>
        </header>

        <section className="panel inventory" data-testid="inventory">
          <h2>inventory</h2>
          <div className="item-grid">
            {ITEM_KINDS.map((item) => (
              <div key={item} className="item-row">
                <span>{item}</span>
                <b data-testid={`item-${item}`}>{itemCount(inventory, item)}</b>
              </div>
            ))}
          </div>
        </section>

        <details className="panel recipes" open>
          <summary>recipes</summary>
          <div className="recipe-list">
            {RECIPES.map((recipe) => {
              const affordable = canAfford(inventory, recipe.inputs);
              return (
                <div key={recipe.id} className="recipe-row">
                  <div>
                    <b>
                      {recipe.output} ×{recipe.outputCount}
                    </b>
                    <small>
                      {formatCost(recipe.inputs)} · {recipe.station}
                    </small>
                  </div>
                  <button
                    type="button"
                    data-testid={`craft-${recipe.id}`}
                    disabled={!affordable}
                    onClick={() => clientRef.current?.craft(recipe.id)}
                  >
                    craft
                  </button>
                </div>
              );
            })}
          </div>
        </details>
      </div>

      <aside className="inspector" data-testid="inspector">
        <h2>inspector</h2>
        {selection.length === 0 ? (
          <p className="muted">Nothing selected.</p>
        ) : selection.length === 1 ? (
          <RobotDetails
            robot={selection[0]}
            script={stats.scripts[selection[0].id]}
            onRename={(name) => clientRef.current?.rename(selection[0].id, name)}
          />
        ) : (
          <MultiSelection selection={selection} />
        )}

        {selection.length > 0 && (
          <div className="actions">
            <button
              type="button"
              onClick={() =>
                clientRef.current?.setWork(selectedIds, !allWorking)
              }
            >
              {allWorking ? "Resume work" : "Pin as working"}
            </button>
            <button
              type="button"
              onClick={() =>
                clientRef.current?.setWander(selectedIds, !allWandering)
              }
            >
              {allWandering ? "Stop wandering" : "Resume wandering"}
            </button>
            <button
              type="button"
              onClick={() => clientRef.current?.cancelOrders(selectedIds)}
            >
              Cancel order
            </button>
          </div>
        )}

        {stats.target !== null && (
          <TargetDetails
            target={stats.target}
            inventory={inventory}
            hasSelection={selection.length > 0}
            onCollect={() =>
              clientRef.current?.collect(
                stats.target?.x ?? 0,
                stats.target?.y ?? 0
              )
            }
            onDeconstruct={() =>
              clientRef.current?.deconstruct(
                stats.target?.x ?? 0,
                stats.target?.y ?? 0
              )
            }
            onOrder={(order) =>
              clientRef.current?.order(
                order,
                stats.target?.x ?? 0,
                stats.target?.y ?? 0
              )
            }
            onDeposit={(item) =>
              clientRef.current?.deposit(
                stats.target?.x ?? 0,
                stats.target?.y ?? 0,
                item,
                10
              )
            }
          />
        )}
      </aside>

      <div className="minimap">
        <canvas ref={minimapRef} aria-label="minimap" />
      </div>

      <ScriptPanel
        open={programOpen}
        client={client}
        lang={lang}
        selectedIds={selectedIds}
        scripts={stats.scripts}
        deploy={stats.deploy}
        onClose={() => setProgramOpen(false)}
      />

      {notice !== null && (
        <div className="notice" data-testid="notice">
          {notice}
        </div>
      )}
    </div>
  );
}

/** Renders one robot's executor, cargo, and script status. */
function RobotDetails({
  robot,
  script,
  onRename,
}: {
  robot: RobotView;
  script?: ScriptRobotState;
  onRename(name: string): void;
}) {
  const cargo = ITEM_KINDS.map((item) => ({
    item,
    count: robot.cargo[ITEM_INDEX[item]] ?? 0,
  })).filter((entry) => entry.count > 0);

  return (
    <>
      <dl className="details">
        <dt>id</dt>
        <dd>{robot.id}</dd>
        <dt>name</dt>
        <dd>
          <input
            key={robot.id}
            className="name-input"
            defaultValue={script?.name ?? `robot ${robot.id}`}
            aria-label="robot name"
            onBlur={(event) => onRename(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
            }}
          />
        </dd>
        <dt>state</dt>
        <dd>{stateName(robot)}</dd>
        <dt>pos</dt>
        <dd>
          {robot.x.toFixed(1)}, {robot.y.toFixed(1)}
        </dd>
        <dt>speed</dt>
        <dd>{robot.speed.toFixed(1)} tiles/s</dd>
        <dt>goal</dt>
        <dd>
          {robot.goalX}, {robot.goalY}
        </dd>
        <dt>path</dt>
        <dd>
          {robot.pathIndex}/{robot.pathLength}
        </dd>
        <dt>loop</dt>
        <dd>{robot.wandering ? "wandering" : "manual"}</dd>
        <dt>pinned</dt>
        <dd>{robot.pinned ? "yes" : "no"}</dd>
        <dt>action</dt>
        <dd>
          {actionName(robot)}
          {robot.actionPhase === PHASE_WORK
            ? ` ${Math.round(robot.actionProgress * 100)}%`
            : ""}
        </dd>
        <dt>cargo</dt>
        <dd>
          {cargo.length === 0
            ? "empty"
            : cargo.map((entry) => `${entry.item} ×${entry.count}`).join(", ")}
        </dd>
        {script !== undefined && (
          <>
            <dt>program</dt>
            <dd data-testid="robot-program">{script.program ?? "—"}</dd>
            <dt>script</dt>
            <dd>{script.status}</dd>
          </>
        )}
      </dl>
      {robot.actionPhase === PHASE_FAILED && (
        <p className="error">{reasonLabel(robot.actionReason)}</p>
      )}
      {script?.error !== undefined && script.error !== null && (
        <p className="error">
          {script.error.line}:{script.error.column} {script.error.message}
        </p>
      )}
      {script !== undefined && script.logs.length > 0 && (
        <div className="robot-log" data-testid="robot-log">
          {script.logs.slice(-4).map((line, index) => (
            <div key={`${line}-${index}`}>{line}</div>
          ))}
        </div>
      )}
      {script !== undefined && (
        <pre className="memory" data-testid="robot-memory">
          {JSON.stringify(script.memory, null, 2)}
        </pre>
      )}
    </>
  );
}

/** Renders aggregate state for a multi-robot selection. */
function MultiSelection({ selection }: { selection: RobotView[] }) {
  let moving = 0;
  let working = 0;
  for (const robot of selection) {
    if (robot.state === STATE_WORKING || robot.working) {
      working += 1;
    } else if (robot.state === STATE_MOVING) {
      moving += 1;
    }
  }

  const ids = selection.map((robot) => robot.id);
  const shown =
    ids.length > 12 ? `${ids.slice(0, 12).join(", ")}, …` : ids.join(", ");

  return (
    <div className="multi">
      <p>{selection.length} robots selected</p>
      <dl className="details">
        <dt>moving</dt>
        <dd>{moving}</dd>
        <dt>working</dt>
        <dd>{working}</dd>
        <dt>idle</dt>
        <dd>{selection.length - moving - working}</dd>
        <dt>ids</dt>
        <dd>{shown}</dd>
      </dl>
    </div>
  );
}

interface TargetDetailsProps {
  target: NonNullable<Stats["target"]>;
  inventory: readonly number[];
  hasSelection: boolean;
  onCollect(): void;
  onDeconstruct(): void;
  onOrder(order: "mine" | "take" | "put"): void;
  onDeposit(item: ItemKind): void;
}

/** Renders the selected tile's structure, drop, or resource. */
function TargetDetails({
  target,
  inventory,
  hasSelection,
  onCollect,
  onDeconstruct,
  onOrder,
  onDeposit,
}: TargetDetailsProps) {
  const { structure, resource, ground } = target;

  return (
    <section className="target" data-testid="target">
      <h2>target</h2>
      <p className="muted">
        tile {target.x}, {target.y}
      </p>

      {resource !== null && (
        <>
          <dl className="details">
            <dt>resource</dt>
            <dd>{resource.kind}</dd>
            <dt>amount</dt>
            <dd>{resource.amount}</dd>
          </dl>
          <div className="actions">
            <button
              type="button"
              disabled={!hasSelection}
              onClick={() => onOrder("mine")}
            >
              Mine with selected
            </button>
          </div>
        </>
      )}

      {ground !== null && (
        <>
          <dl className="details">
            <dt>drop</dt>
            <dd>{formatItems(ground.items)}</dd>
          </dl>
          <div className="actions">
            <button type="button" onClick={onCollect}>
              Collect drop
            </button>
          </div>
        </>
      )}

      {structure !== null && (
        <StructureDetails
          structure={structure}
          inventory={inventory}
          hasSelection={hasSelection}
          onCollect={onCollect}
          onDeconstruct={onDeconstruct}
          onOrder={onOrder}
          onDeposit={onDeposit}
        />
      )}
    </section>
  );
}

interface StructureDetailsProps {
  structure: StructureState;
  inventory: readonly number[];
  hasSelection: boolean;
  onCollect(): void;
  onDeconstruct(): void;
  onOrder(order: "take" | "put"): void;
  onDeposit(item: ItemKind): void;
}

/** Renders structure buffers, fuel, recipe, and player actions. */
function StructureDetails({
  structure,
  inventory,
  hasSelection,
  onCollect,
  onDeconstruct,
  onOrder,
  onDeposit,
}: StructureDetailsProps) {
  const def = STRUCTURE_DEFS_BY_KIND[structure.kind];
  const relevant = depositItems(structure);
  const input = formatItems(structure.input);
  const output = formatItems(structure.output);

  return (
    <>
      <dl className="details">
        <dt>structure</dt>
        <dd>
          {structure.kind} #{structure.id}
        </dd>
        <dt>fuel</dt>
        <dd>{structure.fuel}</dd>
        <dt>progress</dt>
        <dd>{Math.round(structure.progress * 100)}%</dd>
        <dt>recipe</dt>
        <dd>{structure.recipe ?? "—"}</dd>
        <dt>input</dt>
        <dd>{input}</dd>
        <dt>output</dt>
        <dd>{output}</dd>
        <dt>capacity</dt>
        <dd>
          {def.inputCap > 0 ? `${def.inputCap} in` : ""}
          {def.outputCap > 0 ? ` / ${def.outputCap} out` : ""}
          {def.capacity > 0 ? ` / ${def.capacity} storage` : ""}
        </dd>
      </dl>

      <div className="actions">
        <button type="button" onClick={onCollect}>
          Collect output
        </button>
        {hasSelection && (
          <>
            <button type="button" onClick={() => onOrder("take")}>
              Take with selected
            </button>
            <button type="button" onClick={() => onOrder("put")}>
              Put with selected
            </button>
          </>
        )}
        <button type="button" onClick={onDeconstruct}>
          Deconstruct
        </button>
      </div>

      {relevant.length > 0 && (
        <div className="deposit">
          <h3>deposit from inventory</h3>
          {relevant.map((item) => {
            const count = itemCount(inventory, item);
            return (
              <button
                key={item}
                type="button"
                disabled={count <= 0}
                onClick={() => onDeposit(item)}
              >
                {item} ×{Math.min(10, count)}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

/** Lists the items a structure accepts from player inventory. */
function depositItems(structure: StructureState): ItemKind[] {
  if (structure.kind === "drill") {
    return ["coal"];
  }
  if (structure.kind === "furnace") {
    return ["iron_ore", "copper_ore", "coal"];
  }
  if (structure.kind === "assembler") {
    const recipe =
      structure.recipe === null ? null : RECIPES_BY_ID[structure.recipe];
    if (recipe === null) {
      return [];
    }
    return ITEM_KINDS.filter((item) => (recipe.inputs[item] ?? 0) > 0);
  }
  return [...ITEM_KINDS];
}

/** Formats an inventory array as readable item counts. */
function formatItems(items: readonly number[]): string {
  const parts: string[] = [];
  for (const item of ITEM_KINDS) {
    const count = items[ITEM_INDEX[item]] ?? 0;
    if (count > 0) {
      parts.push(`${item} ×${count}`);
    }
  }
  return parts.length === 0 ? "empty" : parts.join(", ");
}

/** Formats a cost record as a readable list. */
function formatCost(cost: Readonly<Partial<Record<ItemKind, number>>>): string {
  return ITEM_KINDS.filter((item) => (cost[item] ?? 0) > 0)
    .map((item) => `${cost[item]} ${item}`)
    .join(" + ");
}

/** Names a robot's current action, including failure. */
function actionName(robot: RobotView): string {
  if (robot.actionPhase === PHASE_FAILED) {
    return "failed";
  }
  if (robot.actionPhase === PHASE_APPROACH) {
    return "approaching";
  }
  return actionLabel(robot.action);
}

/** Names a robot's movement or script state. */
function stateName(robot: RobotView): string {
  if (robot.actionPhase === PHASE_FAILED) {
    return "failed";
  }
  if (robot.actionPhase === PHASE_APPROACH) {
    return "approaching";
  }
  if (robot.working || robot.state === STATE_WORKING) {
    return "working";
  }
  if (robot.state === STATE_MOVING) {
    return "moving";
  }
  return "idle";
}
