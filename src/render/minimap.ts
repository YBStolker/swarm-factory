import type {
  StructureState,
  TerrainMessage,
} from "../sim/protocol";
import { STATE_MOVING, STATE_WORKING } from "../sim/protocol";
import { COAL, COPPER, IRON, ROCK, STONE } from "../sim/terrain";
import { HEX_ORIGIN_X, HEX_ORIGIN_Y, TILE, type RobotView, type Viewport } from "./scene";
import { hexTileAt } from "../sim/hex";

const COLORS = {
  grass: [22, 30, 26] as const,
  iron: [70, 92, 122] as const,
  copper: [176, 98, 52] as const,
  coal: [48, 54, 62] as const,
  stone: [139, 146, 156] as const,
  rock: [58, 66, 78] as const,
  idle: "#718096",
  moving: "#4da3ff",
  working: "#f0a43a",
  selected: "#f5f9ff",
  view: "rgba(155, 215, 255, 0.8)",
  structure: "#2dd4bf",
};

export class Minimap {
  private base: HTMLCanvasElement | null = null;
  private width = 0;
  private height = 0;

  /** Creates the minimap renderer and caches its context. */
  constructor(private readonly canvas: HTMLCanvasElement) {}

  /** Builds the static terrain image from chunk data. */
  setTerrain(message: TerrainMessage): void {
    const base = document.createElement("canvas");
    base.width = message.width;
    base.height = message.height;
    const context = base.getContext("2d");
    if (context === null) {
      return;
    }

    const image = context.createImageData(message.width, message.height);
    for (const chunk of message.chunks) {
      const tiles = new Uint8Array(chunk.tiles);
      for (let ly = 0; ly < chunk.size; ly += 1) {
        for (let lx = 0; lx < chunk.size; lx += 1) {
          const wx = chunk.cx * chunk.size + lx;
          const wy = chunk.cy * chunk.size + ly;
          if (wx >= message.width || wy >= message.height) {
            continue;
          }
          const kind = tiles[ly * chunk.size + lx];
          const color =
            kind === IRON
              ? COLORS.iron
              : kind === COPPER
                ? COLORS.copper
                : kind === COAL
                  ? COLORS.coal
                  : kind === STONE
                    ? COLORS.stone
                    : kind === ROCK
                      ? COLORS.rock
                      : COLORS.grass;
          const offset = (wy * message.width + wx) * 4;
          image.data[offset] = color[0];
          image.data[offset + 1] = color[1];
          image.data[offset + 2] = color[2];
          image.data[offset + 3] = 255;
        }
      }
    }

    context.putImageData(image, 0, 0);
    this.base = base;
    this.width = message.width;
    this.height = message.height;
    this.canvas.width = message.width;
    this.canvas.height = message.height;
  }

  /** Draws robots, structures, and the viewport rectangle. */
  draw(
    robots: readonly RobotView[],
    selected: ReadonlySet<number>,
    viewport: Viewport,
    structures: readonly StructureState[] = []
  ): void {
    if (this.base === null) {
      return;
    }
    const context = this.canvas.getContext("2d");
    if (context === null) {
      return;
    }

    context.clearRect(0, 0, this.width, this.height);
    context.drawImage(this.base, 0, 0);

    for (const robot of robots) {
      const isSelected = selected.has(robot.id);
      context.fillStyle = isSelected
        ? COLORS.selected
        : robot.state === STATE_WORKING
          ? COLORS.working
          : robot.state === STATE_MOVING
            ? COLORS.moving
            : COLORS.idle;
      const tile = hexTileAt(robot.x, robot.y);
      context.fillRect(
        tile.x - 1,
        tile.y - 1,
        isSelected ? 3 : 2,
        isSelected ? 3 : 2
      );
    }

    context.fillStyle = COLORS.structure;
    for (const structure of structures) {
      for (const tile of structure.tiles) {
        context.fillRect(tile.x - 1, tile.y - 1, 3, 3);
      }
    }

    const viewA = hexTileAt(
      (viewport.x - HEX_ORIGIN_X) / TILE,
      (viewport.y - HEX_ORIGIN_Y) / TILE
    );
    const viewB = hexTileAt(
      (viewport.x + viewport.width - HEX_ORIGIN_X) / TILE,
      (viewport.y + viewport.height - HEX_ORIGIN_Y) / TILE
    );
    context.strokeStyle = COLORS.view;
    context.lineWidth = 0.75;
    context.strokeRect(
      viewA.x,
      viewA.y,
      viewB.x - viewA.x,
      viewB.y - viewA.y
    );
  }
}
