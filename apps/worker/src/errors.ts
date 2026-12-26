/** A problem with the step itself (bad input, missing account, refused request). Not retried. */
export class StepError extends Error {
  constructor(message: string) { super(message); this.name = 'StepError'; }
}
