import "pixi.js/unsafe-eval";
import {
  Application,
  CanvasSource,
  Container,
  Graphics,
  Sprite,
  Texture,
} from "pixi.js";
import {
  ITEM_INDEX,
  ITEM_KINDS,
  HUB_SCAN_RADIUS,
  RECIPES_BY_ID,
  SCAN_RADIUS,
  STRUCTURE_DEFS_BY_KIND,
  buildCost,
  inventoryCount,
  type BuildKind,
  type Inventory,
  type ItemKind,
  type RecipeId,
  type ResourceKind,
  type StructureKind,
} from "../content";
import type {
  ChunkMessage,
  ResourceState,
  SnapshotMessage,
  StructureState,
  TerrainMessage,
  WorldStateMessage,
} from "../sim/protocol";
import {
  KIND_ROBOT,
  R_ACTION,
  R_ACTION_ITEM,
  R_ACTION_PHASE,
  R_ACTION_PROGRESS,
  R_ACTION_REASON,
  R_ACTION_X,
  R_ACTION_Y,
  R_CAPACITY,
  R_CARGO,
  R_GOAL_X,
  R_HOLDING,
  R_GOAL_Y,
  R_ID,
  R_KIND,
  R_PATH_INDEX,
  R_PATH_LENGTH,
  R_SPEED,
  R_STATE,
  R_WORKING,
  R_X,
  R_Y,
  ROBOT_STRIDE,
  STATE_MOVING,
  STATE_WORKING,
  TICK_MS,
} from "../sim/protocol";
import {
  COAL,
  COPPER,
  IRON,
  MAP_H,
  MAP_W,
  ROCK,
  STONE,
} from "../sim/terrain";
import {
  HEX_RENDER_ORIGIN_X,
  HEX_RENDER_ORIGIN_Y,
  hexCenter,
  hexCornerOffsets,
  hexTileAt,
} from "../sim/hex";
import { ROBOT_RADIUS as ROBOT_COLLISION_RADIUS } from "../sim/entities";
import { Camera } from "./camera";
import { alphaFor, lerp, unitDirection } from "./interpolate";

export const TILE = 32;
export const HEX_ORIGIN_X = HEX_RENDER_ORIGIN_X * TILE;
export const HEX_ORIGIN_Y = HEX_RENDER_ORIGIN_Y * TILE;
const MAP_PX_W = MAP_W * TILE;
const MAP_PX_H = MAP_H * TILE;
const RESOURCE_CORNER_RADIUS = TILE * 0.5;
const BUILDING_CORNER_RADIUS = TILE * 0.15;

const GRID_ALPHA = 0.05;
const ROBOT_RADIUS = ROBOT_COLLISION_RADIUS * TILE;
const PICK_RADIUS = 0.5;
const DRAG_THRESHOLD = 5;
const TERRAIN_SCALE = 0.5;
const COMMAND_INDICATOR_COLOR = 0x4ade80;
const COMMAND_INDICATOR_MS = 1000;
const COMMAND_INDICATOR_FADE_MS = 300;
const COMMAND_INDICATOR_HALF = TILE * 0.45;
const COMMAND_INDICATOR_COS = Math.cos(Math.PI / 8);
const COMMAND_INDICATOR_SIN = Math.sin(Math.PI / 8);

/** Converts a logical square tile into render-space pixels. */
function hexPixelX(col: number): number {
  return HEX_ORIGIN_X + hexCenter(col, 0).x * TILE;
}

/** Converts a logical square tile into render-space pixels. */
function hexPixelY(col: number, row: number): number {
  return HEX_ORIGIN_Y + hexCenter(col, row).y * TILE;
}

/** Draws the rotated green square shown at a right-click command target. */
function drawCommandIndicator(
  graphic: Graphics,
  centerX: number,
  centerY: number,
  alpha: number
): void {
  const corners = [
    [-COMMAND_INDICATOR_HALF, -COMMAND_INDICATOR_HALF],
    [COMMAND_INDICATOR_HALF, -COMMAND_INDICATOR_HALF],
    [COMMAND_INDICATOR_HALF, COMMAND_INDICATOR_HALF],
    [-COMMAND_INDICATOR_HALF, COMMAND_INDICATOR_HALF],
  ] as const;
  for (let index = 0; index < corners.length; index += 1) {
    const [x, y] = corners[index];
    const px =
      centerX + x * COMMAND_INDICATOR_COS - y * COMMAND_INDICATOR_SIN;
    const py =
      centerY + x * COMMAND_INDICATOR_SIN + y * COMMAND_INDICATOR_COS;
    if (index === 0) {
      graphic.moveTo(px, py);
    } else {
      graphic.lineTo(px, py);
    }
  }
  graphic.closePath();
  graphic.stroke({ width: 2, color: COMMAND_INDICATOR_COLOR, alpha });
}

/** Adds one square tile to a Pixi graphics path. */
function addHexPath(
  graphic: Graphics,
  centerX: number,
  centerY: number,
  radius: number
): void {
  const corners = hexCornerOffsets(radius);
  graphic.moveTo(centerX + corners[0].x, centerY + corners[0].y);
  for (let index = 1; index < corners.length; index += 1) {
    graphic.lineTo(centerX + corners[index].x, centerY + corners[index].y);
  }
  graphic.closePath();
}

interface PathPoint {
  x: number;
  y: number;
}

interface BoundarySegment {
  start: PathPoint;
  end: PathPoint;
}

/** Stable key for a boundary vertex. */
function pointKey(point: PathPoint): string {
  return `${point.x.toFixed(3)},${point.y.toFixed(3)}`;
}

/** Removes collinear vertices so only real corners remain. */
function simplifyLoop(points: readonly PathPoint[]): PathPoint[] {
  let result = points.slice();
  let changed = true;
  while (changed && result.length > 3) {
    changed = false;
    const next: PathPoint[] = [];
    for (let index = 0; index < result.length; index += 1) {
      const previous = result[(index + result.length - 1) % result.length];
      const current = result[index];
      const following = result[(index + 1) % result.length];
      const inX = current.x - previous.x;
      const inY = current.y - previous.y;
      const outX = following.x - current.x;
      const outY = following.y - current.y;
      const cross = inX * outY - inY * outX;
      const dot = inX * outX + inY * outY;
      if (Math.abs(cross) <= 1e-6 && dot > 0) {
        changed = true;
        continue;
      }
      next.push(current);
    }
    result = next;
  }
  return result;
}

/** Adds one closed loop with every corner rounded by a true arc. */
function addRoundedLoopPath(
  graphic: Graphics,
  points: readonly PathPoint[],
  radius: number
): void {
  if (points.length < 3) {
    return;
  }
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const previous = points[(index + points.length - 1) % points.length];
    const following = points[(index + 1) % points.length];
    const inX = current.x - previous.x;
    const inY = current.y - previous.y;
    const outX = following.x - current.x;
    const outY = following.y - current.y;
    const inLength = Math.hypot(inX, inY);
    const outLength = Math.hypot(outX, outY);
    if (inLength === 0 || outLength === 0) {
      continue;
    }
    // Two corners cannot consume more than half of the edge between them.
    const cornerRadius = Math.max(
      0,
      Math.min(radius, inLength / 2, outLength / 2)
    );
    const startX = current.x - (inX / inLength) * cornerRadius;
    const startY = current.y - (inY / inLength) * cornerRadius;
    if (index === 0) {
      graphic.moveTo(startX, startY);
    } else {
      graphic.lineTo(startX, startY);
    }
    graphic.arcTo(current.x, current.y, following.x, following.y, cornerRadius);
  }
  graphic.closePath();
}

/**
 * Adds the shared outline of a tile group with rounded convex and concave
 * corners. Corners are rounded against the union boundary, so internal edges
 * do not appear.
 */
function addRoundedTilesPath(
  graphic: Graphics,
  tiles: ReadonlyArray<{ x: number; y: number }>,
  halfSize: number,
  radius: number
): void {
  if (tiles.length === 0) {
    return;
  }
  const inside = new Set<string>();
  for (const tile of tiles) {
    inside.add(`${tile.x},${tile.y}`);
  }

  const segments: BoundarySegment[] = [];
  for (const tile of tiles) {
    const centerX = hexPixelX(tile.x);
    const centerY = hexPixelY(tile.x, tile.y);
    const left = centerX - halfSize;
    const right = centerX + halfSize;
    const top = centerY - halfSize;
    const bottom = centerY + halfSize;
    if (!inside.has(`${tile.x},${tile.y - 1}`)) {
      segments.push({
        start: { x: left, y: top },
        end: { x: right, y: top },
      });
    }
    if (!inside.has(`${tile.x + 1},${tile.y}`)) {
      segments.push({
        start: { x: right, y: top },
        end: { x: right, y: bottom },
      });
    }
    if (!inside.has(`${tile.x},${tile.y + 1}`)) {
      segments.push({
        start: { x: right, y: bottom },
        end: { x: left, y: bottom },
      });
    }
    if (!inside.has(`${tile.x - 1},${tile.y}`)) {
      segments.push({
        start: { x: left, y: bottom },
        end: { x: left, y: top },
      });
    }
  }

  const outgoing = new Map<string, BoundarySegment[]>();
  for (const segment of segments) {
    const key = pointKey(segment.start);
    const bucket = outgoing.get(key);
    if (bucket === undefined) {
      outgoing.set(key, [segment]);
    } else {
      bucket.push(segment);
    }
  }

  const unused = new Set(segments);
  while (unused.size > 0) {
    const first = unused.values().next().value;
    if (first === undefined) {
      break;
    }
    unused.delete(first);
    const loop: PathPoint[] = [first.start, first.end];
    let current = first.end;
    while (pointKey(current) !== pointKey(first.start)) {
      const candidates = (outgoing.get(pointKey(current)) ?? []).filter(
        (segment) => unused.has(segment)
      );
      if (candidates.length === 0) {
        break;
      }
      let next = candidates[0];
      if (candidates.length > 1) {
        const previous = loop[loop.length - 2];
        const inX = current.x - previous.x;
        const inY = current.y - previous.y;
        let bestTurn = Number.NEGATIVE_INFINITY;
        for (const candidate of candidates) {
          const outX = candidate.end.x - current.x;
          const outY = candidate.end.y - current.y;
          const turn = inX * outY - inY * outX;
          if (turn > bestTurn) {
            bestTurn = turn;
            next = candidate;
          }
        }
      }
      unused.delete(next);
      loop.push(next.end);
      current = next.end;
    }
    if (pointKey(loop[loop.length - 1]) === pointKey(loop[0])) {
      loop.pop();
    }
    addRoundedLoopPath(graphic, simplifyLoop(loop), radius);
  }
}

const COLORS = {
  grass: [22, 30, 26] as const,
  iron: [70, 92, 122] as const,
  copper: [176, 98, 52] as const,
  coal: [48, 54, 62] as const,
  rock: [58, 66, 78] as const,
  idle: 0x718096,
  moving: 0x4da3ff,
  working: 0xf0a43a,
  selected: 0xf5f9ff,
  hover: 0x9bd7ff,
  marquee: 0x6fb8ff,
};

const ROBOT_COLORS = {
  idle: COLORS.idle,
  moving: COLORS.moving,
  working: COLORS.working,
  selected: COLORS.selected,
  hover: COLORS.hover,
  marquee: COLORS.marquee,
} as const;

const COLORBLIND_ROBOT_COLORS = {
  idle: 0x9aa7b8,
  moving: 0x56b4e9,
  working: 0xe69f00,
  selected: 0xffffff,
  hover: 0x56b4e9,
  marquee: 0x56b4e9,
} as const;

const STRUCTURE_COLORS: Readonly<Record<StructureKind, number>> = {
  hub: 0x38bdf8,
  furnace: 0xf59e0b,
  assembler: 0xa78bfa,
  workbench: 0x34d399,
  chest: 0xb08968,
};

/** Ore colors matching the baked terrain palette. */
const RESOURCE_COLORS: Readonly<Record<ResourceKind, number>> = {
  iron_vein: 0x465c7a,
  copper_vein: 0xb06234,
  coal_vein: 0x30363e,
  stone_vein: 0x8b929c,
};

/** Tint of the small held-item pip shown beside each robot. */
const HELD_ITEM_COLORS: Readonly<Record<ItemKind, number>> = {
  iron_ore: 0x465c7a,
  copper_ore: 0xc2703d,
  coal: 0x64748b,
  stone: 0x9aa3ad,
  iron_plate: 0xdbe4ee,
  copper_plate: 0xe08b52,
  iron_gear: 0x94a3b8,
  copper_wire: 0xf59e0b,
  circuit: 0x4ade80,
};

export type SceneTool = "select" | "build";

export interface BuildSpec {
  kind: BuildKind;
  recipe: RecipeId | null;
  rotation: number;
}

export interface WorldTarget {
  x: number;
  y: number;
}

export interface RobotView {
  id: number;
  x: number;
  y: number;
  state: number;
  speed: number;
  pathIndex: number;
  pathLength: number;
  goalX: number;
  goalY: number;
  working: boolean;
  action: number;
  actionPhase: number;
  actionProgress: number;
  actionX: number;
  actionY: number;
  actionReason: number;
  actionItem: number;
  holding: ItemKind | null;
  capacity: number;
  cargo: Inventory;
}

export interface Viewport {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SceneEvents {
  onSelection(ids: readonly number[]): void;
  onContextOrder(x: number, y: number, tileX: number, tileY: number): void;
  onTargets(targets: readonly WorldTarget[]): void;
  onPlace(
    kind: BuildKind,
    x: number,
    y: number,
    rotation: number,
    recipe: RecipeId | null
  ): void;
  onCancelBuild(): void;
}

export interface Scene {
  setTerrain(message: TerrainMessage): void;
  setWorldState(message: WorldStateMessage): void;
  pushSnapshot(message: SnapshotMessage): void;
  setTool(tool: SceneTool, build?: BuildSpec | null): void;
  rotateBuild(): number;
  setColorblind(enabled: boolean): void;
  render(now: number): void;
  getRobotViews(ids: readonly number[]): RobotView[];
  getAllRobotViews(): RobotView[];
  getViewport(): Viewport;
  /** Centres the camera on one square tile. */
  centerOnTile(x: number, y: number): void;
  /** Selects one robot and centres the camera on it. */
  focusRobot(id: number): void;
  /** Selects one structure or ore vein and centres the camera on it. */
  focusTarget(kind: "structure" | "resource", x: number, y: number): void;
  /** Removes one robot from the current selection. */
  deselectRobot(id: number): void;
  /** Removes one structure or ore vein from the current selection. */
  deselectTarget(kind: "structure" | "resource", x: number, y: number): void;
  readonly selection: readonly number[];
  readonly tick: number;
  readonly time: number;
  readonly count: number;
  readonly hash: number;
  destroy(): void;
}

interface ChunkSprite {
  sprite: Sprite;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Boots Pixi and wires every layer, input mode, and render pass. */
export async function createScene(
  canvas: HTMLCanvasElement,
  host: HTMLElement,
  events: SceneEvents
): Promise<Scene> {
  const app = new Application();
  await app.init({
    canvas,
    resizeTo: host,
    autoStart: false,
    antialias: false,
    background: 0x0b0e13,
    resolution: Math.min(window.devicePixelRatio || 1, 2),
    autoDensity: true,
  });
  // Pixi's resize plugin follows window resizes; the map pane also changes
  // size when the player drags the map/editor split.
  const paneResize = new ResizeObserver(() => app.resize());
  paneResize.observe(host);

  const worldLayer = new Container();
  const terrainLayer = new Container();
  const resourceLayer = new Graphics();
  const scanRangeLayer = new Container();
  const structureLayer = new Container();
  const buildLayer = new Graphics();
  const robotLayer = new Container();
  const ringLayer = new Container();
  const heldLayer = new Container();
  const commandLayer = new Graphics();
  const overlayLayer = new Graphics();
  worldLayer.addChild(
    terrainLayer,
    resourceLayer,
    scanRangeLayer,
    structureLayer,
    buildLayer,
    robotLayer,
    ringLayer,
    heldLayer,
    commandLayer
  );
  app.stage.addChild(worldLayer, overlayLayer);

  const robotTexture = makeCircleTexture();
  const ringTexture = makeRingTexture();
  const scanRangeTexture = makeScanRangeTexture();
  const hubScanRange = new Sprite(scanRangeTexture);
  hubScanRange.anchor.set(0.5);
  hubScanRange.width = HUB_SCAN_RADIUS * TILE * 2;
  hubScanRange.height = HUB_SCAN_RADIUS * TILE * 2;
  hubScanRange.visible = false;
  scanRangeLayer.addChild(hubScanRange);
  const robotSprites: Sprite[] = [];
  const ringSprites: Sprite[] = [];
  const scanRangeSprites: Sprite[] = [];
  const heldSprites: Sprite[] = [];
  const heldDirections: Array<{ x: number; y: number }> = [];

  const camera = new Camera(MAP_PX_W, MAP_PX_H);
  let chunkSprites: ChunkSprite[] = [];

  let previous: Float32Array | null = null;
  let current: Float32Array | null = null;
  let currentCount = 0;
  let receivedAt = 0;
  let latestTick = 0;
  let latestTime = 0;
  let latestHash = 0;

  let worldState: WorldStateMessage | null = null;
  let terrainKinds = new Uint8Array(0);
  let terrainWidth = MAP_W;
  let terrainHeight = MAP_H;
  const structureTiles = new Map<number, StructureState>();
  const resourceTiles = new Map<number, ResourceState>();

  let tool: SceneTool = "select";
  let buildSpec: BuildSpec | null = null;
  let colorblind = false;
  let hoverTile: WorldTarget | null = null;
  /** Right-click feedback marker in world-layer pixel coordinates. */
  let commandIndicator: { x: number; y: number; startedAt: number } | null =
    null;
  /** Selected structure or ore anchors; all entries share one type. */
  let selectedTiles: WorldTarget[] = [];
  let selectedTargetKind: "structure" | "resource" | null = null;

  const selected = new Set<number>();
  let selectedOrder: number[] = [];
  let hovered: number | null = null;

  let dragMode: "none" | "pan" | "box" = "none";
  let dragButton = 0;
  let downX = 0;
  let downY = 0;
  let lastX = 0;
  let lastY = 0;
  let marquee: { x: number; y: number; w: number; h: number } | null = null;

  /** Uploads terrain chunks and invalidates static layers. */
  function setTerrain(message: TerrainMessage): void {
    terrainLayer.removeChildren();
    chunkSprites = message.chunks.map((chunk) => buildTerrainChunk(chunk));
    for (const entry of chunkSprites) {
      terrainLayer.addChild(entry.sprite);
    }

    terrainWidth = message.width;
    terrainHeight = message.height;
    terrainKinds = new Uint8Array(terrainWidth * terrainHeight);
    for (const chunk of message.chunks) {
      const tiles = new Uint8Array(chunk.tiles);
      for (let ly = 0; ly < chunk.size; ly += 1) {
        for (let lx = 0; lx < chunk.size; lx += 1) {
          const wx = chunk.cx * chunk.size + lx;
          const wy = chunk.cy * chunk.size + ly;
          if (wx < terrainWidth && wy < terrainHeight) {
            terrainKinds[wy * terrainWidth + wx] = tiles[ly * chunk.size + lx];
          }
        }
      }
    }

  }

  /** Stores economy state and redraws structures and ore shapes. */
  function setWorldState(message: WorldStateMessage): void {
    worldState = message;
    structureTiles.clear();
    resourceTiles.clear();

    for (const structure of message.structures) {
      for (const tile of structure.tiles) {
        structureTiles.set(tileKey(tile.x, tile.y), structure);
      }
    }
    for (const resource of message.resources) {
      for (const tile of resource.tiles) {
        resourceTiles.set(tileKey(tile.x, tile.y), resource);
      }
    }

    if (selectedTiles.length > 0 && selectedTargetKind !== null) {
      const alive = selectedTiles.filter((target) =>
        selectedTargetKind === "structure"
          ? structureTiles.has(tileKey(target.x, target.y))
          : resourceTiles.has(tileKey(target.x, target.y))
      );
      if (alive.length !== selectedTiles.length) {
        selectedTiles = alive;
        if (selectedTiles.length === 0) {
          selectedTargetKind = null;
        }
        events.onTargets(selectedTiles);
      }
    }

    redrawStructures();
    redrawResources();
  }

  /** Stores a new robot snapshot and interpolates against the previous one. */
  function pushSnapshot(message: SnapshotMessage): void {
    previous = current;
    current = new Float32Array(message.entities);
    currentCount = message.count;
    receivedAt = performance.now();
    latestTick = message.tick;
    latestTime = message.time;
    latestHash = message.hash;

    if (selected.size > 0) {
      const alive = new Set<number>();
      for (let i = 0; i < currentCount; i += 1) {
        alive.add(current[i * ROBOT_STRIDE + R_ID]);
      }
      for (const id of selected) {
        if (!alive.has(id)) {
          selected.delete(id);
        }
      }
      if (selected.size !== selectedOrder.length) {
        selectedOrder = Array.from(selected).sort((a, b) => a - b);
        events.onSelection(selectedOrder);
      }
    }
  }

  /** Rebuilds structure graphics from world state. */
  function redrawStructures(): void {
    structureLayer.removeChildren();
    const structures = worldState?.structures ?? [];
    for (const structure of structures) {
      const graphic = new Graphics();
      drawStructure(graphic, structure);
      structureLayer.addChild(graphic);
    }
  }

  /** Rebuilds ore graphics from world state. */
  function redrawResources(): void {
    resourceLayer.clear();
    for (const resource of worldState?.resources ?? []) {
      drawResource(resourceLayer, resource);
    }
  }

  /** Draws one ore vein as a single connected shape. */
  function drawResource(graphic: Graphics, resource: ResourceState): void {
    const color = RESOURCE_COLORS[resource.kind];
    addRoundedTilesPath(
      graphic,
      resource.tiles,
      TILE * 0.5,
      RESOURCE_CORNER_RADIUS
    );
    graphic
      .fill({ color, alpha: 1 })
      .stroke({ width: 1, color: 0x0b0e13, alpha: 0.35 });
  }

  /** Draws one structure marker, buffer arc, and fuel tint. */
  function drawStructure(graphic: Graphics, structure: StructureState): void {
    const color = STRUCTURE_COLORS[structure.kind];
    const plan = structure.plan;
    const centerX = hexPixelX(structure.x);
    const centerY = hexPixelY(structure.x, structure.y);
    const multi = structure.tiles.length > 1;

    addRoundedTilesPath(
      graphic,
      structure.tiles,
      multi ? TILE * 0.5 : TILE * 0.4,
      BUILDING_CORNER_RADIUS
    );
    graphic
      .fill({ color, alpha: plan ? 0.18 : multi ? 1 : 0.92 })
      .stroke({
        width: plan || multi ? 2 : 1,
        color: plan ? 0x9bd7ff : 0x0b0e13,
        alpha: plan ? 0.9 : 0.8,
      });

    if (structure.kind !== "hub") {
      const directions = [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ] as const;
      const direction = directions[structure.rotation & 3];
      graphic
        .moveTo(centerX, centerY)
        .lineTo(centerX + direction[0] * 9, centerY + direction[1] * 9)
        .stroke({ width: 3, color: 0x0b0e13, alpha: 0.7 });
    }

    if (plan) {
      const required = STRUCTURE_DEFS_BY_KIND[structure.kind].cost;
      let requiredTotal = 0;
      for (const item of ITEM_KINDS) {
        requiredTotal += required[item] ?? 0;
      }
      const storedTotal = inventoryCount(structure.input);
      const fill =
        requiredTotal > 0 ? Math.min(1, storedTotal / requiredTotal) : 1;
      graphic
        .rect(
          centerX - TILE / 2 + 4,
          centerY - TILE / 2 + 4,
          (TILE - 8) * fill,
          3
        )
        .fill({ color: 0x9bd7ff, alpha: 0.95 });
    } else if (structure.progress > 0) {
      graphic
        .rect(
          centerX - TILE / 2 + 4,
          centerY - TILE / 2 + 4,
          (TILE - 8) * Math.min(1, structure.progress),
          3
        )
        .fill({ color: 0xf8fafc, alpha: 0.9 });
    }
    if (structure.fuel > 0) {
      graphic
        .rect(
          centerX - TILE / 2 + 4,
          centerY + TILE / 2 - 7,
          Math.min(1, structure.fuel / 50) * (TILE - 8),
          3
        )
        .fill({ color: 0xfbbf24, alpha: 0.9 });
    }
  }

  /** Highlights every tile of a structure as one selection. */
  function addStructureHighlight(
    graphic: Graphics,
    structure: StructureState,
    color: number,
    alpha: number
  ): void {
    const multi = structure.tiles.length > 1;
    addRoundedTilesPath(
      graphic,
      structure.tiles,
      multi ? TILE * 0.5 : TILE * 0.46,
      BUILDING_CORNER_RADIUS
    );
    if (multi) {
      graphic.fill({ color, alpha: alpha * 0.2 });
    }
    graphic.stroke({ width: 2, color, alpha });
  }

  /** Highlights every tile of an ore vein as one selection. */
  function addResourceHighlight(
    graphic: Graphics,
    resource: ResourceState,
    color: number,
    alpha: number
  ): void {
    addRoundedTilesPath(
      graphic,
      resource.tiles,
      TILE * 0.5,
      RESOURCE_CORNER_RADIUS
    );
    graphic.fill({ color, alpha: alpha * 0.2 });
    graphic.stroke({ width: 2, color, alpha });
  }

  /** Packs a tile coordinate into an integer key. */
  function tileKey(x: number, y: number): number {
    return y * terrainWidth + x;
  }

  /** Finds a structure on a selected tile. */
  function structureAtTile(x: number, y: number): StructureState | null {
    return structureTiles.get(tileKey(x, y)) ?? null;
  }

  /** Finds the structure under a world point. */
  function structureAtPoint(x: number, y: number): StructureState | null {
    const tile = hexTileAt(
      x / TILE - HEX_RENDER_ORIGIN_X,
      y / TILE - HEX_RENDER_ORIGIN_Y
    );
    return structureAtTile(tile.x, tile.y);
  }

  /** Finds a resource on a selected tile. */
  function resourceAtTile(x: number, y: number): ResourceState | null {
    return resourceTiles.get(tileKey(x, y)) ?? null;
  }

  /** Sums one cargo slot across the selected robots in the latest snapshot. */
  function selectedCargo(index: number): number {
    if (current === null) {
      return 0;
    }
    let total = 0;
    for (let row = 0; row < currentCount; row += 1) {
      const offset = row * ROBOT_STRIDE;
      if (!selected.has(current[offset + R_ID])) {
        continue;
      }
      total += current[offset + R_CARGO + index];
      if (current[offset + R_HOLDING] === index + 1) {
        total += 1;
      }
    }
    return total;
  }

  /** Checks a build cost against the selected robots' combined cargo. */
  function canAffordSelection(
    cost: Readonly<Partial<Record<ItemKind, number>>>
  ): boolean {
    for (const item of ITEM_KINDS) {
      if (selectedCargo(ITEM_INDEX[item]) < (cost[item] ?? 0)) {
        return false;
      }
    }
    return true;
  }

  /** Checks build validity for the hovered tile. */
  function canPlaceHere(x: number, y: number, spec: BuildSpec): boolean {
    if (x < 0 || y < 0 || x >= terrainWidth || y >= terrainHeight) {
      return false;
    }
    const terrainKind = terrainKinds[tileKey(x, y)];
    if (terrainKind === ROCK) {
      return false;
    }
    if (
      terrainKind === IRON ||
      terrainKind === COPPER ||
      terrainKind === COAL ||
      terrainKind === STONE
    ) {
      return false;
    }
    if (structureTiles.has(tileKey(x, y))) {
      return false;
    }
    for (let i = 0; i < currentCount; i += 1) {
      const offset = i * ROBOT_STRIDE;
      const tile = hexTileAt(
        current?.[offset + R_X] ?? -1,
        current?.[offset + R_Y] ?? -1
      );
      if (tile.x === x && tile.y === y) {
        return false;
      }
    }
    if (worldState === null) {
      return false;
    }
    if (spec.kind === "robot" && !canAffordSelection(buildCost(spec.kind))) {
      return false;
    }
    if (spec.kind === "assembler") {
      if (spec.recipe === null) {
        return false;
      }
      const recipe = RECIPES_BY_ID[spec.recipe];
      if (recipe === undefined || recipe.station !== "assembler") {
        return false;
      }
    }
    return true;
  }

  /** Draws one interpolated frame and updates overlays. */
  function render(now: number): void {
    if (current === null) {
      app.renderer.render(app.stage);
      return;
    }

    const blend =
      previous !== null && previous.length === current.length ? previous : null;
    const alpha = blend !== null ? alphaFor(now - receivedAt, TICK_MS) : 1;

    overlayLayer.clear();
    ensureRobotSprites(currentCount);

    const hubTarget =
      selectedTargetKind === "structure" && selectedTiles.length === 1
        ? structureAtTile(selectedTiles[0].x, selectedTiles[0].y)
        : null;
    const hubSelected = hubTarget !== null && hubTarget.kind === "hub";
    hubScanRange.visible = hubSelected;
    if (hubSelected) {
      hubScanRange.position.set(
        hexPixelX(hubTarget.x),
        hexPixelY(hubTarget.x, hubTarget.y)
      );
      hubScanRange.tint = (colorblind
        ? COLORBLIND_ROBOT_COLORS
        : ROBOT_COLORS
      ).selected;
      hubScanRange.alpha = 0.6;
    }

    const view = camera.visibleBounds(app.screen.width, app.screen.height);
    cullChunks(view);

    for (let i = 0; i < currentCount; i += 1) {
      const offset = i * ROBOT_STRIDE;
      const scanRange = scanRangeSprites[i];
      const sprite = robotSprites[i];
      const ring = ringSprites[i];
      const held = heldSprites[i];

      if (current[offset + R_KIND] !== KIND_ROBOT) {
        scanRange.visible = false;
        sprite.visible = false;
        ring.visible = false;
        held.visible = false;
        continue;
      }

      let x = current[offset + R_X];
      let y = current[offset + R_Y];
      if (blend !== null && alpha < 1) {
        x = lerp(blend[offset + R_X], x, alpha);
        y = lerp(blend[offset + R_Y], y, alpha);
      }

      const state = current[offset + R_STATE];
      const palette = colorblind ? COLORBLIND_ROBOT_COLORS : ROBOT_COLORS;
      const color =
        state === STATE_WORKING
          ? palette.working
          : state === STATE_MOVING
            ? palette.moving
            : palette.idle;

      sprite.visible = true;
      sprite.position.set(
        HEX_ORIGIN_X + x * TILE,
        HEX_ORIGIN_Y + y * TILE
      );
      sprite.tint = color;

      const id = current[offset + R_ID];
      const isSelected = selected.has(id);
      const isHovered = hovered === id;
      scanRange.visible = isSelected && selected.size === 1;
      if (isSelected) {
        scanRange.position.set(
          HEX_ORIGIN_X + x * TILE,
          HEX_ORIGIN_Y + y * TILE
        );
        scanRange.tint = (colorblind
          ? COLORBLIND_ROBOT_COLORS
          : ROBOT_COLORS
        ).selected;
        scanRange.alpha = 0.6;
      }
      ring.visible = isSelected || isHovered;
      if (ring.visible) {
        ring.position.set(
          HEX_ORIGIN_X + x * TILE,
          HEX_ORIGIN_Y + y * TILE
        );
        const ringPalette = colorblind ? COLORBLIND_ROBOT_COLORS : ROBOT_COLORS;
        ring.tint = isSelected ? ringPalette.selected : ringPalette.hover;
        ring.alpha = isSelected ? 1 : 0.7;
      }

      const holdingCode = current[offset + R_HOLDING];
      const holdingItem =
        holdingCode === 0 ? null : ITEM_KINDS[holdingCode - 1] ?? null;
      const previousX =
        blend !== null ? blend[offset + R_X] : current[offset + R_X];
      const previousY =
        blend !== null ? blend[offset + R_Y] : current[offset + R_Y];
      const direction = unitDirection(
        current[offset + R_X] - previousX,
        current[offset + R_Y] - previousY,
        heldDirections[i].x,
        heldDirections[i].y
      );
      heldDirections[i] = direction;
      held.visible = holdingItem !== null;
      if (holdingItem !== null) {
        const heldDistance = ROBOT_RADIUS + 7;
        held.position.set(
          HEX_ORIGIN_X + x * TILE + direction.x * heldDistance,
          HEX_ORIGIN_Y + y * TILE + direction.y * heldDistance
        );
        held.tint = HELD_ITEM_COLORS[holdingItem];
      }
    }

    for (let i = currentCount; i < robotSprites.length; i += 1) {
      scanRangeSprites[i].visible = false;
      robotSprites[i].visible = false;
      ringSprites[i].visible = false;
      heldSprites[i].visible = false;
    }

    if (marquee !== null) {
      overlayLayer
        .rect(marquee.x, marquee.y, marquee.w, marquee.h)
        .fill({
          color: (colorblind ? COLORBLIND_ROBOT_COLORS : ROBOT_COLORS).marquee,
          alpha: 0.12,
        })
        .stroke({
          width: 1,
          color: (colorblind ? COLORBLIND_ROBOT_COLORS : ROBOT_COLORS).marquee,
          alpha: 0.8,
        });
    }

    buildLayer.clear();
    if (selectedTiles.length > 0) {
      const selectedColor = (
        colorblind ? COLORBLIND_ROBOT_COLORS : ROBOT_COLORS
      ).selected;
      for (const target of selectedTiles) {
        if (selectedTargetKind === "structure") {
          const structure = structureAtTile(target.x, target.y);
          if (structure !== null) {
            addStructureHighlight(buildLayer, structure, selectedColor, 0.9);
          }
        } else if (selectedTargetKind === "resource") {
          const resource = resourceAtTile(target.x, target.y);
          if (resource !== null) {
            addResourceHighlight(buildLayer, resource, selectedColor, 0.9);
          }
        } else {
          // Build placement target: show whatever occupies the tile.
          const structure = structureAtTile(target.x, target.y);
          if (structure !== null) {
            addStructureHighlight(buildLayer, structure, selectedColor, 0.9);
          } else {
            const resource = resourceAtTile(target.x, target.y);
            if (resource !== null) {
              addResourceHighlight(buildLayer, resource, selectedColor, 0.9);
            } else {
              addHexPath(
                buildLayer,
                hexPixelX(target.x),
                hexPixelY(target.x, target.y),
                TILE * 0.46
              );
              buildLayer.stroke({
                width: 2,
                color: selectedColor,
                alpha: 0.9,
              });
            }
          }
        }
      }
    }
    if (tool === "build" && buildSpec !== null && hoverTile !== null) {
      const valid = canPlaceHere(hoverTile.x, hoverTile.y, buildSpec);
      const color = valid ? 0x4ade80 : 0xef4444;
      const cx = hexPixelX(hoverTile.x);
      const cy = hexPixelY(hoverTile.x, hoverTile.y);
      addHexPath(buildLayer, cx, cy, TILE * 0.45);
      buildLayer
        .fill({ color, alpha: 0.3 })
        .stroke({ width: 2, color, alpha: 0.9 });
      const directions = [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ] as const;
      const direction = directions[buildSpec.rotation & 3];
      buildLayer
        .moveTo(cx, cy)
        .lineTo(cx + direction[0] * 10, cy + direction[1] * 10)
        .stroke({ width: 3, color, alpha: 0.9 });
    }

    commandLayer.clear();
    if (commandIndicator !== null) {
      const elapsed = now - commandIndicator.startedAt;
      if (elapsed >= COMMAND_INDICATOR_MS) {
        commandIndicator = null;
      } else {
        const fadeStart = COMMAND_INDICATOR_MS - COMMAND_INDICATOR_FADE_MS;
        const alpha =
          elapsed <= fadeStart
            ? 1
            : 1 - (elapsed - fadeStart) / COMMAND_INDICATOR_FADE_MS;
        drawCommandIndicator(
          commandLayer,
          commandIndicator.x,
          commandIndicator.y,
          Math.max(0, Math.min(1, alpha))
        );
      }
    }

    camera.apply(worldLayer, app.screen.width, app.screen.height);
    app.renderer.render(app.stage);
  }

  /** Hides terrain chunks outside the viewport. */
  function cullChunks(view: Viewport): void {
    for (const entry of chunkSprites) {
      entry.sprite.visible =
        entry.x + entry.width >= view.x &&
        entry.y + entry.height >= view.y &&
        entry.x <= view.x + view.width &&
        entry.y <= view.y + view.height;
    }
  }

  /** Grows the batched robot sprite pool. */
  function ensureRobotSprites(count: number): void {
    while (robotSprites.length < count) {
      const scanRange = new Sprite(scanRangeTexture);
      scanRange.anchor.set(0.5);
      scanRange.width = SCAN_RADIUS * TILE * 2;
      scanRange.height = SCAN_RADIUS * TILE * 2;
      scanRange.visible = false;
      scanRangeLayer.addChild(scanRange);
      scanRangeSprites.push(scanRange);

      const sprite = new Sprite(robotTexture);
      sprite.anchor.set(0.5);
      sprite.width = ROBOT_RADIUS * 2;
      sprite.height = ROBOT_RADIUS * 2;
      robotLayer.addChild(sprite);
      robotSprites.push(sprite);

      const ring = new Sprite(ringTexture);
      ring.anchor.set(0.5);
      ring.width = ROBOT_RADIUS * 2 + 6;
      ring.height = ROBOT_RADIUS * 2 + 6;
      ring.visible = false;
      ringLayer.addChild(ring);
      ringSprites.push(ring);

      const held = new Sprite(robotTexture);
      held.anchor.set(0.5);
      held.width = 7;
      held.height = 7;
      held.visible = false;
      heldLayer.addChild(held);
      heldSprites.push(held);
      heldDirections.push({ x: Math.SQRT1_2, y: -Math.SQRT1_2 });
    }
  }

  /** Tracks the hovered tile and robot under the pointer. */
  function updateHover(screenX: number, screenY: number): void {
    if (current === null) {
      return;
    }
    const canvasRect = canvas.getBoundingClientRect();
    const world = camera.screenToWorld(
      screenX,
      screenY,
      canvasRect.width,
      canvasRect.height
    );
    const id = pickRobot(world.x, world.y);
    if (id !== hovered) {
      hovered = id;
      canvas.style.cursor = id === null ? "" : "pointer";
    }
  }

  /** Finds the nearest robot within the pick radius. */
  function pickRobot(worldX: number, worldY: number): number | null {
    if (current === null) {
      return null;
    }
    const tx = worldX / TILE - HEX_RENDER_ORIGIN_X;
    const ty = worldY / TILE - HEX_RENDER_ORIGIN_Y;
    let best: number | null = null;
    let bestDistance = PICK_RADIUS * PICK_RADIUS;

    for (let i = 0; i < currentCount; i += 1) {
      const offset = i * ROBOT_STRIDE;
      if (current[offset + R_KIND] !== KIND_ROBOT) {
        continue;
      }
      const dx = current[offset + R_X] - tx;
      const dy = current[offset + R_Y] - ty;
      const distance = dx * dx + dy * dy;
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = current[offset + R_ID];
      }
    }

    return best;
  }

  /** Replaces the robot selection and clears any target selection. */
  function selectRobots(ids: Iterable<number>): void {
    selected.clear();
    for (const id of ids) {
      selected.add(id);
    }
    selectedOrder = Array.from(selected).sort((a, b) => a - b);
    selectedTiles = [];
    selectedTargetKind = null;
    events.onSelection(selectedOrder);
    events.onTargets([]);
  }

  /** Replaces the structure/ore selection and clears the robot selection. */
  function selectTargets(
    kind: "structure" | "resource",
    tiles: readonly WorldTarget[]
  ): void {
    selected.clear();
    selectedOrder = [];
    selectedTiles = tiles.map((tile) => ({ x: tile.x, y: tile.y }));
    selectedTargetKind = selectedTiles.length === 0 ? null : kind;
    events.onSelection([]);
    events.onTargets(selectedTiles);
  }

  /** Clears both robot and target selections. */
  function clearSelection(): void {
    selectTargets("structure", []);
  }

  /** Switches input mode and clears stale target/build state. */
  function setTool(next: SceneTool, build: BuildSpec | null = null): void {
    tool = next;
    buildSpec = build;
    marquee = null;
    dragMode = "none";
    if (selectedTiles.length > 0) {
      selectedTiles = [];
      selectedTargetKind = null;
      events.onTargets([]);
    }
    canvas.style.cursor = next === "build" ? "copy" : "";
  }

  /** Switches robot and selection tints to a colorblind-safe palette. */
  function setColorblind(enabled: boolean): void {
    colorblind = enabled;
  }

  /** Advances the build ghost rotation by 90 degrees. */
  function rotateBuild(): number {
    if (buildSpec === null) {
      return 0;
    }
    buildSpec = {
      ...buildSpec,
      rotation: (buildSpec.rotation + 1) & 3,
    };
    return buildSpec.rotation;
  }

  /** Converts a screen point into simulation tile-space coordinates. */
  function worldPointAt(x: number, y: number): { x: number; y: number } {
    const canvasRect = canvas.getBoundingClientRect();
    const world = camera.screenToWorld(
      x,
      y,
      canvasRect.width,
      canvasRect.height
    );
    return {
      x: world.x / TILE - HEX_RENDER_ORIGIN_X,
      y: world.y / TILE - HEX_RENDER_ORIGIN_Y,
    };
  }

  /** Converts a screen point into a logical square tile coordinate. */
  function tileAtPoint(x: number, y: number): WorldTarget {
    const point = worldPointAt(x, y);
    return hexTileAt(point.x, point.y);
  }

  /** Applies map shortcuts unless focus is inside an input or the code editor. */
  const onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT")
    ) {
      return;
    }
    if (event.key === "r" || event.key === "R") {
      if (tool === "build") {
        rotateBuild();
        event.preventDefault();
      }
    } else if (event.key === "Escape") {
      if (tool !== "select") {
        events.onCancelBuild();
        event.preventDefault();
      }
    }
  };

  /** Converts a pointer event into local canvas coordinates. */
  function pointFromEvent(event: PointerEvent): { x: number; y: number } {
    const canvasRect = canvas.getBoundingClientRect();
    return {
      x: event.clientX - canvasRect.left,
      y: event.clientY - canvasRect.top,
    };
  }

  /** Starts a camera pan, move-order gesture, or selection box. */
  const onPointerDown = (event: PointerEvent): void => {
    const point = pointFromEvent(event);
    downX = point.x;
    downY = point.y;
    lastX = point.x;
    lastY = point.y;
    dragButton = event.button;

    if (event.button === 1) {
      dragMode = "pan";
      canvas.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }

    if (event.button === 2) {
      dragMode = "none";
      marquee = null;
      return;
    }

    if (event.button === 0) {
      if (tool === "select") {
        dragMode = "box";
        marquee = null;
        canvas.setPointerCapture(event.pointerId);
      } else {
        dragMode = "none";
        marquee = null;
      }
    }
  };

  /** Updates hover, camera panning, and the live selection rectangle. */
  const onPointerMove = (event: PointerEvent): void => {
    const point = pointFromEvent(event);
    const tile = tileAtPoint(point.x, point.y);
    hoverTile =
      tile.x >= 0 &&
      tile.y >= 0 &&
      tile.x < terrainWidth &&
      tile.y < terrainHeight
        ? tile
        : null;

    if (dragMode === "pan") {
      camera.pan(point.x - lastX, point.y - lastY);
      lastX = point.x;
      lastY = point.y;
      return;
    }

    if (dragMode === "box") {
      const dragX = point.x - downX;
      const dragY = point.y - downY;
      if (
        Math.abs(dragX) > DRAG_THRESHOLD ||
        Math.abs(dragY) > DRAG_THRESHOLD
      ) {
        marquee = {
          x: Math.min(downX, point.x),
          y: Math.min(downY, point.y),
          w: Math.abs(dragX),
          h: Math.abs(dragY),
        };
      }
    }

    if (tool === "select") {
      updateHover(point.x, point.y);
    }
  };

  /** Resolves a release into a move order, selection, target, or build action. */
  const onPointerUp = (event: PointerEvent): void => {
    const point = pointFromEvent(event);
    const moved =
      Math.abs(point.x - downX) > DRAG_THRESHOLD ||
      Math.abs(point.y - downY) > DRAG_THRESHOLD;
    const canvasRect = canvas.getBoundingClientRect();
    const tile = tileAtPoint(point.x, point.y);

    if (dragButton === 2 && !moved) {
      // Right click is deliberately separate from actions: it cancels a build
      // or asks the current selection to walk somewhere.
      if (tool === "build") {
        events.onCancelBuild();
      } else if (selectedOrder.length > 0) {
        const worldPoint = worldPointAt(point.x, point.y);
        showCommandIndicator(worldPoint, tile);
        events.onContextOrder(worldPoint.x, worldPoint.y, tile.x, tile.y);
      }
    } else if (dragMode === "pan") {
      // Middle-button pan ends here; it never issues a world command.
    } else if (dragMode === "box") {
      // The marquee is in screen space, but robot positions are stored in tile
      // space, so convert both corners before testing membership.
      if (moved && marquee !== null) {
        const marqueeStart = camera.screenToWorld(
          marquee.x,
          marquee.y,
          canvasRect.width,
          canvasRect.height
        );
        const marqueeEnd = camera.screenToWorld(
          marquee.x + marquee.w,
          marquee.y + marquee.h,
          canvasRect.width,
          canvasRect.height
        );
        const minX = marqueeStart.x / TILE - HEX_RENDER_ORIGIN_X;
        const minY = marqueeStart.y / TILE - HEX_RENDER_ORIGIN_Y;
        const maxX = marqueeEnd.x / TILE - HEX_RENDER_ORIGIN_X;
        const maxY = marqueeEnd.y / TILE - HEX_RENDER_ORIGIN_Y;
        const robotHits: number[] = [];
        if (current !== null) {
          for (let i = 0; i < currentCount; i += 1) {
            const offset = i * ROBOT_STRIDE;
            const x = current[offset + R_X];
            const y = current[offset + R_Y];
            if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
              robotHits.push(current[offset + R_ID]);
            }
          }
        }
        if (robotHits.length > 0) {
          selectRobots(robotHits);
        } else {
          const structureHits: WorldTarget[] = [];
          for (const structure of worldState?.structures ?? []) {
            if (
              structure.tiles.some((tile) => {
                const center = hexCenter(tile.x, tile.y);
                return (
                  center.x >= minX &&
                  center.x <= maxX &&
                  center.y >= minY &&
                  center.y <= maxY
                );
              })
            ) {
              structureHits.push({ x: structure.x, y: structure.y });
            }
          }
          if (structureHits.length > 0) {
            selectTargets("structure", structureHits);
          } else {
            const resourceHits: WorldTarget[] = [];
            for (const resource of worldState?.resources ?? []) {
              if (
                resource.tiles.some((tile) => {
                  const center = hexCenter(tile.x, tile.y);
                  return (
                    center.x >= minX &&
                    center.x <= maxX &&
                    center.y >= minY &&
                    center.y <= maxY
                  );
                })
              ) {
                resourceHits.push({ x: resource.x, y: resource.y });
              }
            }
            if (resourceHits.length > 0) {
              selectTargets("resource", resourceHits);
            } else {
              clearSelection();
            }
          }
        }
      } else {
        // A plain click prioritises robots, then buildings, then ore. Empty
        // ground clears both the robot selection and the target selection.
        const world = camera.screenToWorld(
          point.x,
          point.y,
          canvasRect.width,
          canvasRect.height
        );
        const hit = pickRobot(world.x, world.y);
        if (hit !== null) {
          selectRobots([hit]);
        } else {
          const structure = structureAtPoint(world.x, world.y);
          const resource =
            structure === null ? resourceAtTile(tile.x, tile.y) : null;
          if (structure !== null) {
            selectTargets("structure", [
              { x: structure.x, y: structure.y },
            ]);
          } else if (resource !== null) {
            selectTargets("resource", [{ x: resource.x, y: resource.y }]);
          } else {
            clearSelection();
          }
        }
      }
    } else if (dragMode === "none" && dragButton === 0 && tool === "build") {
      selectRobots([]);
      if (buildSpec !== null && canPlaceHere(tile.x, tile.y, buildSpec)) {
        events.onPlace(
          buildSpec.kind,
          tile.x,
          tile.y,
          buildSpec.rotation,
          buildSpec.recipe
        );
      }
    }

    marquee = null;
    dragMode = "none";
    if (canvas.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
  };

  /** Clears a cancelled drag so the next gesture starts from a known state. */
  const onPointerCancel = (event: PointerEvent): void => {
    marquee = null;
    dragMode = "none";
    if (canvas.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
  };

  /** Removes stale hover feedback when the pointer exits the canvas. */
  const onPointerLeave = (): void => {
    hovered = null;
    hoverTile = null;
    canvas.style.cursor =
      tool === "build" ? "copy" : tool === "select" ? "" : "crosshair";
  };

  /** Zooms around the pointer so the tile under the cursor stays put. */
  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const canvasRect = canvas.getBoundingClientRect();
    const zoomFactor = Math.exp(-event.deltaY * 0.0015);
    camera.zoomAt(
      event.clientX - canvasRect.left,
      event.clientY - canvasRect.top,
      zoomFactor,
      canvasRect.width,
      canvasRect.height
    );
  };

  const onContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerCancel);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("contextmenu", onContextMenu);
  window.addEventListener("keydown", onKeyDown);

  /** Reads interpolated views for the requested robot ids. */
  function getRobotViews(ids: readonly number[]): RobotView[] {
    if (current === null || ids.length === 0) {
      return [];
    }
    const wanted = new Set(ids);
    const views: RobotView[] = [];
    for (let i = 0; i < currentCount; i += 1) {
      const offset = i * ROBOT_STRIDE;
      const id = current[offset + R_ID];
      if (!wanted.has(id)) {
        continue;
      }
      const cargo: Inventory = [];
      for (let index = 0; index < ITEM_KINDS.length; index += 1) {
        const count = current[offset + R_CARGO + index];
        if (count > 0) {
          cargo.push({ item: ITEM_KINDS[index], count });
        }
      }
      views.push({
        id,
        x: current[offset + R_X],
        y: current[offset + R_Y],
        state: current[offset + R_STATE],
        speed: current[offset + R_SPEED],
        pathIndex: current[offset + R_PATH_INDEX],
        pathLength: current[offset + R_PATH_LENGTH],
        goalX: current[offset + R_GOAL_X],
        goalY: current[offset + R_GOAL_Y],
        working: current[offset + R_WORKING] === 1,
        action: current[offset + R_ACTION],
        actionPhase: current[offset + R_ACTION_PHASE],
        actionProgress: current[offset + R_ACTION_PROGRESS],
        actionX: current[offset + R_ACTION_X],
        actionY: current[offset + R_ACTION_Y],
        actionReason: current[offset + R_ACTION_REASON],
        actionItem: current[offset + R_ACTION_ITEM],
        holding:
          current[offset + R_HOLDING] === 0
            ? null
            : ITEM_KINDS[current[offset + R_HOLDING] - 1] ?? null,
        capacity: current[offset + R_CAPACITY],
        cargo,
      });
    }
    views.sort((a, b) => a.id - b.id);
    return views;
  }

  /** Returns the visible world rectangle. */
  function getViewport(): Viewport {
    return camera.visibleBounds(app.screen.width, app.screen.height);
  }

  /** Centres the camera on one square tile. */
  function centerOnTile(x: number, y: number): void {
    camera.centerOn(hexPixelX(x), hexPixelY(x, y));
  }

  /** Selects one robot and centres the camera on it. */
  function focusRobot(id: number): void {
    const view = getRobotViews([id])[0];
    if (view === undefined) {
      return;
    }
    selectRobots([id]);
    camera.centerOn(hexPixelX(view.x), hexPixelY(view.x, view.y));
  }

  /** Selects one structure or ore vein and centres the camera on it. */
  function focusTarget(
    kind: "structure" | "resource",
    x: number,
    y: number
  ): void {
    selectTargets(kind, [{ x, y }]);
    centerOnTile(x, y);
  }

  /** Shows right-click feedback at the clicked tile or exact move point. */
  function showCommandIndicator(
    point: { x: number; y: number },
    tile: WorldTarget
  ): void {
    const inBounds =
      tile.x >= 0 &&
      tile.y >= 0 &&
      tile.x < terrainWidth &&
      tile.y < terrainHeight;
    const tileTarget =
      inBounds &&
      (structureAtTile(tile.x, tile.y) !== null ||
        resourceAtTile(tile.x, tile.y) !== null);
    commandIndicator = tileTarget
      ? {
          x: hexPixelX(tile.x),
          y: hexPixelY(tile.x, tile.y),
          startedAt: performance.now(),
        }
      : {
          x: HEX_ORIGIN_X + point.x * TILE,
          y: HEX_ORIGIN_Y + point.y * TILE,
          startedAt: performance.now(),
        };
  }

  /** Removes one robot from the current selection. */
  function deselectRobot(id: number): void {
    if (!selected.has(id)) {
      return;
    }
    selectRobots(selectedOrder.filter((entry) => entry !== id));
  }

  /** Removes one structure or ore vein from the current selection. */
  function deselectTarget(
    kind: "structure" | "resource",
    x: number,
    y: number
  ): void {
    selectTargets(
      kind,
      selectedTiles.filter((tile) => tile.x !== x || tile.y !== y)
    );
  }

  /** Reads interpolated views for every robot. */
  function getAllRobotViews(): RobotView[] {
    const ids: number[] = [];
    for (let i = 0; i < currentCount; i += 1) {
      ids.push(i);
    }
    return getRobotViews(ids);
  }

  /** Destroys Pixi resources and removes input listeners. */
  function destroy(): void {
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("pointerup", onPointerUp);
    canvas.removeEventListener("pointercancel", onPointerCancel);
    canvas.removeEventListener("pointerleave", onPointerLeave);
    canvas.removeEventListener("wheel", onWheel);
    canvas.removeEventListener("contextmenu", onContextMenu);
    window.removeEventListener("keydown", onKeyDown);
    paneResize.disconnect();
    app.destroy(true, { children: true });
  }

  return {
    setTerrain,
    setWorldState,
    pushSnapshot,
    setTool,
    rotateBuild,
    setColorblind,
    render,
    getRobotViews,
    getAllRobotViews,
    getViewport,
    centerOnTile,
    focusRobot,
    focusTarget,
    deselectRobot,
    deselectTarget,
    get selection(): readonly number[] {
      return selectedOrder;
    },
    get tick(): number {
      return latestTick;
    },
    get time(): number {
      return latestTime;
    },
    get count(): number {
      return currentCount;
    },
    get hash(): number {
      return latestHash;
    },
    destroy,
  };
}

/** Renders one square terrain chunk into a half-resolution canvas texture. */
function buildTerrainChunk(chunk: ChunkMessage): ChunkSprite {
  const tiles = new Uint8Array(chunk.tiles);
  const colStart = chunk.cx * chunk.size;
  const rowStart = chunk.cy * chunk.size;
  const x = hexPixelX(colStart) - TILE;
  const y = hexPixelY(colStart, rowStart) - 0.5 * TILE;
  const width = (chunk.size - 1) * TILE + 2 * TILE;
  const height = (chunk.size + 1) * TILE;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(width * TERRAIN_SCALE));
  canvas.height = Math.max(1, Math.ceil(height * TERRAIN_SCALE));

  const context = canvas.getContext("2d");
  if (context === null) {
    throw new Error("2d canvas context unavailable");
  }
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.lineWidth = 1;
  context.strokeStyle = `rgba(255,255,255,${GRID_ALPHA})`;

  for (let ly = 0; ly < chunk.size; ly += 1) {
    for (let lx = 0; lx < chunk.size; lx += 1) {
      const kind = tiles[ly * chunk.size + lx];
      // Ore is drawn above the terrain as one vein shape, so the baked tile
      // underneath stays grass. Rock remains only as the out-of-bounds block.
      const color = kind === ROCK ? COLORS.rock : COLORS.grass;
      const col = colStart + lx;
      const row = rowStart + ly;
      const cx = (hexPixelX(col) - x) * TERRAIN_SCALE;
      const cy = (hexPixelY(col, row) - y) * TERRAIN_SCALE;
      const radius = TILE * TERRAIN_SCALE * 0.5;
      const corners = hexCornerOffsets(radius);
      context.beginPath();
      context.moveTo(cx + corners[0].x, cy + corners[0].y);
      for (let index = 1; index < corners.length; index += 1) {
        context.lineTo(cx + corners[index].x, cy + corners[index].y);
      }
      context.closePath();
      context.fillStyle = `rgb(${color[0]}, ${color[1]}, ${color[2]})`;
      context.fill();
      context.stroke();
    }
  }

  const source = new CanvasSource({ resource: canvas });
  source.scaleMode = "nearest";
  const sprite = new Sprite(new Texture({ source }));
  sprite.position.set(x, y);
  sprite.width = width;
  sprite.height = height;

  return { sprite, x, y, width, height };
}

/** Creates the shared robot disc texture. */
function makeCircleTexture(): Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 32;
  const context = canvas.getContext("2d");
  if (context === null) {
    throw new Error("2d canvas context unavailable");
  }
  context.beginPath();
  context.arc(16, 16, 15, 0, Math.PI * 2);
  context.fillStyle = "#ffffff";
  context.fill();
  return canvasTexture(canvas);
}

/**
 * Creates the large translucent disc used to show scan coverage. The texture is
 * drawn once and scaled to the scan radius per robot, avoiding per-frame vector
 * circles for every selected robot.
 */
function makeScanRangeTexture(): Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const context = canvas.getContext("2d");
  if (context === null) {
    throw new Error("2d canvas context unavailable");
  }
  context.beginPath();
  context.arc(256, 256, 254, 0, Math.PI * 2);
  context.fillStyle = "rgba(255, 255, 255, 0.09)";
  context.fill();
  context.strokeStyle = "rgba(255, 255, 255, 0.9)";
  context.lineWidth = 3;
  context.setLineDash([14, 12]);
  context.stroke();
  return canvasTexture(canvas);
}

/** Creates the shared selection ring texture. */
function makeRingTexture(): Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 32;
  const context = canvas.getContext("2d");
  if (context === null) {
    throw new Error("2d canvas context unavailable");
  }
  context.beginPath();
  context.arc(16, 16, 15, 0, Math.PI * 2);
  context.strokeStyle = "#ffffff";
  context.lineWidth = 3;
  context.stroke();
  return canvasTexture(canvas);
}

/** Wraps a canvas as a Pixi texture. */
function canvasTexture(canvas: HTMLCanvasElement): Texture {
  const source = new CanvasSource({ resource: canvas });
  source.scaleMode = "linear";
  return new Texture({ source });
}
