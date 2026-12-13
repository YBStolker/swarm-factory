import { itemCount } from "./content";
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

/** The five missions that teach mining, scripting, and scripted production. */
export const MISSIONS: readonly Mission[] = [
  {
    id: "build",
    title: "Build a furnace",
    objective: "Place, supply, and finish a furnace with a script.",
    hint: "The hub starts empty: mine iron ore, hand-craft plates with ctx.craft('iron_plate'), then ctx.build('furnace', point), put the plates into the plan, and ctx.construct.",
    check: (context) =>
      anyStructure(context.world, "furnace", (structure) => !structure.plan),
  },
  {
    id: "smelt",
    title: "Smelt a plate",
    objective: "Use a script to turn ore into a plate.",
    hint: "Put iron ore and coal with ctx.put, wait, then ctx.take(furnace.id, 'iron_plate').",
    check: (context) =>
      anyStructure(
        context.world,
        "furnace",
        (structure) =>
          itemCount(structure.output, "iron_plate") > 0 ||
          itemCount(structure.output, "copper_plate") > 0
      ),
  },
  {
    id: "script",
    title: "Delegate the work",
    objective: "Deploy a program to at least one robot.",
    hint: "Select robots, open the editor, keep the miner example, and press Run.",
    check: (context) => context.scripted > 0,
  },
  {
    id: "assembler",
    title: "Build an assembler",
    objective: "Place an assembler with a script and choose a recipe.",
    hint: "ctx.build('assembler', point, 'iron_gear'), supply its cost with ctx.put, then ctx.construct.",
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
    objective: "Build another robot with a script.",
    hint: "ctx.build('robot', point) spends carried parts. More cost 8 iron plate, 4 iron gear, 1 circuit, and 2 copper wire.",
    check: (context) => context.entities >= 4,
  },
];
