import { useEffect, useRef, useState } from "react";
import type { Client } from "../client";
import { MISSIONS } from "../missions";
import type { SaveGame } from "../save/schema";
import type { WorldStateMessage } from "../sim/protocol";

interface MissionPanelProps {
  client: Client | null;
  world: WorldStateMessage | null;
  entities: number;
  scripted: number;
}

/**
 * Tracks the current onboarding mission, captures a checkpoint when it starts,
 * and offers retry when a layout experiment goes wrong.
 */
export function MissionPanel({
  client,
  world,
  entities,
  scripted,
}: MissionPanelProps) {
  const [index, setIndex] = useState(0);
  const [completed, setCompleted] = useState<ReadonlySet<string>>(new Set());
  const [showHint, setShowHint] = useState(false);
  const [status, setStatus] = useState("");
  const [hasCheckpoint, setHasCheckpoint] = useState(false);
  const checkpoint = useRef<SaveGame | null>(null);
  const completedRef = useRef(new Set<string>());
  const advanceTimer = useRef(0);

  // Capture a retry point whenever the active mission changes. The snapshot is
  // kept outside React state so it cannot be mutated by a render.
  useEffect(() => {
    checkpoint.current = null;
    setHasCheckpoint(false);
    if (client === null || index >= MISSIONS.length) {
      return;
    }
    void client.saveGame().then((save) => {
      checkpoint.current = save;
      setHasCheckpoint(true);
    });
  }, [client, index]);

  // Advance only once per mission; the timeout leaves the completion message
  // visible long enough for the player to notice the transition.
  useEffect(() => {
    const mission = MISSIONS[index];
    if (mission === undefined || completedRef.current.has(mission.id)) {
      return;
    }
    if (!mission.check({ world, entities, scripted })) {
      return;
    }
    completedRef.current.add(mission.id);
    setCompleted(new Set(completedRef.current));
    setStatus(`${mission.title} complete`);
    advanceTimer.current = window.setTimeout(() => {
      setIndex((value) => Math.min(MISSIONS.length, value + 1));
      setShowHint(false);
      setStatus("");
    }, 1400);
  }, [index, world, entities, scripted]);

  useEffect(
    () => () => window.clearTimeout(advanceTimer.current),
    []
  );

  /** Restores the snapshot captured when the current mission began. */
  const retryMission = (): void => {
    const save = checkpoint.current;
    if (save === null || client === null) {
      return;
    }
    void client.loadGame(save).then((result) => {
      setStatus(result.ok ? "mission reset" : result.error ?? "retry failed");
    });
  };

  if (MISSIONS.length === 0) {
    return null;
  }

  const mission = MISSIONS[index];
  return (
    <section className="panel missions" data-testid="missions">
      <h2>
        missions <span>{completed.size}/{MISSIONS.length}</span>
      </h2>
      {mission === undefined ? (
        <p className="mission-done">All missions complete. Keep building.</p>
      ) : (
        <>
          <h3>
            {index + 1}. {mission.title}
          </h3>
          <p className="mission-objective">{mission.objective}</p>
          <div className="mission-actions">
            <button type="button" onClick={() => setShowHint((value) => !value)}>
              hint
            </button>
            <button
              type="button"
              data-testid="mission-retry"
              disabled={!hasCheckpoint || client === null}
              onClick={retryMission}
            >
              retry
            </button>
          </div>
          {showHint && <p className="mission-hint">{mission.hint}</p>}
          {status !== "" && (
            <p className="mission-status" data-testid="mission-status">
              {status}
            </p>
          )}
        </>
      )}
      <div className="mission-dots" aria-hidden="true">
        {MISSIONS.map((entry, dot) => (
          <span
            key={entry.id}
            className={
              completed.has(entry.id)
                ? "done"
                : dot === index
                  ? "current"
                  : ""
            }
          />
        ))}
      </div>
    </section>
  );
}
