// Coordinates page builds. Page loads join a build already running. Saves
// get a build that starts after the save, because a build already running
// may have read the data before the save and would show the page without it.
//
// A `full` build first checks ESPN and brings in picks from your other
// computer. A save does not need that, so it is not made to wait for it.

export function createBuildQueue(doBuild) {
  let building = null;
  let queued = null;
  let queuedFull = false;

  /** Join the build in progress, or start one. */
  function rebuild({ full = true } = {}) {
    if (building) return building;
    building = doBuild({ full }).finally(() => {
      building = null;
    });
    return building;
  }

  /**
   * A build that starts after this call. Requests made during one build
   * share one follow-up, which is full if any of them asked for that.
   */
  function rebuildAfterChange({ full = false } = {}) {
    if (!building) return rebuild({ full });
    queuedFull ||= full;
    if (!queued) {
      queued = building
        .catch(() => {})
        .then(() => {
          const wasFull = queuedFull;
          queued = null;
          queuedFull = false;
          return rebuild({ full: wasFull });
        });
    }
    return queued;
  }

  return { rebuild, rebuildAfterChange, current: () => building };
}
