import {
  ReschedulingChange,
  Schedule,
  SchedulingContext,
  SchedulingResult,
  SolverRequest
} from "../domain/types";
import { CpSatClient } from "../solver/cpSatClient";
import { ScheduleValidator } from "./validator";
import { ScheduleImpactAnalyzer, ScheduleImpact } from "./impactAnalyzer";

export interface EngineOptions {
  solverTimeLimitSeconds?: number;
}

export interface RescheduleResult {
  result: SchedulingResult;
  impact?: ScheduleImpact;
  validation: ReturnType<ScheduleValidator["validate"]>;
}

export class SchedulingEngine {
  private readonly validator = new ScheduleValidator();
  private readonly impactAnalyzer = new ScheduleImpactAnalyzer();

  constructor(
    private readonly solver: CpSatClient,
    private readonly options: EngineOptions = {}
  ) {}

  async createPlan(
    context: SchedulingContext,
    today: string
  ): Promise<ReschedulingOutput> {
    const result = await this.solve({ context, today });
    return this.validateResult(context, result);
  }

  async reschedulePlan(
    context: SchedulingContext,
    today: string,
    previousSchedule: Schedule,
    changes: ReschedulingChange[]
  ): Promise<RescheduleResult> {
    const result = await this.solve({
      context,
      today,
      previousSchedule,
      changes
    });

    const validated = this.validateResult(context, result);
    const impact = this.impactAnalyzer.analyse(previousSchedule, result);

    return { ...validated, impact };
  }

  async analyseAlternatives(
    context: SchedulingContext,
    today: string,
    previousSchedule: Schedule,
    changes: ReschedulingChange[]
  ): Promise<RescheduleResult> {
    // The solver service can return a best proposal without committing it.
    // Callers should persist only after the agent/student approves or policy permits it.
    return this.reschedulePlan(context, today, previousSchedule, changes);
  }

  private async solve(
    request: Omit<SolverRequest, "timeLimitSeconds"> & { timeLimitSeconds?: number }
  ): Promise<SchedulingResult> {
    return this.solver.solve({
      ...request,
      timeLimitSeconds:
        request.timeLimitSeconds ?? this.options.solverTimeLimitSeconds ?? 10
    });
  }

  private validateResult(
    context: SchedulingContext,
    result: SchedulingResult
  ): RescheduleResult {
    if (!result.schedule) {
      return {
        result,
        validation: { valid: false, errors: ["Solver returned no schedule."] }
      };
    }

    const validation = this.validator.validate(context, result.schedule);
    return { result, validation };
  }
}

type ReschedulingOutput = Omit<RescheduleResult, "impact">;
