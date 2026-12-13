import itemsData from "./items.json";
import recipesData from "./recipes.json";
import structuresData from "./structures.json";
import startingInventoryData from "./starting-inventory.json";

export const ITEM_KINDS = itemsData.items as readonly ItemKind[];
export type ItemKind =
  | "iron_ore"
  | "copper_ore"
  | "coal"
  | "stone"
  | "iron_plate"
  | "copper_plate"
  | "iron_gear"
  | "copper_wire"
  | "circuit";

export const ITEM_COUNT = ITEM_KINDS.length;
export const ITEM_INDEX: Readonly<Record<ItemKind, number>> = Object.freeze(
  Object.fromEntries(ITEM_KINDS.map((item, index) => [item, index]))
) as Readonly<Record<ItemKind, number>>;

export const STRUCTURE_KINDS = structuresData.structures.map(
  (structure) => structure.kind
) as readonly StructureKind[];
export type StructureKind =
  | "hub"
  | "furnace"
  | "assembler"
  | "workbench"
  | "chest";
export type Station = "furnace" | "assembler";
/** Structures that are placed as storage and share the chest deposit rules. */
export type StorageKind = "hub" | "chest";

export type RecipeId =
  | "iron_plate"
  | "copper_plate"
  | "iron_gear"
  | "copper_wire"
  | "circuit";

export interface ItemRecipe {
  readonly id: RecipeId;
  readonly output: ItemKind;
  readonly outputCount: number;
  readonly inputs: Readonly<Partial<Record<ItemKind, number>>>;
  readonly station: Station;
  readonly ticks: number;
  readonly fuel: number;
}

export interface StructureDef {
  readonly kind: StructureKind;
  readonly cost: Readonly<Partial<Record<ItemKind, number>>>;
  readonly ticks: number;
  readonly fuelPerCraft: number;
  readonly inputCap: number;
  readonly outputCap: number;
  readonly fuelCap: number;
  readonly capacity: number;
}

export const RECIPES = recipesData.recipes as readonly ItemRecipe[];
export const RECIPES_BY_ID: Readonly<Record<RecipeId, ItemRecipe>> =
  Object.freeze(
    Object.fromEntries(RECIPES.map((recipe) => [recipe.id, recipe]))
  ) as Readonly<Record<RecipeId, ItemRecipe>>;

export const STRUCTURE_DEFS = structuresData.structures as readonly StructureDef[];
export const STRUCTURE_DEFS_BY_KIND: Readonly<
  Record<StructureKind, StructureDef>
> = Object.freeze(
  Object.fromEntries(
    STRUCTURE_DEFS.map((structure) => [structure.kind, structure])
  )
) as Readonly<Record<StructureKind, StructureDef>>;

export const COAL_FUEL = 10;
/**
 * Base carrying capacity: one holding slot, no inventory spaces. Inventory
 * spaces come from upgrade modules.
 */
export const ROBOT_CAPACITY = 1;
export const SCAN_RADIUS = 16;
/** The starting hub projects a scan field 2.5 times the robot radius. */
export const HUB_SCAN_RADIUS = SCAN_RADIUS * 2.5;
/** One second at the fixed 20 ticks per second. */
export const BASE_INTERACTION_TICKS = 20;
/** Interaction time never drops below 0.2 seconds. */
export const MIN_INTERACTION_TICKS = 4;
/** Scales the base interaction time and applies the 0.2s floor. */
export function interactionTicks(multiplier: number): number {
  return Math.max(
    MIN_INTERACTION_TICKS,
    Math.round(BASE_INTERACTION_TICKS * multiplier)
  );
}
/** Mining one unit takes three interaction periods. */
export const MINE_TICKS = interactionTicks(3);
/** Taking from storage takes two interaction periods. */
export const TAKE_TICKS = interactionTicks(2);
/** Putting into storage takes one interaction period. */
export const PUT_TICKS = interactionTicks(1);
/** Finishing a construction plan takes two interaction periods. */
export const CONSTRUCT_TICKS = interactionTicks(2);
/** Placing a plan or building a robot takes one interaction period. */
export const BUILD_TICKS = interactionTicks(1);

/** Everything the build tool and `ctx.doBuild` can create; the hub is fixed. */
export type BuildKind = Exclude<StructureKind, "hub"> | "robot";
export const BUILDABLE_STRUCTURE_KINDS = STRUCTURE_KINDS.filter(
  (kind): kind is Exclude<StructureKind, "hub"> => kind !== "hub"
);
export const BUILD_KINDS: readonly BuildKind[] = [
  ...BUILDABLE_STRUCTURE_KINDS,
  "robot",
];

/** True when a structure stores loose items rather than processing them. */
export function isStorageKind(kind: StructureKind): kind is StorageKind {
  return kind === "hub" || kind === "chest";
}

/** Cost to spawn one new robot from carried parts. */
export const ROBOT_COST: Readonly<Partial<Record<ItemKind, number>>> =
  Object.freeze({ iron_plate: 8, iron_gear: 4, circuit: 1, copper_wire: 2 });

/** Returns the build cost for a structure or robot. */
export function buildCost(
  kind: BuildKind
): Readonly<Partial<Record<ItemKind, number>>> {
  return kind === "robot" ? ROBOT_COST : STRUCTURE_DEFS_BY_KIND[kind].cost;
}

/**
 * Three female names for each initial, in alphabet order (A-Z). New robots
 * take the first unused name in the alternating order defined by
 * `nextRobotName`.
 */
export const FEMALE_ROBOT_NAMES: readonly (readonly [string, string, string])[] = [
  ["Alice", "Amelia", "Ava"], // A
  ["Bella", "Brooke", "Beatrice"], // B
  ["Chloe", "Claire", "Charlotte"], // C
  ["Daisy", "Diana", "Daphne"], // D
  ["Emma", "Ella", "Evelyn"], // E
  ["Fiona", "Freya", "Faith"], // F
  ["Grace", "Gemma", "Gabriella"], // G
  ["Hannah", "Hazel", "Harper"], // H
  ["Isabella", "Iris", "Ivy"], // I
  ["Julia", "Jasmine", "Josephine"], // J
  ["Kate", "Katherine", "Kira"], // K
  ["Lily", "Laura", "Leah"], // L
  ["Mia", "Maya", "Madeline"], // M
  ["Nora", "Natalie", "Nina"], // N
  ["Olivia", "Olive", "Ophelia"], // O
  ["Penelope", "Paige", "Phoebe"], // P
  ["Quinn", "Quinta", "Queenie"], // Q
  ["Rachel", "Rose", "Ruby"], // R
  ["Sophia", "Stella", "Sarah"], // S
  ["Tara", "Tessa", "Taylor"], // T
  ["Uma", "Ursula", "Unity"], // U
  ["Victoria", "Violet", "Valerie"], // V
  ["Wendy", "Willow", "Wren"], // W
  ["Ximena", "Xenia", "Xiomara"], // X
  ["Yara", "Yvonne", "Yasmine"], // Y
  ["Zoe", "Zara", "Zelda"], // Z
];

/** Three male names for each initial, in alphabet order (A-Z). */
export const MALE_ROBOT_NAMES: readonly (readonly [string, string, string])[] = [
  ["Adam", "Alexander", "Andrew"], // A
  ["Benjamin", "Blake", "Brandon"], // B
  ["Caleb", "Cameron", "Connor"], // C
  ["Daniel", "David", "Dominic"], // D
  ["Ethan", "Elijah", "Edward"], // E
  ["Felix", "Finn", "Franklin"], // F
  ["Gabriel", "George", "Gavin"], // G
  ["Henry", "Harrison", "Hugo"], // H
  ["Isaac", "Ian", "Ivan"], // I
  ["James", "Jack", "Julian"], // J
  ["Kevin", "Kyle", "Kenneth"], // K
  ["Liam", "Lucas", "Logan"], // L
  ["Michael", "Mason", "Matthew"], // M
  ["Noah", "Nathan", "Nicholas"], // N
  ["Oliver", "Owen", "Oscar"], // O
  ["Peter", "Patrick", "Philip"], // P
  ["Quentin", "Quincy", "Quinton"], // Q
  ["Ryan", "Robert", "Richard"], // R
  ["Samuel", "Sebastian", "Simon"], // S
  ["Thomas", "Theodore", "Tyler"], // T
  ["Ulysses", "Uriah", "Ulric"], // U
  ["Victor", "Vincent", "Vaughn"], // V
  ["William", "Walter", "Wesley"], // W
  ["Xavier", "Xander", "Xerxes"], // X
  ["Yuri", "Yusuf", "Yosef"], // Y
  ["Zachary", "Zane", "Zeke"], // Z
];

/**
 * Returns the first unused robot name. The order walks every initial A-Z,
 * alternating female and male, then repeats with the second name of each
 * initial, then the third. Once all 156 base names are taken, the same order
 * repeats with " (1)", then " (2)", and so on.
 */
export function nextRobotName(used: ReadonlySet<string>): string {
  for (let suffix = 0; ; suffix += 1) {
    const tail = suffix === 0 ? "" : ` (${suffix})`;
    for (let round = 0; round < 3; round += 1) {
      for (let letter = 0; letter < FEMALE_ROBOT_NAMES.length; letter += 1) {
        const female = `${FEMALE_ROBOT_NAMES[letter][round]}${tail}`;
        if (!used.has(female)) {
          return female;
        }
        const male = `${MALE_ROBOT_NAMES[letter][round]}${tail}`;
        if (!used.has(male)) {
          return male;
        }
      }
    }
  }
}

export const RESOURCE_KINDS = [
  "iron_vein",
  "copper_vein",
  "coal_vein",
  "stone_vein",
] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export const RESOURCE_ITEM: Readonly<Record<ResourceKind, ItemKind>> =
  Object.freeze({
    iron_vein: "iron_ore",
    copper_vein: "copper_ore",
    coal_vein: "coal",
    stone_vein: "stone",
  });

/** The recipe that produces each intermediate item. */
const RECIPE_BY_OUTPUT: Readonly<Partial<Record<ItemKind, ItemRecipe>>> =
  Object.freeze(
    Object.fromEntries(RECIPES.map((recipe) => [recipe.output, recipe]))
  ) as Readonly<Partial<Record<ItemKind, ItemRecipe>>>;

/**
 * Base resources needed for one workbench craft of a pattern. Intermediate
 * inputs are expanded recursively; coal is never counted.
 */
export function workbenchRequirements(recipeId: RecipeId | null): Inventory {
  const required = emptyInventory();
  if (recipeId !== null) {
    addRecipeResources(required, RECIPES_BY_ID[recipeId], 1);
  }
  return required;
}

/** Recursively adds one recipe's resource inputs to a sparse inventory. */
function addRecipeResources(
  required: Inventory,
  recipe: ItemRecipe,
  multiplier: number
): void {
  for (const item of ITEM_KINDS) {
    const count = recipe.inputs[item] ?? 0;
    if (count <= 0 || item === "coal") {
      continue;
    }
    const child = RECIPE_BY_OUTPUT[item];
    if (child === undefined) {
      addItem(required, item, count * multiplier);
    } else {
      addRecipeResources(required, child, count * multiplier);
    }
  }
}

/** Items loaded into the starting hub; empty, so new games begin with nothing. */
export const STARTING_KIT = inventoryFrom(
  startingInventoryData.inventory as Partial<Record<ItemKind, number>>
);

/** One stack in a sparse inventory. */
export interface InventoryEntry {
  item: ItemKind;
  count: number;
}

/** A sparse inventory; zero and negative stacks are removed automatically. */
export type Inventory = InventoryEntry[];

/** Creates an empty sparse inventory. */
export function emptyInventory(): Inventory {
  return [];
}

/** Builds a sparse inventory from a partial item record. */
export function inventoryFrom(
  record: Partial<Record<ItemKind, number>>
): Inventory {
  const inventory: Inventory = [];
  for (const item of ITEM_KINDS) {
    addItem(inventory, item, record[item] ?? 0);
  }
  return inventory;
}

/** Finds one stack in a sparse inventory. */
export function inventoryEntry(
  inventory: Inventory,
  item: ItemKind
): InventoryEntry | undefined {
  return inventory.find((entry) => entry.item === item);
}

/** Adds a non-negative count, creating a stack only when it is positive. */
export function addItem(
  inventory: Inventory,
  item: ItemKind,
  count: number
): void {
  const amount = Math.max(0, count);
  if (amount === 0) {
    return;
  }
  const entry = inventoryEntry(inventory, item);
  if (entry === undefined) {
    inventory.push({ item, count: amount });
    return;
  }
  entry.count += amount;
}

/** Removes a count and drops the stack when its count reaches zero. */
export function removeItem(
  inventory: Inventory,
  item: ItemKind,
  count: number
): void {
  const entry = inventoryEntry(inventory, item);
  if (entry === undefined) {
    return;
  }
  entry.count -= Math.max(0, count);
  if (entry.count <= 0) {
    const index = inventory.indexOf(entry);
    if (index >= 0) {
      inventory.splice(index, 1);
    }
  }
}

/** Reads one item count from a sparse inventory. */
export function itemCount(inventory: Inventory, item: ItemKind): number {
  return inventoryEntry(inventory, item)?.count ?? 0;
}

/** Counts all items and ignores any non-positive stack defensively. */
export function inventoryCount(inventory: Inventory): number {
  return inventory.reduce(
    (sum, entry) => sum + Math.max(0, entry.count),
    0
  );
}

/** True when an inventory contains every stack in a required inventory. */
export function inventoryCovers(
  inventory: Inventory,
  required: Inventory
): boolean {
  return required.every(
    (entry) => itemCount(inventory, entry.item) >= entry.count
  );
}

/** Checks an item cost without mutating the inventory. */
export function canAfford(
  inventory: Inventory,
  cost: Readonly<Partial<Record<ItemKind, number>>>
): boolean {
  for (const item of ITEM_KINDS) {
    if (itemCount(inventory, item) < (cost[item] ?? 0)) {
      return false;
    }
  }
  return true;
}

/** Pays a cost atomically when the inventory can afford it. */
export function payCost(
  inventory: Inventory,
  cost: Readonly<Partial<Record<ItemKind, number>>>
): boolean {
  if (!canAfford(inventory, cost)) {
    return false;
  }
  for (const item of ITEM_KINDS) {
    removeItem(inventory, item, cost[item] ?? 0);
  }
  return true;
}

/** Adds a cost bundle back to an inventory. */
export function grantCost(
  inventory: Inventory,
  cost: Readonly<Partial<Record<ItemKind, number>>>
): void {
  for (const item of ITEM_KINDS) {
    addItem(inventory, item, cost[item] ?? 0);
  }
}

/** Validates every shipped content file at module load. */
export function validateContent(): void {
  validateItems();
  validateRecipes();
  validateStructures();
}

/** Rejects empty or duplicate item definitions. */
function validateItems(): void {
  if (ITEM_KINDS.length === 0) {
    throw new Error("content: no items defined");
  }
  const seen = new Set<string>();
  for (const item of ITEM_KINDS) {
    if (seen.has(item)) {
      throw new Error(`content: duplicate item ${item}`);
    }
    seen.add(item);
  }
}

/** Checks recipe ids, outputs, timings, stations, and inputs. */
function validateRecipes(): void {
  const seen = new Set<string>();
  for (const recipe of RECIPES) {
    if (seen.has(recipe.id)) {
      throw new Error(`content: duplicate recipe ${recipe.id}`);
    }
    seen.add(recipe.id);
    if (!ITEM_KINDS.includes(recipe.output)) {
      throw new Error(`content: recipe ${recipe.id} has unknown output`);
    }
    if (!Number.isInteger(recipe.outputCount) || recipe.outputCount <= 0) {
      throw new Error(`content: recipe ${recipe.id} has invalid output count`);
    }
    if (recipe.ticks <= 0) {
      throw new Error(`content: recipe ${recipe.id} has invalid ticks`);
    }
    if (recipe.station !== "furnace" && recipe.station !== "assembler") {
      throw new Error(`content: recipe ${recipe.id} has invalid station`);
    }
    let inputs = 0;
    for (const item of ITEM_KINDS) {
      const count = recipe.inputs[item];
      if (count === undefined) {
        continue;
      }
      if (!Number.isInteger(count) || count <= 0) {
        throw new Error(`content: recipe ${recipe.id} has invalid input ${item}`);
      }
      inputs += count;
    }
    if (inputs === 0) {
      throw new Error(`content: recipe ${recipe.id} has no inputs`);
    }
  }
}

/** Checks structure ids, timing, capacities, and costs. */
function validateStructures(): void {
  const seen = new Set<string>();
  for (const structure of STRUCTURE_DEFS) {
    if (seen.has(structure.kind)) {
      throw new Error(`content: duplicate structure ${structure.kind}`);
    }
    seen.add(structure.kind);
    if (structure.ticks < 0 || structure.fuelPerCraft < 0) {
      throw new Error(`content: structure ${structure.kind} has invalid timing`);
    }
    if (
      structure.inputCap < 0 ||
      structure.outputCap < 0 ||
      structure.fuelCap < 0 ||
      structure.capacity < 0
    ) {
      throw new Error(`content: structure ${structure.kind} has invalid capacity`);
    }
    for (const item of ITEM_KINDS) {
      const count = structure.cost[item];
      if (count === undefined) {
        continue;
      }
      if (!Number.isInteger(count) || count <= 0) {
        throw new Error(
          `content: structure ${structure.kind} has invalid cost ${item}`
        );
      }
    }
  }
}

validateContent();
