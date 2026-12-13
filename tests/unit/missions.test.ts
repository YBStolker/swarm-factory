import { describe, expect, it } from "vitest";
import { addItem } from "../../src/content";
import { MISSIONS } from "../../src/missions";
import type { StructureState, WorldStateMessage } from "../../src/sim/protocol";

/** Builds a minimal world-state message for mission predicate tests. */
function worldWith(structures: StructureState[] = []): WorldStateMessage {
  return {
    type: "state",
    tick: 0,
    structures,
    resources: [],
    errors: [],
    notice: "",
    noticeTick: -1,
    scripted: 0,
  };
}

/** Builds one structure state with defaults. */
function structure(kind: StructureState["kind"]): StructureState {
  return {
    id: 1,
    kind,
    x: 1,
    y: 1,
    rotation: 0,
    input: [],
    output: [],
    fuel: 0,
    progress: 0,
    recipe: null,
    plan: false,
    tiles: [{ x: 1, y: 1 }],
  };
}

describe("missions", () => {
  it("has five ordered onboarding missions", () => {
    expect(MISSIONS).toHaveLength(5);
    expect(new Set(MISSIONS.map((mission) => mission.id)).size).toBe(5);
  });

  it("completes building when a furnace is finished", () => {
    const mission = MISSIONS[0];
    expect(mission.check({ world: worldWith(), entities: 200, scripted: 0 })).toBe(
      false
    );
    const plan = structure("furnace");
    plan.plan = true;
    expect(
      mission.check({ world: worldWith([plan]), entities: 200, scripted: 0 })
    ).toBe(false);
    expect(
      mission.check({
        world: worldWith([structure("furnace")]),
        entities: 200,
        scripted: 0,
      })
    ).toBe(true);
  });

  it("completes smelting when a furnace outputs a plate", () => {
    const mission = MISSIONS[1];
    const furnace = structure("furnace");
    addItem(furnace.output, "iron_plate", 1);
    expect(
      mission.check({ world: worldWith([furnace]), entities: 200, scripted: 0 })
    ).toBe(true);
  });

  it("completes scripting when any robot is programmed", () => {
    const mission = MISSIONS[2];
    expect(mission.check({ world: worldWith(), entities: 200, scripted: 0 })).toBe(
      false
    );
    expect(mission.check({ world: worldWith(), entities: 200, scripted: 1 })).toBe(
      true
    );
  });

  it("completes assembler and swarm missions", () => {
    const plan = structure("assembler");
    plan.plan = true;
    expect(
      MISSIONS[3].check({
        world: worldWith([plan]),
        entities: 200,
        scripted: 0,
      })
    ).toBe(false);
    expect(
      MISSIONS[3].check({
        world: worldWith([structure("assembler")]),
        entities: 200,
        scripted: 0,
      })
    ).toBe(true);
    expect(MISSIONS[4].check({ world: worldWith(), entities: 4, scripted: 0 })).toBe(
      true
    );
  });
});
