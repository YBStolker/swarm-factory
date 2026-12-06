import { describe, expect, it } from "vitest";
import {
  BUILD_KINDS,
  ITEM_INDEX,
  ITEM_KINDS,
  RECIPES,
  RECIPES_BY_ID,
  STARTING_KIT,
  STRUCTURE_DEFS,
  STRUCTURE_DEFS_BY_KIND,
  addItem,
  canAfford,
  inventoryFrom,
  itemCount,
  payCost,
  validateContent,
} from "../../src/content";

describe("content", () => {
  it("validates the shipped item, recipe, and structure data", () => {
    expect(() => validateContent()).not.toThrow();
    expect(ITEM_KINDS).toHaveLength(8);
    expect(RECIPES).toHaveLength(5);
    expect(STRUCTURE_DEFS).toHaveLength(5);
  });

  it("gives the fixed hub three chests of storage", () => {
    expect(STRUCTURE_DEFS_BY_KIND.hub.capacity).toBe(
      STRUCTURE_DEFS_BY_KIND.chest.capacity * 3
    );
    expect(BUILD_KINDS).not.toContain("hub");
  });

  it("indexes every item once", () => {
    const indexes = ITEM_KINDS.map((item) => ITEM_INDEX[item]);
    expect(new Set(indexes).size).toBe(ITEM_KINDS.length);
  });

  it("has furnace and assembler recipes with valid inputs", () => {
    expect(RECIPES_BY_ID.iron_plate.station).toBe("furnace");
    expect(RECIPES_BY_ID.iron_gear.station).toBe("assembler");
    expect(RECIPES_BY_ID.circuit.inputs.copper_wire).toBe(1);
    expect(RECIPES_BY_ID.circuit.inputs.iron_plate).toBe(1);
  });

  it("can afford the starting drill and furnace", () => {
    expect(canAfford(STARTING_KIT, STRUCTURE_DEFS_BY_KIND.drill.cost)).toBe(
      true
    );
    expect(canAfford(STARTING_KIT, STRUCTURE_DEFS_BY_KIND.furnace.cost)).toBe(
      true
    );
  });

  it("pays costs atomically", () => {
    const inventory = inventoryFrom({ iron_plate: 3, coal: 1 });
    expect(payCost(inventory, { iron_plate: 2, coal: 1 })).toBe(true);
    expect(itemCount(inventory, "iron_plate")).toBe(1);
    expect(itemCount(inventory, "coal")).toBe(0);
    expect(payCost(inventory, { iron_plate: 2 })).toBe(false);
    expect(itemCount(inventory, "iron_plate")).toBe(1);
  });

  it("adds items into the right slots", () => {
    const inventory = inventoryFrom({});
    addItem(inventory, "circuit", 4);
    expect(inventory[ITEM_INDEX.circuit]).toBe(4);
  });
});
