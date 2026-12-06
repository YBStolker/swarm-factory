import { ITEM_INDEX } from "./content";
import type { WorldStateMessage } from "./sim/protocol";

/** The world facts a mission predicate is allowed to read. */
export interface MissionContext {
  world: WorldStateMessage | null;
  entities: number;
  scripted: number;
}

/** One hand-authored onboarding objective. */
export interface Mission {
  id: string;
  title: string;
  objective: string;
  hint: string;
  check(context: MissionContext): boolean;
}

/** Returns true when a structure of one kind exists with a condition. */
function anyStructure(
  world: WorldStateMessage | null,
  kind: string,
  predicate: (structure: WorldStateMessage["structures"][number]) => boolean
): boolean {
  return world?.structures.some((structure) => structure.kind === kind && predicate(structure)) ?? false;
}

/** The five missions that teach the hand-play loop and then scripting. */
export const MISSIONS: readonly Mission[] = [
  {
    id: "power",
    title: "Power the drill",
    objective: "Build a drill on an ore tile and give it coal.",
    hint: "Withdraw 3 iron plate, pick build → drill on an ore tile, deposit the plates into the plan, then Build with selected and fuel it.",
    check: (context) => anyStructure(context.world, "drill", (structure) => structure.fuel > 0),
  },
  {
    id: "smelt",
    title: "Smelt a plate",
    objective: "Build a furnace and turn ore into a plate.",
    hint: "Furnaces accept iron ore, copper ore, and coal. Select robots carrying them, open the furnace target, deposit both, then wait.",
    check: (context) =>
      anyStructure(
        context.world,
        "furnace",
        (structure) =>
          (structure.output[ITEM_INDEX.iron_plate] ?? 0) > 0 ||
          (structure.output[ITEM_INDEX.copper_plate] ?? 0) > 0
      ),
  },
  {
    id: "script",
    title: "Delegate the work",
    objective: "Deploy a program to at least one robot.",
    hint: "Select robots, open program, keep the miner example, and press deploy.",
    check: (context) => context.scripted > 0,
  },
  {
    id: "assembler",
    title: "Build an assembler",
    objective: "Place an assembler and choose a recipe.",
    hint: "Assemblers cost iron plate, iron gear, and circuits. Pick a recipe in the build bar before placing.",
    check: (context) =>
      anyStructure(
        context.world,
        "assembler",
        (structure) => !structure.plan
      ),
  },
  {
    id: "swarm",
    title: "Grow the swarm",
    objective: "Build another robot with the build tool.",
    hint: "You start with three robots. More cost 8 iron plate, 4 iron gear, 1 circuit, and 2 copper wire. Select build → robot.",
    check: (context) => context.entities >= 4,
  },
];
