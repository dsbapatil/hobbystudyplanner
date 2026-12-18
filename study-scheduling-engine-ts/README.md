# Study Scheduling Engine — TypeScript adapter

This project contains the TypeScript domain layer and service adapter for a
constraint-based study scheduler powered by Google OR-Tools CP-SAT.

## Important architecture note

The TypeScript code does **not** implement CP-SAT itself. It calls a dedicated
solver service (`POST {baseUrl}/solve`) that should run Google's official
OR-Tools CP-SAT implementation, normally in Python.

This is deliberate: do not assume that an npm package named `ortools` exposes
the official CP-SAT modelling API or has equivalent feature support.

## Included

- Domain types for tasks, exams, study slots and student preferences
- CP-SAT HTTP client
- Scheduling engine facade
- Independent schedule validator
- Schedule impact analyser
- Initial planning, rescheduling and alternative-analysis entry points

## Solver service contract

The service accepts a JSON `SolverRequest`:

```ts
interface SolverRequest {
  context: SchedulingContext;
  previousSchedule?: Schedule;
  changes?: ReschedulingChange[];
  today: string;
  timeLimitSeconds?: number;
}
```

It returns a `SchedulingResult`.

The Python service is responsible for:
- Creating CP-SAT decision variables
- Enforcing availability, deadlines, dependencies and revision constraints
- Modelling subject continuity and daily workload
- Applying soft preference penalties
- Minimising changes to the accepted schedule
- Returning solver status, objective value, scheduled segments and unscheduled work

## Configure

```ts
import { CpSatClient, SchedulingEngine } from "./src";

const solver = new CpSatClient({
  baseUrl: process.env.SCHEDULER_URL!,
  apiKey: process.env.SCHEDULER_API_KEY
});

const engine = new SchedulingEngine(solver, {
  solverTimeLimitSeconds: 10
});
```

## Production notes

1. Treat the accepted schedule as immutable input to a proposal.
2. Persist a proposed schedule separately; commit only under the agent's autonomy policy.
3. Include completed work and actual remaining duration in the context.
4. Ensure the solver reserves revision time before the exam, not merely by assigning
   revision tasks a high score.
5. Validate solver output before committing it.
6. Add tests for split tasks, non-splittable tasks, dependencies, overlapping slots,
   exam revision windows, daily limits and preservation of existing sessions.
7. For alternatives, run the solver with different explicit preference assumptions
   or enumerate multiple solutions; a single CP-SAT solve does not automatically
   provide a ranked set of alternatives.
