import { describe, expect, it } from "vitest";
import {
  BASE_INTERACTION_TICKS,
  BUILD_KINDS,
  BUILD_TICKS,
  CONSTRUCT_TICKS,
  FEMALE_ROBOT_NAMES,
  ITEM_INDEX,
  ITEM_KINDS,
  MALE_ROBOT_NAMES,
  MIN_INTERACTION_TICKS,
  MINE_TICKS,
  PUT_TICKS,
  RECIPES,
  RECIPES_BY_ID,
  RESOURCE_ITEM,
  RESOURCE_KINDS,
  STRUCTURE_DEFS,
  STRUCTURE_DEFS_BY_KIND,
  TAKE_TICKS,
  addItem,
  canAfford,
  interactionTicks,
  inventoryCount,
  inventoryFrom,
  itemCount,
  nextRobotName,
  payCost,
  removeItem,
  validateContent,
  workbenchRequirements,
} from "../../src/content";

describe("content", () => {
  it("validates the shipped item, recipe, and structure data", () => {
    expect(() => validateContent()).not.toThrow();
    expect(ITEM_KINDS).toHaveLength(9);
    expect(RECIPES).toHaveLength(5);
    expect(STRUCTURE_DEFS).toHaveLength(5);
  });

  it("maps every resource kind to a shipped item", () => {
    expect(RESOURCE_KINDS).toContain("stone_vein");
    for (const kind of RESOURCE_KINDS) {
      expect(ITEM_KINDS).toContain(RESOURCE_ITEM[kind]);
    }
    expect(RESOURCE_ITEM.stone_vein).toBe("stone");
  });

  it("gives the fixed hub three chests of storage", () => {
    expect(STRUCTURE_DEFS_BY_KIND.hub.capacity).toBe(
      STRUCTURE_DEFS_BY_KIND.chest.capacity * 3
    );
    expect(BUILD_KINDS).not.toContain("hub");
    expect(BUILD_KINDS).toContain("workbench");
    expect(STRUCTURE_DEFS_BY_KIND.workbench.cost).toEqual({
      stone: 4,
      iron_plate: 6,
    });
  });

  it("indexes every item once", () => {
    const indexes = ITEM_KINDS.map((item) => ITEM_INDEX[item]);
    expect(new Set(indexes).size).toBe(ITEM_KINDS.length);
  });

  it("expands workbench requirements to base resources and skips coal", () => {
    const plate = workbenchRequirements("iron_plate");
    expect(itemCount(plate, "iron_ore")).toBe(1);
    expect(itemCount(plate, "coal")).toBe(0);

    const gear = workbenchRequirements("iron_gear");
    expect(itemCount(gear, "iron_ore")).toBe(2);

    const circuit = workbenchRequirements("circuit");
    expect(itemCount(circuit, "iron_ore")).toBe(1);
    expect(itemCount(circuit, "copper_ore")).toBe(1);
  });

  it("has furnace and assembler recipes with valid inputs", () => {
    expect(RECIPES_BY_ID.iron_plate.station).toBe("furnace");
    expect(RECIPES_BY_ID.iron_gear.station).toBe("assembler");
    expect(RECIPES_BY_ID.circuit.inputs.copper_wire).toBe(1);
    expect(RECIPES_BY_ID.circuit.inputs.iron_plate).toBe(1);
  });

  it("checks affordability without consuming the inventory", () => {
    const inventory = inventoryFrom({ stone: 6 });
    expect(canAfford(inventory, STRUCTURE_DEFS_BY_KIND.furnace.cost)).toBe(
      true
    );
    expect(canAfford(inventory, { stone: 7 })).toBe(false);
    expect(itemCount(inventory, "stone")).toBe(6);
  });

  it("pays costs atomically", () => {
    const inventory = inventoryFrom({ iron_plate: 3, coal: 1 });
    expect(payCost(inventory, { iron_plate: 2, coal: 1 })).toBe(true);
    expect(itemCount(inventory, "iron_plate")).toBe(1);
    expect(itemCount(inventory, "coal")).toBe(0);
    expect(payCost(inventory, { iron_plate: 2 })).toBe(false);
    expect(itemCount(inventory, "iron_plate")).toBe(1);
  });

  it("keeps sparse inventory stacks positive", () => {
    const inventory = inventoryFrom({});
    addItem(inventory, "circuit", 0);
    addItem(inventory, "circuit", -3);
    expect(inventory).toEqual([]);

    addItem(inventory, "circuit", 4);
    expect(inventory).toEqual([{ item: "circuit", count: 4 }]);
    removeItem(inventory, "circuit", 1);
    expect(itemCount(inventory, "circuit")).toBe(3);

    removeItem(inventory, "circuit", 5);
    expect(inventory).toEqual([]);
    expect(inventoryCount(inventory)).toBe(0);
  });

  it("ships three female and three male names for every initial", () => {
    expect(FEMALE_ROBOT_NAMES).toHaveLength(26);
    expect(MALE_ROBOT_NAMES).toHaveLength(26);
    for (let index = 0; index < 26; index += 1) {
      const letter = String.fromCharCode(65 + index);
      for (const name of FEMALE_ROBOT_NAMES[index]) {
        expect(name.startsWith(letter)).toBe(true);
      }
      for (const name of MALE_ROBOT_NAMES[index]) {
        expect(name.startsWith(letter)).toBe(true);
      }
    }
  });

  it("names robots in alternating letter order and reuses freed names", () => {
    const used = new Set<string>();
    const take = (): string => {
      const name = nextRobotName(used);
      used.add(name);
      return name;
    };

    expect(take()).toBe("Alice");
    expect(take()).toBe("Adam");
    expect(take()).toBe("Bella");
    expect(take()).toBe("Benjamin");
    for (let index = 0; index < 48; index += 1) {
      take();
    }
    expect(take()).toBe("Amelia");

    while (used.size < 156) {
      take();
    }
    expect(take()).toBe("Alice (1)");
    expect(take()).toBe("Adam (1)");

    used.delete("Alice (1)");
    expect(take()).toBe("Alice (1)");
    used.delete("Alice");
    expect(nextRobotName(used)).toBe("Alice");
  });

  it("scales interaction time with the 0.2s floor", () => {
    expect(BASE_INTERACTION_TICKS).toBe(20);
    expect(MIN_INTERACTION_TICKS).toBe(4);
    expect(interactionTicks(3)).toBe(60);
    expect(interactionTicks(2)).toBe(40);
    expect(interactionTicks(1)).toBe(20);
    expect(interactionTicks(0.2)).toBe(4);
    expect(interactionTicks(0)).toBe(4);
    expect(MINE_TICKS).toBe(60);
    expect(TAKE_TICKS).toBe(40);
    expect(PUT_TICKS).toBe(20);
    expect(CONSTRUCT_TICKS).toBe(40);
    expect(BUILD_TICKS).toBe(20);
  });
});
