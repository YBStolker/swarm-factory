import type { Container } from "pixi.js";

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 4;

export class Camera {
  private cx: number;
  private cy: number;
  private zoom = 0.9;

  /** Centres the camera on the map. */
  constructor(
    private readonly worldWidth: number,
    private readonly worldHeight: number
  ) {
    this.cx = worldWidth / 2;
    this.cy = worldHeight / 2;
  }

  /** Pans by screen pixels converted to world units. */
  pan(dxScreen: number, dyScreen: number): void {
    this.cx -= dxScreen / this.zoom;
    this.cy -= dyScreen / this.zoom;
    this.clampCenter();
  }

  /** Zooms around a screen anchor and keeps it stable. */
  zoomAt(
    screenX: number,
    screenY: number,
    factor: number,
    viewWidth: number,
    viewHeight: number
  ): void {
    const before = this.screenToWorld(screenX, screenY, viewWidth, viewHeight);
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.zoom * factor));
    if (next === this.zoom) {
      return;
    }

    this.zoom = next;
    const after = this.screenToWorld(screenX, screenY, viewWidth, viewHeight);
    this.cx += before.x - after.x;
    this.cy += before.y - after.y;
    this.clampCenter();
  }

  /** Converts a screen point into world pixels. */
  screenToWorld(
    screenX: number,
    screenY: number,
    viewWidth: number,
    viewHeight: number
  ): { x: number; y: number } {
    return {
      x: this.cx + (screenX - viewWidth / 2) / this.zoom,
      y: this.cy + (screenY - viewHeight / 2) / this.zoom,
    };
  }

  /** Centres the camera on a world point. */
  centerOn(x: number, y: number): void {
    this.cx = x;
    this.cy = y;
    this.clampCenter();
  }

  /** Applies the camera transform to a Pixi container. */
  apply(container: Container, viewWidth: number, viewHeight: number): void {
    container.scale.set(this.zoom);
    container.position.set(
      viewWidth / 2 - this.cx * this.zoom,
      viewHeight / 2 - this.cy * this.zoom
    );
  }

  /** Visible world rectangle in world pixels. */
  visibleBounds(
    viewWidth: number,
    viewHeight: number
  ): { x: number; y: number; width: number; height: number } {
    const width = viewWidth / this.zoom;
    const height = viewHeight / this.zoom;
    return {
      x: this.cx - width / 2,
      y: this.cy - height / 2,
      width,
      height,
    };
  }

  get zoomLevel(): number {
    return this.zoom;
  }

  /** Keeps the camera centre inside the map. */
  private clampCenter(): void {
    this.cx = Math.min(this.worldWidth, Math.max(0, this.cx));
    this.cy = Math.min(this.worldHeight, Math.max(0, this.cy));
  }
}
