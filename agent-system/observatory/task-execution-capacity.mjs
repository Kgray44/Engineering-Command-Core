// Both scheduler and worker apply the owner preference, bounded by this
// platform safety ceiling. Four is the backward-compatible default only.
export const taskExecutionCapacity = 4;
export const maximumTaskExecutionCapacity = 8;

export function validTaskExecutionCapacity(value) {
  return Number.isSafeInteger(value) && value>=1 && value<=maximumTaskExecutionCapacity;
}

export function executionCapacityFromPulse(reply) {
  return validTaskExecutionCapacity(reply?.execution_slots) ? reply.execution_slots : taskExecutionCapacity;
}
